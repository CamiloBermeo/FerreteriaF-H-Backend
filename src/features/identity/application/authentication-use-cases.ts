import { HttpError } from '../../../shared/errors/http-error.js';
import {
  IdentityEmailConflictError,
  type IdentityRepository,
  type PasswordHasher,
} from './identity-repository.js';
import type { AuthenticatedIdentity, IdentityRole } from '../domain/identity.js';
import { IdentityDtoMapper } from '../domain/identity.js';
import type { SessionToken } from '../infrastructure/jwt-session-token.js';

const INVALID_CREDENTIALS = 'Correo o contraseña inválidos.';

export interface CustomerRegistration {
  readonly name: string;
  readonly email: string;
  readonly phone: string;
  readonly password: string;
}

export class RegisterCustomer {
  constructor(
    private readonly repository: IdentityRepository,
    private readonly passwordHasher: PasswordHasher,
  ) {}

  async execute(input: CustomerRegistration): Promise<AuthenticatedIdentity> {
    const [customer, administrator] = await Promise.all([
      this.repository.findCustomerByEmail(input.email),
      this.repository.findAdministratorByEmail(input.email),
    ]);
    if (customer || administrator) {
      throw new HttpError(409, 'El correo ya está registrado.', 'EMAIL_ALREADY_REGISTERED');
    }

    try {
      const account = await this.repository.createCustomer({
        name: input.name,
        email: input.email,
        phone: input.phone,
        passwordHash: await this.passwordHasher.hash(input.password),
      });
      return IdentityDtoMapper.toAuthenticatedIdentity(account);
    } catch (error: unknown) {
      if (error instanceof IdentityEmailConflictError) {
        throw new HttpError(409, 'El correo ya está registrado.', 'EMAIL_ALREADY_REGISTERED');
      }
      throw error;
    }
  }
}

export class LoginIdentity {
  constructor(
    private readonly repository: IdentityRepository,
    private readonly passwordHasher: PasswordHasher,
    private readonly role: IdentityRole,
  ) {}

  async execute(email: string, password: string): Promise<AuthenticatedIdentity> {
    const account =
      this.role === 'ADMINISTRADOR'
        ? await this.repository.findAdministratorByEmail(email)
        : await this.repository.findCustomerByEmail(email);
    if (
      !account ||
      !account.active ||
      account.role !== this.role ||
      !(await this.passwordHasher.verify(account.passwordHash, password))
    ) {
      throw new HttpError(401, INVALID_CREDENTIALS, 'INVALID_CREDENTIALS');
    }
    return IdentityDtoMapper.toAuthenticatedIdentity(account);
  }
}

export class LookupSession {
  constructor(
    private readonly repository: IdentityRepository,
    private readonly sessionToken: SessionToken,
  ) {}

  async execute(token: string | undefined): Promise<AuthenticatedIdentity> {
    if (!token) throw new HttpError(401, 'La sesión no es válida.', 'UNAUTHENTICATED');
    const claims = await this.sessionToken.verify(token);
    if (!claims) throw new HttpError(401, 'La sesión no es válida.', 'UNAUTHENTICATED');
    const account = await this.repository.findByIdAndRole(claims.subject, claims.role);
    if (!account || !account.active) {
      throw new HttpError(401, 'La sesión no es válida.', 'UNAUTHENTICATED');
    }
    return IdentityDtoMapper.toAuthenticatedIdentity(account);
  }
}

export class BootstrapAdministrator {
  constructor(
    private readonly repository: IdentityRepository,
    private readonly passwordHasher: PasswordHasher,
  ) {}

  async execute(input: {
    readonly name: string;
    readonly email: string;
    readonly password: string;
  }): Promise<AuthenticatedIdentity> {
    const [administrator, customer] = await Promise.all([
      this.repository.findAdministratorByEmail(input.email),
      this.repository.findCustomerByEmail(input.email),
    ]);
    if (administrator || customer) {
      throw new HttpError(409, 'El correo ya está registrado.', 'EMAIL_ALREADY_REGISTERED');
    }
    const account = await this.repository.createAdministrator({
      name: input.name,
      email: input.email,
      passwordHash: await this.passwordHasher.hash(input.password),
    });
    return IdentityDtoMapper.toAuthenticatedIdentity(account);
  }
}

