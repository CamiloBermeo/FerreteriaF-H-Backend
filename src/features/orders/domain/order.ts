export type OrderStatus = 'NEW' | 'IN_TRANSIT' | 'DELIVERED' | 'CANCELLED';

export type OrderActorType = 'ADMINISTRADOR' | 'CLIENTE';

export const ORDER_STATUSES: readonly OrderStatus[] = [
  'NEW',
  'IN_TRANSIT',
  'DELIVERED',
  'CANCELLED',
];

export type PaymentMethod = 'CASH_ON_DELIVERY' | 'BANK_TRANSFER';

export type PaymentStatus = 'NOT_REQUIRED' | 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED';

export const PAYMENT_STATUSES: readonly PaymentStatus[] = [
  'NOT_REQUIRED',
  'PENDING_REVIEW',
  'APPROVED',
  'REJECTED',
];

export type PaymentDecision = 'APPROVE' | 'REJECT';

export interface PaymentAuditDto {
  readonly action: 'APPROVE' | 'REJECT' | 'CANCEL';
  readonly adminName: string | null;
  readonly reason: string | null;
  readonly previousStatus: PaymentStatus;
  readonly newStatus: PaymentStatus;
  readonly createdAt: string;
}

export interface OrderDeliveryInput {
  readonly fullName: string;
  readonly phone: string;
  readonly address: string;
  readonly city: string;
  readonly notes?: string;
}

export interface OrderItemInput {
  readonly productId: string;
  readonly quantity: number;
}

export interface CreateOrderCommand {
  readonly customerId: string;
  readonly items: readonly OrderItemInput[];
  readonly delivery: OrderDeliveryInput;
  readonly paymentMethod: PaymentMethod;
  readonly idempotencyKey: string;
  readonly paymentProofName: string | null;
}

export interface OrderLineDto {
  readonly productId: string;
  readonly sku: string;
  readonly name: string;
  readonly quantity: number;
  readonly regularPriceCop: number;
  readonly unitPriceCop: number;
  readonly discountCop: number;
  readonly lineTotalCop: number;
}

export interface OrderHistoryDto {
  readonly id: string;
  readonly previousStatus: OrderStatus | null;
  readonly status: OrderStatus;
  readonly actorType: OrderActorType;
  readonly actorId: string | null;
  readonly note: string | null;
  readonly dateIso: string;
}

export interface OrderDto {
  readonly id: string;
  readonly orderNumber: string;
  readonly status: OrderStatus;
  readonly currency: 'COP';
  readonly subtotalCop: number;
  readonly discountCop: number;
  readonly totalCop: number;
  readonly customer: {
    readonly id: string;
    readonly name: string;
    readonly email: string;
    readonly phone: string;
  };
  readonly delivery: {
    readonly fullName: string;
    readonly phone: string;
    readonly address: string;
    readonly city: string;
    readonly notes: string | null;
  };
  readonly items: readonly OrderLineDto[];
  readonly history: readonly OrderHistoryDto[];
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
  readonly paymentMethod: PaymentMethod;
  readonly paymentStatus: PaymentStatus;
  readonly rejectionReason: string | null;
  /** Solo se incluyen para administradores. */
  readonly paymentProofUrl?: string | null;
  readonly paymentAudit?: readonly PaymentAuditDto[];
}

/** Pedido completo tal como lo entrega la persistencia, antes de filtrar por rol. */
export type OrderRecord = Omit<OrderDto, 'paymentProofUrl' | 'paymentAudit'> & {
  readonly hasPaymentProof: boolean;
  readonly paymentAudit: readonly PaymentAuditDto[];
};

export class OrderViewMapper {
  static toDto(record: OrderRecord, role: OrderActorType): OrderDto {
    const { hasPaymentProof, paymentAudit, ...order } = record;
    if (role === 'ADMINISTRADOR') {
      return {
        ...order,
        paymentProofUrl: hasPaymentProof ? `/api/orders/${order.id}/payment-proof` : null,
        paymentAudit,
      };
    }
    // El cliente no recibe la identidad de ningún administrador.
    return {
      ...order,
      history: order.history.map((entry) =>
        entry.actorType === 'ADMINISTRADOR' ? { ...entry, actorId: null } : entry,
      ),
    };
  }
}

export interface OrderPageDto {
  readonly items: readonly OrderDto[];
  readonly pagination: {
    readonly page: number;
    readonly limit: number;
    readonly total: number;
    readonly totalPages: number;
  };
}

export class OrderTransitionPolicy {
  private static readonly allowed: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
    NEW: ['IN_TRANSIT', 'CANCELLED'],
    IN_TRANSIT: ['DELIVERED'],
    DELIVERED: [],
    CANCELLED: [],
  };

  static canTransition(current: OrderStatus, next: OrderStatus): boolean {
    return this.allowed[current].includes(next);
  }

  static shouldRestock(current: OrderStatus, next: OrderStatus): boolean {
    return current === 'NEW' && next === 'CANCELLED';
  }
}
