import { HttpError } from '../../../shared/errors/http-error.js';
import type { HttpController, HttpRequest, HttpResponse } from '../../../shared/http/http-contracts.js';
import type { LookupSession } from '../../identity/application/authentication-use-cases.js';
import type { RefreshSessions } from '../../identity/application/refresh-sessions.js';
import type { SessionToken } from '../../identity/infrastructure/jwt-session-token.js';
import { SESSION_COOKIE_NAME, type AuthCookies } from '../../identity/presentation/auth-cookies.js';
import {
  AdminInputValidator,
  ChangeAdminPassword,
  GetAdminDashboard,
  GetAdminProfile,
  GetAdminSettings,
  UpdateAdminProfile,
  UpdateAdminSettings,
} from '../application/admin-operations-use-cases.js';

export class AdminOperationsController implements HttpController {
  constructor(
    private readonly lookupSession: LookupSession,
    private readonly getProfile: GetAdminProfile,
    private readonly updateProfile: UpdateAdminProfile,
    private readonly changePassword: ChangeAdminPassword,
    private readonly getSettings: GetAdminSettings,
    private readonly updateSettings: UpdateAdminSettings,
    private readonly getDashboard: GetAdminDashboard,
    private readonly refreshSessions: RefreshSessions,
    private readonly sessionToken: SessionToken,
    private readonly cookies: AuthCookies,
  ) {}

  async handle(request: HttpRequest): Promise<HttpResponse> {
    const identity = await this.lookupSession.execute(request.cookies?.[SESSION_COOKIE_NAME]);
    if (identity.role !== 'ADMINISTRADOR') {
      throw new HttpError(403, 'No tiene permiso para esta operación.', 'FORBIDDEN');
    }

    if (request.method === 'GET' && request.path === '/api/admin/profile') {
      return { statusCode: 200, body: this.getProfile.execute(identity) };
    }
    if (request.method === 'PUT' && request.path === '/api/admin/profile') {
      const input = AdminInputValidator.parseProfileBody(request.body);
      return { statusCode: 200, body: await this.updateProfile.execute(identity, input) };
    }
    if (request.method === 'PATCH' && request.path === '/api/admin/profile/password') {
      const input = AdminInputValidator.parsePasswordBody(request.body);
      await this.changePassword.execute(identity, input);
      // Revoca todas las sesiones y entrega una nueva solo a quien probó la contraseña actual.
      await this.refreshSessions.revokeAccount(identity.id, identity.role);
      const access = await this.sessionToken.issue(identity.id, identity.role);
      const refresh = await this.refreshSessions.issue(identity.id, identity.role);
      return {
        statusCode: 200,
        body: { message: 'Contraseña actualizada correctamente.' },
        headers: { 'set-cookie': [this.cookies.access(access), this.cookies.refresh(refresh)] },
      };
    }
    if (request.method === 'GET' && request.path === '/api/admin/settings') {
      return { statusCode: 200, body: await this.getSettings.execute() };
    }
    if (request.method === 'PUT' && request.path === '/api/admin/settings') {
      const input = AdminInputValidator.parseSettingsBody(request.body);
      return { statusCode: 200, body: await this.updateSettings.execute(input) };
    }
    if (request.method === 'GET' && request.path === '/api/admin/dashboard') {
      const range = AdminInputValidator.parseDashboardRange(request.query?.range);
      return { statusCode: 200, body: await this.getDashboard.execute(range) };
    }

    throw new HttpError(404, 'La ruta solicitada no existe.', 'ROUTE_NOT_FOUND');
  }
}
