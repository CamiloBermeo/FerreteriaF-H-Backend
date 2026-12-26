import { HttpError } from '../../../shared/errors/http-error.js';
import type { HttpController, HttpRequest, HttpResponse } from '../../../shared/http/http-contracts.js';
import type { LookupSession } from '../application/authentication-use-cases.js';
import {
  IdentityEmailConflictError,
  type CustomerProfileUpdate,
  type IdentityRepository,
} from '../application/identity-repository.js';
import {
  IdentityDtoMapper,
  type AuthenticatedIdentity,
  type IdentityAccount,
} from '../domain/identity.js';
import { SESSION_COOKIE_NAME } from './auth-controller.js';

export class CustomerProfileController implements HttpController {
  constructor(
    private readonly lookupSession: LookupSession,
    private readonly repository: IdentityRepository,
  ) {}

  async handle(request: HttpRequest): Promise<HttpResponse> {
    const identity = await this.lookupSession.execute(request.cookies?.[SESSION_COOKIE_NAME]);
    if (identity.role !== 'CLIENTE') {
      throw new HttpError(403, 'No tiene permiso para esta operación.', 'FORBIDDEN');
    }

    if (request.method === 'GET' && request.path === '/api/customer/profile') {
      const account = await this.repository.findByIdAndRole(identity.id, 'CLIENTE');
      return {
        statusCode: 200,
        body: this.profile(identity, account),
      };
    }

    if (request.method === 'PUT' && request.path === '/api/customer/profile') {
      const input = this.parseUpdateBody(request.body);
      if (input.email !== identity.email) {
        const [existingCustomer, existingAdmin] = await Promise.all([
          this.repository.findCustomerByEmail(input.email),
          this.repository.findAdministratorByEmail(input.email),
        ]);
        if (
          (existingCustomer && existingCustomer.id !== identity.id) ||
          existingAdmin
        ) {
          throw new HttpError(409, 'El correo ya está registrado.', 'EMAIL_ALREADY_REGISTERED');
        }
      }
      try {
        const updated = await this.repository.updateCustomerProfile(identity.id, input);
        if (!updated) {
          throw new HttpError(404, 'La cuenta no existe.', 'ACCOUNT_NOT_FOUND');
        }
        const dto = IdentityDtoMapper.toAuthenticatedIdentity(updated);
        return { statusCode: 200, body: this.profile(dto, updated) };
      } catch (error: unknown) {
        if (error instanceof IdentityEmailConflictError) {
          throw new HttpError(409, 'El correo ya está registrado.', 'EMAIL_ALREADY_REGISTERED');
        }
        throw error;
      }
    }

    throw new HttpError(404, 'La ruta solicitada no existe.', 'ROUTE_NOT_FOUND');
  }

  private profile(identity: AuthenticatedIdentity, account: IdentityAccount | null) {
    return {
      ...identity,
      fullName: identity.name ?? '',
      address: account?.address ?? null,
      city: account?.city ?? null,
    };
  }

  private parseUpdateBody(body: unknown): CustomerProfileUpdate {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HttpError(400, 'El cuerpo de la solicitud no es válido.', 'VALIDATION_ERROR');
    }
    const value = body as Record<string, unknown>;
    const name = this.requiredText(value.fullName ?? value.name, 'fullName', 160);
    const phone = this.requiredText(value.phone, 'phone', 32);
    const email = this.email(value.email);
    const address = this.optionalText(value.address, 'address', 300);
    const city = this.optionalText(value.city, 'city', 120);
    return {
      name,
      email,
      phone,
      ...(address !== undefined ? { address } : {}),
      ...(city !== undefined ? { city } : {}),
    };
  }

  private optionalText(value: unknown, field: string, maxLength: number): string | null | undefined {
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (typeof value !== 'string' || value.trim().length > maxLength) {
      throw new HttpError(400, `El campo ${field} no es válido.`, 'VALIDATION_ERROR');
    }
    return value.trim() || null;
  }

  private requiredText(value: unknown, field: string, maxLength: number): string {
    if (typeof value !== 'string') {
      throw new HttpError(400, `El campo ${field} es requerido.`, 'VALIDATION_ERROR');
    }
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed.length > maxLength) {
      throw new HttpError(400, `El campo ${field} no es válido.`, 'VALIDATION_ERROR');
    }
    return trimmed;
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
}
