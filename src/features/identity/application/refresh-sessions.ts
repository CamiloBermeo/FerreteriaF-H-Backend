import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { HttpError } from '../../../shared/errors/http-error.js';
import { IdentityDtoMapper, type AuthenticatedIdentity, type IdentityRole } from '../domain/identity.js';
import type { IdentityRepository } from './identity-repository.js';
import type { RefreshSessionRecord, RefreshSessionRepository } from './refresh-session-repository.js';

export const REFRESH_LIFETIME_SECONDS = 30 * 24 * 60 * 60;
/** Margen para pestañas que renuevan a la vez con el mismo token. */
const CONCURRENCY_GRACE_MS = 10_000;

export interface RefreshResult {
  readonly identity: AuthenticatedIdentity;
  /** `null` dentro del margen de concurrencia: no se emite un segundo token de refresco. */
  readonly refreshToken: string | null;
}

export class RefreshSessions {
  constructor(
    private readonly repository: RefreshSessionRepository,
    private readonly identities: IdentityRepository,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async issue(accountId: string, role: IdentityRole): Promise<string> {
    const token = this.newToken();
    await this.repository.create({
      accountId,
      role,
      family: randomUUID(),
      tokenHash: this.hash(token),
      expiresAt: this.expiry(this.clock()),
    });
    return token;
  }

  async rotate(token: string | undefined): Promise<RefreshResult> {
    const session = await this.find(token);
    const now = this.clock();
    if (!session || session.revokedAt || session.expiresAt <= now) throw this.expired();

    const account = await this.identities.findByIdAndRole(session.accountId, session.role);
    if (!account || !account.active) {
      await this.repository.revokeFamily(session.family, now);
      throw this.expired();
    }
    const identity = IdentityDtoMapper.toAuthenticatedIdentity(account);

    let replacedAt = session.replacedAt;
    if (!replacedAt) {
      const next = this.newToken();
      const rotated = await this.repository.rotate(
        session,
        { tokenHash: this.hash(next), expiresAt: this.expiry(now) },
        now,
      );
      if (rotated) return { identity, refreshToken: next };
      // Otra solicitud rotó o revocó esta sesión mientras tanto.
      const current = await this.find(token);
      if (!current || current.revokedAt) throw this.expired();
      replacedAt = current.replacedAt ?? now;
    }

    if (now.getTime() - replacedAt.getTime() <= CONCURRENCY_GRACE_MS) {
      return { identity, refreshToken: null };
    }
    await this.repository.revokeFamily(session.family, now);
    throw this.expired();
  }

  async canRefresh(token: string | undefined): Promise<boolean> {
    const session = await this.find(token);
    const now = this.clock();
    return Boolean(
      session &&
        !session.revokedAt &&
        session.expiresAt > now &&
        (!session.replacedAt || now.getTime() - session.replacedAt.getTime() <= CONCURRENCY_GRACE_MS),
    );
  }

  async revoke(token: string | undefined): Promise<void> {
    const session = await this.find(token);
    if (session) await this.repository.revokeFamily(session.family, this.clock());
  }

  revokeAccount(accountId: string, role: IdentityRole): Promise<void> {
    return this.repository.revokeAccount(accountId, role, this.clock());
  }

  private find(token: string | undefined): Promise<RefreshSessionRecord | null> {
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return Promise.resolve(null);
    return this.repository.findByHash(this.hash(token));
  }

  private newToken(): string {
    return randomBytes(32).toString('base64url');
  }

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private expiry(from: Date): Date {
    return new Date(from.getTime() + REFRESH_LIFETIME_SECONDS * 1000);
  }

  private expired(): HttpError {
    return new HttpError(401, 'La sesión expiró. Inicie sesión nuevamente.', 'SESSION_EXPIRED');
  }
}
