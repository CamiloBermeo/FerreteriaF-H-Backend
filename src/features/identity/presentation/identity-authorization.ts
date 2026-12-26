import { HttpError } from '../../../shared/errors/http-error.js';
import { LookupSession } from '../application/authentication-use-cases.js';
import type { AuthenticatedIdentity, IdentityRole } from '../domain/identity.js';
import type { HttpMiddleware, HttpRequest } from '../../../shared/http/http-contracts.js';
import { SESSION_COOKIE_NAME } from './auth-controller.js';

export class IdentityAuthorization {
  static requireRole(identity: AuthenticatedIdentity | null, role: IdentityRole): AuthenticatedIdentity {
    if (!identity) throw new HttpError(401, 'Se requiere una sesión válida.', 'UNAUTHENTICATED');
    if (identity.role !== role) {
      throw new HttpError(403, 'No tiene permiso para esta operación.', 'FORBIDDEN');
    }
    return identity;
  }

  static requireOwner(
    identity: AuthenticatedIdentity | null,
    resourceOwnerId: string,
  ): AuthenticatedIdentity {
    if (!identity) throw new HttpError(401, 'Se requiere una sesión válida.', 'UNAUTHENTICATED');
    if (identity.role !== 'ADMINISTRADOR' && identity.id !== resourceOwnerId) {
      throw new HttpError(403, 'No tiene permiso para acceder a este recurso.', 'FORBIDDEN');
    }
    return identity;
  }
}

export class IdentityAuthorizationMiddleware implements HttpMiddleware {
  constructor(private readonly lookupSession: LookupSession) {}

  authenticate(sessionCookie: string | undefined): Promise<AuthenticatedIdentity> {
    return this.lookupSession.execute(sessionCookie);
  }

  requireRole(identity: AuthenticatedIdentity, role: IdentityRole): AuthenticatedIdentity {
    return IdentityAuthorization.requireRole(identity, role);
  }

  requireOwner(identity: AuthenticatedIdentity, resourceOwnerId: string): AuthenticatedIdentity {
    return IdentityAuthorization.requireOwner(identity, resourceOwnerId);
  }

  async handle(request: HttpRequest): Promise<void> {
    const identity = await this.authenticate(request.cookies?.[SESSION_COOKIE_NAME]);
    this.requireRole(identity, 'ADMINISTRADOR');
  }

  forRole(role: IdentityRole): HttpMiddleware {
    return {
      handle: async (request) => {
        const identity = await this.authenticate(request.cookies?.[SESSION_COOKIE_NAME]);
        this.requireRole(identity, role);
      },
    };
  }
}
