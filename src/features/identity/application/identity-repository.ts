import type { IdentityAccount, IdentityRole } from '../domain/identity.js';

export class IdentityEmailConflictError extends Error {
  constructor() {
    super('Email conflict.');
    this.name = 'IdentityEmailConflictError';
  }
}

export interface CustomerProfileUpdate {
  readonly name: string;
  readonly email: string;
  readonly phone: string;
  /** `undefined` conserva el valor guardado; `null` lo borra. */
  readonly address?: string | null;
  readonly city?: string | null;
}

export interface IdentityRepository {
  findAdministratorByEmail(email: string): Promise<IdentityAccount | null>;
  findCustomerByEmail(email: string): Promise<IdentityAccount | null>;
  findByIdAndRole(id: string, role: IdentityRole): Promise<IdentityAccount | null>;
  createCustomer(input: {
    readonly name: string;
    readonly email: string;
    readonly phone: string;
    readonly passwordHash: string;
  }): Promise<IdentityAccount>;
  createAdministrator(input: {
    readonly name: string;
    readonly email: string;
    readonly passwordHash: string;
  }): Promise<IdentityAccount>;
  updateCustomerProfile(
    id: string,
    input: CustomerProfileUpdate,
  ): Promise<IdentityAccount | null>;
  updateAdministratorProfile(
    id: string,
    input: { readonly name: string; readonly email: string; readonly phone: string | null },
  ): Promise<IdentityAccount | null>;
  updateAdministratorPassword(id: string, passwordHash: string): Promise<boolean>;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(passwordHash: string, password: string): Promise<boolean>;
}
