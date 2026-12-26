import { HttpError } from '../../../shared/errors/http-error.js';
import {
  IdentityEmailConflictError,
  type IdentityRepository,
  type PasswordHasher,
} from '../../identity/application/identity-repository.js';
import type { AuthenticatedIdentity } from '../../identity/domain/identity.js';
import {
  DASHBOARD_RANGES,
  type AdminDashboardDto,
  type AdminProfileDto,
  type AdminSettingsDto,
  type DashboardRange,
} from '../domain/admin-operations.js';
import type { AdminOperationsRepository } from './admin-operations-repository.js';

export class AdminProfileMapper {
  static toDto(identity: AuthenticatedIdentity): AdminProfileDto {
    const fullName = identity.name ?? '';
    const avatarInitials = fullName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join('');
    return {
      id: identity.id,
      fullName,
      name: fullName,
      email: identity.email,
      phone: identity.phone ?? '',
      role: 'ADMINISTRADOR',
      avatarInitials,
    };
  }
}

export class GetAdminProfile {
  execute(identity: AuthenticatedIdentity): AdminProfileDto {
    if (identity.role !== 'ADMINISTRADOR') {
      throw new HttpError(403, 'No tiene permiso para esta operación.', 'FORBIDDEN');
    }
    return AdminProfileMapper.toDto(identity);
  }
}

export class UpdateAdminProfile {
  constructor(private readonly repository: IdentityRepository) {}

  async execute(
    identity: AuthenticatedIdentity,
    input: { readonly fullName: string; readonly email: string; readonly phone: string },
  ): Promise<AdminProfileDto> {
    if (identity.role !== 'ADMINISTRADOR') {
      throw new HttpError(403, 'No tiene permiso para esta operación.', 'FORBIDDEN');
    }
    if (input.email !== identity.email) {
      const [existingAdmin, existingCustomer] = await Promise.all([
        this.repository.findAdministratorByEmail(input.email),
        this.repository.findCustomerByEmail(input.email),
      ]);
      if ((existingAdmin && existingAdmin.id !== identity.id) || existingCustomer) {
        throw new HttpError(409, 'El correo ya está registrado.', 'EMAIL_ALREADY_REGISTERED');
      }
    }
    try {
      const updated = await this.repository.updateAdministratorProfile(identity.id, {
        name: input.fullName,
        email: input.email,
        phone: input.phone || null,
      });
      if (!updated) {
        throw new HttpError(404, 'La cuenta no existe.', 'ACCOUNT_NOT_FOUND');
      }
      return AdminProfileMapper.toDto({
        id: updated.id,
        email: updated.email,
        name: updated.name,
        phone: updated.phone,
        role: 'ADMINISTRADOR',
      });
    } catch (error: unknown) {
      if (error instanceof IdentityEmailConflictError) {
        throw new HttpError(409, 'El correo ya está registrado.', 'EMAIL_ALREADY_REGISTERED');
      }
      throw error;
    }
  }
}

export class ChangeAdminPassword {
  constructor(
    private readonly repository: IdentityRepository,
    private readonly passwordHasher: PasswordHasher,
  ) {}

  async execute(
    identity: AuthenticatedIdentity,
    input: { readonly currentPassword: string; readonly newPassword: string },
  ): Promise<void> {
    if (identity.role !== 'ADMINISTRADOR') {
      throw new HttpError(403, 'No tiene permiso para esta operación.', 'FORBIDDEN');
    }
    const account = await this.repository.findByIdAndRole(identity.id, 'ADMINISTRADOR');
    if (!account || !account.active) {
      throw new HttpError(401, 'La sesión no es válida.', 'UNAUTHENTICATED');
    }
    const valid = await this.passwordHasher.verify(account.passwordHash, input.currentPassword);
    if (!valid) {
      throw new HttpError(401, 'La contraseña actual no es correcta.', 'INVALID_CURRENT_PASSWORD');
    }
    const newHash = await this.passwordHasher.hash(input.newPassword);
    const updated = await this.repository.updateAdministratorPassword(identity.id, newHash);
    if (!updated) {
      throw new HttpError(404, 'La cuenta no existe.', 'ACCOUNT_NOT_FOUND');
    }
  }
}

export class GetAdminSettings {
  constructor(private readonly repository: AdminOperationsRepository) {}

  execute(): Promise<AdminSettingsDto> {
    return this.repository.getSettings();
  }
}

export class UpdateAdminSettings {
  constructor(private readonly repository: AdminOperationsRepository) {}

  execute(input: AdminSettingsDto): Promise<AdminSettingsDto> {
    return this.repository.saveSettings(input);
  }
}

export class GetAdminDashboard {
  constructor(
    private readonly repository: AdminOperationsRepository,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  execute(range: DashboardRange): Promise<AdminDashboardDto> {
    return this.repository.getDashboard(range, this.clock());
  }
}

export class AdminInputValidator {
  static parseProfileBody(body: unknown): {
    readonly fullName: string;
    readonly email: string;
    readonly phone: string;
  } {
    const value = this.objectBody(body);
    const fullName = this.requiredText(value.fullName ?? value.name, 'fullName', 160);
    const email = this.email(value.email);
    const phone = value.phone === undefined || value.phone === null
      ? ''
      : this.optionalText(value.phone, 'phone', 32);
    if (phone.length > 0 && phone.length < 7) {
      throw this.invalid('El teléfono no es válido.');
    }
    return { fullName, email, phone };
  }

  static parsePasswordBody(body: unknown): {
    readonly currentPassword: string;
    readonly newPassword: string;
  } {
    const value = this.objectBody(body);
    const currentPassword = value.currentPassword;
    const newPassword = value.newPassword ?? value.nextPassword;
    if (
      typeof currentPassword !== 'string' ||
      currentPassword.length === 0 ||
      Buffer.byteLength(currentPassword, 'utf8') > 128
    ) {
      throw this.invalid('La contraseña actual no es válida.');
    }
    if (
      typeof newPassword !== 'string' ||
      newPassword.length < 8 ||
      Buffer.byteLength(newPassword, 'utf8') > 128
    ) {
      throw this.invalid('La nueva contraseña debe tener entre 8 y 128 caracteres.');
    }
    return { currentPassword, newPassword };
  }

  static parseSettingsBody(body: unknown): AdminSettingsDto {
    const value = this.objectBody(body);
    const lowStockThreshold = this.integer(value.lowStockThreshold, 'lowStockThreshold', 1, 1_000_000);
    const lowStockAlertsEnabled = this.boolean(value.lowStockAlertsEnabled, 'lowStockAlertsEnabled');
    const storeName = this.requiredText(value.storeName, 'storeName', 120);
    const rawContactEmail = value.contactEmail;
    const contactEmail =
      rawContactEmail === undefined || rawContactEmail === null || rawContactEmail === ''
        ? ''
        : this.email(rawContactEmail);
    const deliveryDays = this.integer(value.deliveryDays, 'deliveryDays', 0, 365);
    const minimumDiscountBadge = this.integer(
      value.minimumDiscountBadge,
      'minimumDiscountBadge',
      0,
      100,
    );
    const rawNotifications = this.objectBody(value.notifications, 'notifications');
    return {
      currency: 'COP',
      lowStockThreshold,
      lowStockAlertsEnabled,
      storeName,
      contactEmail,
      deliveryDays,
      notifications: {
        newOrders: this.boolean(rawNotifications.newOrders, 'notifications.newOrders'),
        cancelledOrders: this.boolean(rawNotifications.cancelledOrders, 'notifications.cancelledOrders'),
        lowStock: this.boolean(rawNotifications.lowStock, 'notifications.lowStock'),
      },
      minimumDiscountBadge,
    };
  }

  static parseDashboardRange(rawRange: string | undefined): DashboardRange {
    const normalized = rawRange?.trim() || '30d';
    if (!DASHBOARD_RANGES.includes(normalized as DashboardRange)) {
      throw this.invalid(
        `El rango debe ser uno de: ${DASHBOARD_RANGES.join(', ')}.`,
      );
    }
    return normalized as DashboardRange;
  }

  private static objectBody(body: unknown, field = 'body'): Record<string, unknown> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw this.invalid(`El campo ${field} no es válido.`);
    }
    return body as Record<string, unknown>;
  }

  private static requiredText(value: unknown, field: string, maxLength: number): string {
    if (typeof value !== 'string') throw this.invalid(`El campo ${field} es requerido.`);
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed.length > maxLength) {
      throw this.invalid(`El campo ${field} no es válido.`);
    }
    return trimmed;
  }

  private static optionalText(value: unknown, field: string, maxLength: number): string {
    if (typeof value !== 'string') throw this.invalid(`El campo ${field} no es válido.`);
    const trimmed = value.trim();
    if (trimmed.length > maxLength) {
      throw this.invalid(`El campo ${field} supera la longitud permitida.`);
    }
    return trimmed;
  }

  private static email(value: unknown): string {
    if (typeof value !== 'string') throw this.invalid('El correo no es válido.');
    const normalized = value.trim().toLowerCase();
    if (normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
      throw this.invalid('El correo no es válido.');
    }
    return normalized;
  }

  private static integer(value: unknown, field: string, min: number, max: number): number {
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < min ||
      value > max
    ) {
      throw this.invalid(`El campo ${field} debe ser un entero entre ${min} y ${max}.`);
    }
    return value;
  }

  private static boolean(value: unknown, field: string): boolean {
    if (typeof value !== 'boolean') {
      throw this.invalid(`El campo ${field} debe ser booleano.`);
    }
    return value;
  }

  private static invalid(message: string): HttpError {
    return new HttpError(400, message, 'VALIDATION_ERROR');
  }
}
