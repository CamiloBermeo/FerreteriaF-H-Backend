import { randomBytes } from 'node:crypto';
import { HttpError } from '../../../shared/errors/http-error.js';
import type { HttpController, HttpRequest, HttpResponse } from '../../../shared/http/http-contracts.js';
import { LoginIdentity, LookupSession, RegisterCustomer } from '../application/authentication-use-cases.js';
import type { AuthenticatedIdentity } from '../domain/identity.js';
import type { SessionToken } from '../infrastructure/jwt-session-token.js';
import type { RefreshSessions } from '../application/refresh-sessions.js';
import {
  AuthCookies,
  REFRESH_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  type AuthCookieOptions,
} from './auth-cookies.js';

export { SESSION_COOKIE_NAME };
export type { AuthCookieOptions };

export class AuthController implements HttpController {
  private readonly cookies: AuthCookies;

  constructor(
    private readonly registerCustomer: RegisterCustomer,
    private readonly loginAdministrator: LoginIdentity,
    private readonly loginCustomer: LoginIdentity,
    private readonly lookupSession: LookupSession,
    private readonly sessionToken: SessionToken,
    cookieOptions: AuthCookieOptions,
    private readonly refreshSessions: RefreshSessions,
  ) {
    this.cookies = new AuthCookies(cookieOptions);
  }

  async handle(request: HttpRequest): Promise<HttpResponse> {
    if (request.method === 'GET' && request.path === '/api/auth/csrf') {
      return this.csrfResponse();
    }
    if (request.method === 'POST' && request.path === '/api/auth/customer/register') {
      const input = this.registrationInput(request.body);
      const identity = await this.registerCustomer.execute(input);
      return this.authenticatedResponse(identity, request);
    }
    if (request.method === 'POST' && request.path === '/api/auth/customer/login') {
      const credentials = this.credentialsInput(request.body);
      const identity = await this.loginCustomer.execute(credentials.email, credentials.password);
      return this.authenticatedResponse(identity, request);
    }
    if (request.method === 'POST' && request.path === '/api/auth/login') {
      const credentials = this.credentialsInput(request.body);
      const identity = await this.loginAdministrator.execute(credentials.email, credentials.password);
      return this.authenticatedResponse(identity, request);
    }
    if (request.method === 'GET' && request.path === '/api/auth/session') {
      return this.sessionResponse(request);
    }
    if (request.method === 'POST' && request.path === '/api/auth/refresh') {
      const result = await this.refreshSessions.rotate(request.cookies?.[REFRESH_COOKIE_NAME]);
      const access = await this.sessionToken.issue(result.identity.id, result.identity.role);
      return {
        statusCode: 200,
        body: { authenticated: true, user: result.identity },
        headers: {
          'set-cookie': [
            this.cookies.access(access),
            ...(result.refreshToken ? [this.cookies.refresh(result.refreshToken)] : []),
          ],
        },
      };
    }
    if (request.method === 'POST' && request.path === '/api/auth/logout') {
      await this.refreshSessions.revoke(request.cookies?.[REFRESH_COOKIE_NAME]);
      return {
        statusCode: 200,
        body: { message: 'Sesión cerrada.' },
        headers: { 'set-cookie': this.cookies.clearAll() },
      };
    }
    throw new HttpError(404, 'La ruta solicitada no existe.', 'ROUTE_NOT_FOUND');
  }

  /**
   * Visitantes reciben 200 sin error. Si el acceso venció pero el refresco sigue
   * vigente se responde 401 para que el cliente renueve y reintente.
   */
  private async sessionResponse(request: HttpRequest): Promise<HttpResponse> {
    try {
      const identity = await this.lookupSession.execute(request.cookies?.[SESSION_COOKIE_NAME]);
      return { statusCode: 200, body: { authenticated: true, user: identity } };
    } catch (error: unknown) {
      if (!(error instanceof HttpError) || error.statusCode !== 401) throw error;
      if (await this.refreshSessions.canRefresh(request.cookies?.[REFRESH_COOKIE_NAME])) {
        throw new HttpError(401, 'El acceso venció; renueve la sesión.', 'ACCESS_TOKEN_EXPIRED');
      }
      return { statusCode: 200, body: { authenticated: false, user: null } };
    }
  }

  private csrfResponse(): HttpResponse {
    const token = randomBytes(32).toString('base64url');
    return {
      statusCode: 200,
      body: { csrfToken: token },
      headers: { 'set-cookie': [this.cookies.csrf(token)] },
    };
  }

  private async authenticatedResponse(
    identity: AuthenticatedIdentity,
    request: HttpRequest,
  ): Promise<HttpResponse> {
    // Un nuevo inicio de sesión en el mismo navegador invalida la sesión anterior.
    await this.refreshSessions.revoke(request.cookies?.[REFRESH_COOKIE_NAME]);
    const access = await this.sessionToken.issue(identity.id, identity.role);
    const refresh = await this.refreshSessions.issue(identity.id, identity.role);
    return {
      statusCode: 200,
      body: identity,
      headers: { 'set-cookie': [this.cookies.access(access), this.cookies.refresh(refresh)] },
    };
  }

  private credentialsInput(body: unknown): { email: string; password: string } {
    const value = this.objectBody(body);
    const email = this.email(value.email);
    const password = this.password(value.password);
    return { email, password };
  }

  private registrationInput(body: unknown): {
    name: string;
    email: string;
    phone: string;
    password: string;
  } {
    const value = this.objectBody(body);
    const name = this.string(value.fullName ?? value.name, 'fullName', 100);
    const phone = this.string(value.phone, 'phone', 30);
    if (name.length === 0 || phone.length === 0) {
      throw new HttpError(400, 'Los datos enviados no son válidos.', 'VALIDATION_ERROR');
    }
    const password = this.password(value.password);
    // Solo al registrar: las cuentas existentes conservan su contraseña al iniciar sesión.
    if (password.length < 8) {
      throw new HttpError(400, 'La contraseña debe tener al menos 8 caracteres.', 'VALIDATION_ERROR');
    }
    return { name, email: this.email(value.email), phone, password };
  }

  private objectBody(body: unknown): Record<string, unknown> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HttpError(400, 'El cuerpo de la solicitud no es válido.', 'VALIDATION_ERROR');
    }
    return body as Record<string, unknown>;
  }

  private email(value: unknown): string {
    if (typeof value !== 'string') {
      throw new HttpError(400, 'El correo no es válido.', 'VALIDATION_ERROR');
    }
    const normalized = value.trim().toLowerCase();
    if (normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
      throw new HttpError(400, 'El correo no es válido.', 'VALIDATION_ERROR');
    }
    return normalized;
  }

  private password(value: unknown): string {
    if (
      typeof value !== 'string' ||
      value.length === 0 ||
      Buffer.byteLength(value, 'utf8') > 128
    ) {
      throw new HttpError(400, 'La contraseña no es válida.', 'VALIDATION_ERROR');
    }
    return value;
  }

  private string(value: unknown, field: string, maximumLength: number): string {
    if (typeof value !== 'string' || value.trim().length > maximumLength) {
      throw new HttpError(400, `El campo ${field} no es válido.`, 'VALIDATION_ERROR');
    }
    return value.trim();
  }
}
