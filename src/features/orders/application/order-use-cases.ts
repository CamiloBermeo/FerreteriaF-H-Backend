import { HttpError } from '../../../shared/errors/http-error.js';
import type { AuthenticatedIdentity } from '../../identity/domain/identity.js';
import {
  ORDER_STATUSES,
  OrderViewMapper,
  PAYMENT_STATUSES,
  type PaymentDecision,
  type PaymentMethod,
  type PaymentStatus,
  type OrderDeliveryInput,
  type OrderDto,
  type OrderItemInput,
  type OrderPageDto,
  type OrderStatus,
} from '../domain/order.js';
import { PaymentProofParser, type PaymentProof } from '../domain/payment-proof.js';
import type { OrderListFilter, OrderRepository } from './order-repository.js';
import type { PaymentProofStorage } from './payment-proof-storage.js';

const MAX_DATABASE_INTEGER = 2_147_483_647;

export class CreateOrder {
  constructor(
    private readonly repository: OrderRepository,
    private readonly proofStorage: PaymentProofStorage,
  ) {}

  async execute(identity: AuthenticatedIdentity, input: CreateOrderInput): Promise<OrderDto> {
    if (identity.role !== 'CLIENTE') {
      throw new HttpError(403, 'Solo los clientes pueden crear pedidos.', 'FORBIDDEN');
    }
    const replay = await this.repository.findByIdempotencyKey(identity.id, input.idempotencyKey);
    if (replay) return OrderViewMapper.toDto(replay.order, 'CLIENTE');

    const aggregated = new Map<string, number>();
    for (const item of input.items) {
      const next = (aggregated.get(item.productId) ?? 0) + item.quantity;
      if (!Number.isSafeInteger(next) || next < 1 || next > MAX_DATABASE_INTEGER) {
        throw new HttpError(400, 'La cantidad del producto no es válida.', 'VALIDATION_ERROR');
      }
      aggregated.set(item.productId, next);
    }
    const normalizedItems = [...aggregated.entries()]
      .sort(([left], [right]) => Number(left) - Number(right))
      .map(([productId, quantity]) => ({ productId, quantity }));
    const proofName = input.paymentProof
      ? await this.proofStorage.save(input.paymentProof.bytes, input.paymentProof.extension)
      : null;
    try {
      const order = await this.repository.createOrder({
        customerId: identity.id,
        items: normalizedItems,
        delivery: input.delivery,
        paymentMethod: input.paymentMethod,
        idempotencyKey: input.idempotencyKey,
        paymentProofName: proofName,
      });
      return OrderViewMapper.toDto(order, 'CLIENTE');
    } catch (error: unknown) {
      // Una confirmación simultánea con la misma clave pudo ganar (choque de clave
      // o falta de stock por su propia reserva). Si la consulta falla, se conserva
      // el archivo para no borrar uno que pudiera estar referenciado.
      const existing = await this.repository
        .findByIdempotencyKey(identity.id, input.idempotencyKey)
        .catch(() => undefined);
      if (proofName && existing !== undefined && existing?.paymentProofName !== proofName) {
        await this.proofStorage.delete(proofName);
      }
      if (existing) return OrderViewMapper.toDto(existing.order, 'CLIENTE');
      throw error;
    }
  }
}

export class ListOrders {
  constructor(private readonly repository: OrderRepository) {}

  async execute(
    identity: AuthenticatedIdentity,
    query: {
      readonly page: number;
      readonly limit: number;
      readonly status?: OrderStatus;
      readonly paymentStatus?: PaymentStatus;
    },
  ): Promise<OrderPageDto> {
    const filter: OrderListFilter = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.paymentStatus ? { paymentStatus: query.paymentStatus } : {}),
      ...(identity.role === 'CLIENTE' ? { customerId: identity.id } : {}),
    };
    const result = await this.repository.findOrderPage(filter, query.page, query.limit);
    return {
      items: result.items.map((order) => OrderViewMapper.toDto(order, identity.role)),
      pagination: {
        page: query.page,
        limit: query.limit,
        total: result.total,
        totalPages: Math.ceil(result.total / query.limit),
      },
    };
  }
}

export class GetOrderDetail {
  constructor(private readonly repository: OrderRepository) {}

  async execute(identity: AuthenticatedIdentity, orderId: string): Promise<OrderDto> {
    const order = await this.repository.findOrderById(orderId);
    if (!order) {
      throw new HttpError(404, 'El pedido no existe.', 'ORDER_NOT_FOUND');
    }
    if (identity.role === 'CLIENTE' && order.customer.id !== identity.id) {
      // No se revela la existencia ni los datos de pedidos ajenos.
      throw new HttpError(404, 'El pedido no existe.', 'ORDER_NOT_FOUND');
    }
    return OrderViewMapper.toDto(order, identity.role);
  }
}

export class TransitionOrderStatus {
  constructor(private readonly repository: OrderRepository) {}

  async execute(
    identity: AuthenticatedIdentity,
    input: { readonly orderId: string; readonly status: OrderStatus; readonly note?: string },
  ): Promise<OrderDto> {
    if (identity.role !== 'ADMINISTRADOR') {
      throw new HttpError(403, 'No tiene permiso para esta operación.', 'FORBIDDEN');
    }
    const order = await this.repository.transitionStatus({
      orderId: input.orderId,
      nextStatus: input.status,
      administratorId: identity.id,
      ...(input.note ? { note: input.note } : {}),
    });
    return OrderViewMapper.toDto(order, identity.role);
  }
}

export class DecidePayment {
  constructor(private readonly repository: OrderRepository) {}

  async execute(
    identity: AuthenticatedIdentity,
    input: { readonly orderId: string; readonly decision: PaymentDecision; readonly reason: string | null },
  ): Promise<OrderDto> {
    if (identity.role !== 'ADMINISTRADOR') {
      throw new HttpError(403, 'No tiene permiso para esta operación.', 'FORBIDDEN');
    }
    const order = await this.repository.decidePayment({ ...input, administratorId: identity.id });
    return OrderViewMapper.toDto(order, identity.role);
  }
}

export class GetPaymentProof {
  constructor(
    private readonly repository: OrderRepository,
    private readonly proofStorage: PaymentProofStorage,
  ) {}

  async execute(
    identity: AuthenticatedIdentity,
    orderId: string,
  ): Promise<{ readonly bytes: Buffer; readonly extension: PaymentProof['extension'] }> {
    if (identity.role !== 'ADMINISTRADOR') {
      throw new HttpError(403, 'No tiene permiso para esta operación.', 'FORBIDDEN');
    }
    const name = await this.repository.findPaymentProofName(orderId);
    const bytes = name ? await this.proofStorage.read(name) : null;
    if (!name || !bytes) {
      throw new HttpError(404, 'El comprobante no existe.', 'PAYMENT_PROOF_NOT_FOUND');
    }
    return { bytes, extension: name.slice(name.lastIndexOf('.') + 1) as PaymentProof['extension'] };
  }
}

export interface CreateOrderInput {
  readonly items: readonly OrderItemInput[];
  readonly delivery: OrderDeliveryInput;
  readonly paymentMethod: PaymentMethod;
  readonly idempotencyKey: string;
  readonly paymentProof: PaymentProof | null;
}

export class OrderInputValidator {
  static parseCreateBody(body: unknown): CreateOrderInput {
    const value = this.objectBody(body);
    if (!Array.isArray(value.items) || value.items.length === 0 || value.items.length > 100) {
      throw this.invalid('El pedido debe contener al menos un producto.');
    }
    const items = value.items.map((raw) => this.parseItem(raw));
    const delivery = this.parseDelivery(value.delivery);
    const paymentMethod = value.paymentMethod;
    if (paymentMethod !== 'CASH_ON_DELIVERY' && paymentMethod !== 'BANK_TRANSFER') {
      throw this.invalid('El método de pago debe ser CASH_ON_DELIVERY o BANK_TRANSFER.');
    }
    const key = value.idempotencyKey;
    if (
      typeof key !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)
    ) {
      throw this.invalid('idempotencyKey debe ser un UUID.');
    }
    if (paymentMethod === 'CASH_ON_DELIVERY' && value.paymentProof != null) {
      throw this.invalid('El comprobante solo se admite en pagos por transferencia.');
    }
    return {
      items,
      delivery,
      paymentMethod,
      idempotencyKey: key.toLowerCase(),
      paymentProof: paymentMethod === 'BANK_TRANSFER' ? PaymentProofParser.parse(value.paymentProof) : null,
    };
  }

  static parseDecisionBody(body: unknown): {
    readonly decision: PaymentDecision;
    readonly reason: string | null;
  } {
    const value = this.objectBody(body);
    const decision = value.decision;
    if (decision !== 'APPROVE' && decision !== 'REJECT') {
      throw this.invalid('La decisión debe ser APPROVE o REJECT.');
    }
    const reason = value.reason === undefined || value.reason === null
      ? ''
      : this.optionalText(value.reason, 'reason', 500);
    if (decision === 'REJECT' && !reason) {
      throw this.invalid('Debe indicar el motivo del rechazo.');
    }
    return { decision, reason: reason || null };
  }

  static parsePaymentStatus(value: string): PaymentStatus {
    if (!PAYMENT_STATUSES.includes(value as PaymentStatus)) {
      throw this.invalid(`paymentStatus debe ser uno de: ${PAYMENT_STATUSES.join(', ')}.`);
    }
    return value as PaymentStatus;
  }

  static parseStatusBody(body: unknown): { readonly status: OrderStatus; readonly note?: string } {
    const value = this.objectBody(body);
    const status = this.parseStatus(value.status);
    if (!status) {
      throw this.invalid(
        `El estado debe ser uno de: ${ORDER_STATUSES.join(', ')}.`,
      );
    }
    const note = value.note === undefined || value.note === null
      ? undefined
      : this.optionalText(value.note, 'note', 500);
    return { status, ...(note ? { note } : {}) };
  }

  static parseStatus(value: unknown): OrderStatus | null {
    if (typeof value !== 'string') return null;
    const normalized = value.trim();
    return ORDER_STATUSES.includes(normalized as OrderStatus)
      ? (normalized as OrderStatus)
      : null;
  }

  static parseId(value: string | undefined): string {
    if (!value || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw this.invalid('El identificador del pedido no es válido.');
    }
    return value;
  }

  private static parseItem(raw: unknown): OrderItemInput {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw this.invalid('Cada línea del pedido debe ser un objeto válido.');
    }
    const item = raw as Record<string, unknown>;
    const rawId = typeof item.productId === 'number' && Number.isSafeInteger(item.productId)
      ? String(item.productId)
      : typeof item.productId === 'string'
        ? item.productId.trim()
        : '';
    if (!/^[1-9]\d*$/.test(rawId) || !Number.isSafeInteger(Number(rawId))) {
      throw this.invalid('El identificador del producto no es válido.');
    }
    if (
      typeof item.quantity !== 'number' ||
      !Number.isSafeInteger(item.quantity) ||
      item.quantity < 1 ||
      item.quantity > MAX_DATABASE_INTEGER
    ) {
      throw this.invalid('La cantidad de cada producto debe ser un entero positivo.');
    }
    return { productId: rawId, quantity: item.quantity };
  }

  private static parseDelivery(raw: unknown): OrderDeliveryInput {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw this.invalid('Los datos de entrega son requeridos.');
    }
    const value = raw as Record<string, unknown>;
    const fullName = this.requiredText(value.fullName, 'delivery.fullName', 160);
    const phone = this.requiredText(value.phone, 'delivery.phone', 32);
    const address = this.requiredText(value.address, 'delivery.address', 300);
    const city = this.requiredText(value.city, 'delivery.city', 120);
    const notes = value.notes === undefined || value.notes === null
      ? undefined
      : this.optionalText(value.notes, 'delivery.notes', 500);
    return {
      fullName,
      phone,
      address,
      city,
      ...(notes ? { notes } : {}),
    };
  }

  private static objectBody(body: unknown): Record<string, unknown> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw this.invalid('El cuerpo de la solicitud no es válido.');
    }
    return body as Record<string, unknown>;
  }

  private static requiredText(value: unknown, field: string, maxLength: number): string {
    if (typeof value !== 'string') {
      throw this.invalid(`El campo ${field} es requerido.`);
    }
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed.length > maxLength) {
      throw this.invalid(`El campo ${field} no es válido.`);
    }
    return trimmed;
  }

  private static optionalText(value: unknown, field: string, maxLength: number): string {
    if (typeof value !== 'string') {
      throw this.invalid(`El campo ${field} no es válido.`);
    }
    const trimmed = value.trim();
    if (trimmed.length > maxLength) {
      throw this.invalid(`El campo ${field} supera la longitud permitida.`);
    }
    return trimmed;
  }

  private static invalid(message: string): HttpError {
    return new HttpError(400, message, 'VALIDATION_ERROR');
  }
}
