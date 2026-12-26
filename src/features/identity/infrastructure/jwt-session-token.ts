import { jwtVerify, SignJWT } from 'jose';
import type { IdentityRole } from '../domain/identity.js';

export interface SessionClaims {
  readonly subject: string;
  readonly role: IdentityRole;
}

export interface SessionToken {
  issue(identityId: string, role: IdentityRole): Promise<string>;
  verify(token: string): Promise<SessionClaims | null>;
}

export const ACCESS_LIFETIME_SECONDS = 15 * 60;

export class JwtSessionToken implements SessionToken {
  private readonly secret: Uint8Array;

  constructor(secret: string, private readonly lifetimeSeconds = ACCESS_LIFETIME_SECONDS) {
    this.secret = new TextEncoder().encode(secret);
  }

  issue(identityId: string, role: IdentityRole): Promise<string> {
    return new SignJWT({ role })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(identityId)
      .setIssuer('ferro-backend')
      .setAudience('ferro-client')
      .setIssuedAt()
      .setExpirationTime(`${this.lifetimeSeconds}s`)
      .sign(this.secret);
  }

  async verify(token: string): Promise<SessionClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.secret, {
        algorithms: ['HS256'],
        issuer: 'ferro-backend',
        audience: 'ferro-client',
      });
      if (
        typeof payload.sub !== 'string' ||
        (payload.role !== 'ADMINISTRADOR' && payload.role !== 'CLIENTE')
      ) {
        return null;
      }
      return { subject: payload.sub, role: payload.role };
    } catch {
      return null;
    }
  }
}
