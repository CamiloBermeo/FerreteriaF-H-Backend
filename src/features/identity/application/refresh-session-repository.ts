import type { IdentityRole } from '../domain/identity.js';

export interface RefreshSessionRecord {
  readonly id: string;
  readonly accountId: string;
  readonly role: IdentityRole;
  readonly family: string;
  readonly expiresAt: Date;
  readonly replacedAt: Date | null;
  readonly revokedAt: Date | null;
}

export interface RefreshSessionRepository {
  create(input: {
    readonly accountId: string;
    readonly role: IdentityRole;
    readonly family: string;
    readonly tokenHash: string;
    readonly expiresAt: Date;
  }): Promise<void>;
  findByHash(tokenHash: string): Promise<RefreshSessionRecord | null>;
  /** Devuelve `false` si la sesión ya estaba reemplazada o revocada. */
  rotate(
    current: RefreshSessionRecord,
    next: { readonly tokenHash: string; readonly expiresAt: Date },
    now: Date,
  ): Promise<boolean>;
  revokeFamily(family: string, now: Date): Promise<void>;
  revokeAccount(accountId: string, role: IdentityRole, now: Date): Promise<void>;
}
