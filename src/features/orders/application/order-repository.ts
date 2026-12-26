import type {
  CreateOrderCommand,
  OrderRecord,
  OrderStatus,
  PaymentDecision,
  PaymentStatus,
} from '../domain/order.js';

export interface OrderListFilter {
  readonly customerId?: string;
  readonly status?: OrderStatus;
  readonly paymentStatus?: PaymentStatus;
}

export interface TransitionOrderInput {
  readonly orderId: string;
  readonly nextStatus: OrderStatus;
  readonly administratorId: string;
  readonly note?: string;
}

export interface PaymentDecisionInput {
  readonly orderId: string;
  readonly decision: PaymentDecision;
  readonly reason: string | null;
  readonly administratorId: string;
}

export interface OrderRepository {
  createOrder(command: CreateOrderCommand): Promise<OrderRecord>;
  findByIdempotencyKey(
    customerId: string,
    idempotencyKey: string,
  ): Promise<{ readonly order: OrderRecord; readonly paymentProofName: string | null } | null>;
  findOrderPage(
    filter: OrderListFilter,
    page: number,
    limit: number,
  ): Promise<{ readonly items: readonly OrderRecord[]; readonly total: number }>;
  findOrderById(id: string): Promise<OrderRecord | null>;
  findPaymentProofName(id: string): Promise<string | null>;
  decidePayment(input: PaymentDecisionInput): Promise<OrderRecord>;
  transitionStatus(input: TransitionOrderInput): Promise<OrderRecord>;
}
