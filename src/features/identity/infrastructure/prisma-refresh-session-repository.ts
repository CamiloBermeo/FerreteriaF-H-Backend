import type { Prisma, PrismaClient } from '@prisma/client';
import type {
  RefreshSessionRecord,
  RefreshSessionRepository,
} from '../application/refresh-session-repository.js';
import type { IdentityRole } from '../domain/identity.js';

export class PrismaRefreshSessionRepository implements RefreshSessionRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async create(input: {
    readonly accountId: string;
    readonly role: IdentityRole;
    readonly family: string;
    readonly tokenHash: string;
    readonly expiresAt: Date;
  }): Promise<void> {
    await this.prisma.sesionRefresco.create({
      data: {
        rol: input.role,
        ...this.owner(input.accountId, input.role),
        familia: input.family,
        hashToken: input.tokenHash,
        fechaExpiracion: input.expiresAt,
      },
    });
  }

  async findByHash(tokenHash: string): Promise<RefreshSessionRecord | null> {
    const row = await this.prisma.sesionRefresco.findUnique({ where: { hashToken: tokenHash } });
    if (!row) return null;
    const accountId = row.rol === 'ADMINISTRADOR' ? row.administradorId : row.clienteId;
    if (accountId === null) return null;
    return {
      id: String(row.id),
      accountId: String(accountId),
      role: row.rol,
      family: row.familia,
      expiresAt: row.fechaExpiracion,
      replacedAt: row.fechaReemplazo,
      revokedAt: row.fechaRevocacion,
    };
  }

  rotate(
    current: RefreshSessionRecord,
    next: { readonly tokenHash: string; readonly expiresAt: Date },
    now: Date,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const replaced = await tx.sesionRefresco.updateMany({
        where: { id: Number(current.id), fechaReemplazo: null, fechaRevocacion: null },
        data: { fechaReemplazo: now },
      });
      if (replaced.count !== 1) return false;
      await tx.sesionRefresco.create({
        data: {
          rol: current.role,
          ...this.owner(current.accountId, current.role),
          familia: current.family,
          hashToken: next.tokenHash,
          fechaExpiracion: next.expiresAt,
        },
      });
      return true;
    });
  }

  async revokeFamily(family: string, now: Date): Promise<void> {
    await this.revoke({ familia: family }, now);
  }

  async revokeAccount(accountId: string, role: IdentityRole, now: Date): Promise<void> {
    await this.revoke({ rol: role, ...this.owner(accountId, role) }, now);
  }

  private async revoke(where: Prisma.SesionRefrescoWhereInput, now: Date): Promise<void> {
    // Dos sentencias: si la primera esperó a una rotación en curso, la segunda
    // (con una lectura nueva) alcanza también el token recién insertado.
    for (let pass = 0; pass < 2; pass += 1) {
      await this.prisma.sesionRefresco.updateMany({
        where: { ...where, fechaRevocacion: null },
        data: { fechaRevocacion: now },
      });
    }
  }

  /** Cada sesión pertenece exactamente a una cuenta, determinada por el rol. */
  private owner(accountId: string, role: IdentityRole) {
    const id = Number(accountId);
    return role === 'ADMINISTRADOR' ? { administradorId: id } : { clienteId: id };
  }
}
