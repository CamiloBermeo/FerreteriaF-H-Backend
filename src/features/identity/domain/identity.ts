export type IdentityRole = 'ADMINISTRADOR' | 'CLIENTE';

export interface IdentityAccount {
  readonly id: string;
  readonly email: string;
  readonly name: string | null;
  readonly phone: string | null;
  readonly passwordHash: string;
  readonly address?: string | null;
  readonly city?: string | null;
  readonly active: boolean;
  readonly role: IdentityRole;
}

export interface AuthenticatedIdentity {
  readonly id: string;
  readonly email: string;
  readonly name: string | null;
  readonly phone: string | null;
  readonly role: IdentityRole;
}

export class IdentityDtoMapper {
  static toAuthenticatedIdentity(account: IdentityAccount): AuthenticatedIdentity {
    return {
      id: account.id,
      email: account.email,
      name: account.name,
      phone: account.phone,
      role: account.role,
    };
  }
}
