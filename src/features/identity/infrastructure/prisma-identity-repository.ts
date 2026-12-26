import { IdentityEmailConflictError } from '../application/identity-repository.js';
import type { CustomerProfileUpdate, IdentityRepository } from '../application/identity-repository.js';
import type { IdentityAccount, IdentityRole } from '../domain/identity.js';

interface PrismaIdentityDelegate {
  findUnique(args: unknown): Promise<unknown>;
  create(args: unknown): Promise<unknown>;
  update(args: unknown): Promise<unknown>;
  updateMany(args: unknown): Promise<{ count: number }>;
}

interface PrismaIdentityClient {
  readonly administrador: PrismaIdentityDelegate;
  readonly cliente: PrismaIdentityDelegate;
}

interface StoredIdentity {
  readonly id: number | string;
  readonly correo: string;
  readonly hashContrasena: string;
  readonly activo: boolean;
  readonly nombre?: string | null;
  readonly telefono?: string | null;
  readonly direccion?: string | null;
  readonly ciudad?: string | null;
}

export class PrismaIdentityRepository implements IdentityRepository {
  private readonly client: PrismaIdentityClient;

  constructor(prismaClient: object) {
    // El contrato español de los modelos lo concreta el esquema administrado por Prisma.
    this.client = prismaClient as PrismaIdentityClient;
  }

  async findAdministratorByEmail(email: string): Promise<IdentityAccount | null> {
    const record = await this.client.administrador.findUnique({
      where: { correo: email },
    });
    return record ? this.toAccount(record, 'ADMINISTRADOR') : null;
  }

  async findCustomerByEmail(email: string): Promise<IdentityAccount | null> {
    const record = await this.client.cliente.findUnique({
      where: { correo: email },
    });
    return record ? this.toAccount(record, 'CLIENTE') : null;
  }

  async findByIdAndRole(id: string, role: IdentityRole): Promise<IdentityAccount | null> {
    const numericId = this.numericId(id);
    if (!numericId) return null;
    const delegate =
      role === 'ADMINISTRADOR' ? this.client.administrador : this.client.cliente;
    const record = await delegate.findUnique({ where: { id: numericId } });
    return record ? this.toAccount(record, role) : null;
  }

  async createCustomer(input: {
    readonly name: string;
    readonly email: string;
    readonly phone: string;
    readonly passwordHash: string;
  }): Promise<IdentityAccount> {
    try {
      const record = await this.client.cliente.create({
        data: {
          nombre: input.name,
          correo: input.email,
          telefono: input.phone,
          hashContrasena: input.passwordHash,
          activo: true,
        },
      });
      return this.toAccount(record, 'CLIENTE');
    } catch (error: unknown) {
      if (this.isUniqueViolation(error)) throw new IdentityEmailConflictError();
      throw error;
    }
  }

  async createAdministrator(input: {
    readonly name: string;
    readonly email: string;
    readonly passwordHash: string;
  }): Promise<IdentityAccount> {
    try {
      const record = await this.client.administrador.create({
        data: {
          nombre: input.name,
          correo: input.email,
          hashContrasena: input.passwordHash,
          activo: true,
        },
      });
      return this.toAccount(record, 'ADMINISTRADOR');
    } catch (error: unknown) {
      if (this.isUniqueViolation(error)) throw new IdentityEmailConflictError();
      throw error;
    }
  }

  async updateCustomerProfile(
    id: string,
    input: CustomerProfileUpdate,
  ): Promise<IdentityAccount | null> {
    const numericId = this.numericId(id);
    if (!numericId) return null;
    try {
      const existing = await this.client.cliente.findUnique({ where: { id: numericId } });
      if (!existing) return null;
      const record = await this.client.cliente.update({
        where: { id: numericId },
        data: {
          nombre: input.name,
          correo: input.email,
          telefono: input.phone,
          ...(input.address !== undefined ? { direccion: input.address } : {}),
          ...(input.city !== undefined ? { ciudad: input.city } : {}),
        },
      });
      return this.toAccount(record, 'CLIENTE');
    } catch (error: unknown) {
      if (this.isUniqueViolation(error)) throw new IdentityEmailConflictError();
      throw error;
    }
  }

  async updateAdministratorProfile(
    id: string,
    input: { readonly name: string; readonly email: string; readonly phone: string | null },
  ): Promise<IdentityAccount | null> {
    const numericId = this.numericId(id);
    if (!numericId) return null;
    try {
      const existing = await this.client.administrador.findUnique({ where: { id: numericId } });
      if (!existing) return null;
      const record = await this.client.administrador.update({
        where: { id: numericId },
        data: {
          nombre: input.name,
          correo: input.email,
          telefono: input.phone,
        },
      });
      return this.toAccount(record, 'ADMINISTRADOR');
    } catch (error: unknown) {
      if (this.isUniqueViolation(error)) throw new IdentityEmailConflictError();
      throw error;
    }
  }

  async updateAdministratorPassword(id: string, passwordHash: string): Promise<boolean> {
    const numericId = this.numericId(id);
    if (!numericId) return false;
    const result = await this.client.administrador.updateMany({
      where: { id: numericId, activo: true },
      data: { hashContrasena: passwordHash },
    });
    return result.count > 0;
  }

  private numericId(id: string): number {
    if (!/^[1-9]\d*$/.test(id)) return 0;
    const value = Number(id);
    return Number.isSafeInteger(value) ? value : 0;
  }

  private toAccount(value: unknown, role: IdentityRole): IdentityAccount {
    if (!value || typeof value !== 'object') {
      throw new Error('Persistencia devolvió una cuenta inválida.');
    }
    const row = value as StoredIdentity;
    if (
      (typeof row.id !== 'string' && typeof row.id !== 'number') ||
      typeof row.correo !== 'string' ||
      typeof row.hashContrasena !== 'string' ||
      typeof row.activo !== 'boolean'
    ) {
      throw new Error('Persistencia devolvió una cuenta inválida.');
    }
    return {
      id: String(row.id),
      email: row.correo,
      passwordHash: row.hashContrasena,
      active: row.activo,
      name: typeof row.nombre === 'string' ? row.nombre : null,
      phone: typeof row.telefono === 'string' ? row.telefono : null,
      address: typeof row.direccion === 'string' ? row.direccion : null,
      city: typeof row.ciudad === 'string' ? row.ciudad : null,
      role,
    };
  }

  private isUniqueViolation(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'P2002'
    );
  }
}
