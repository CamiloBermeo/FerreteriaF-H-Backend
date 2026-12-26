import { randomBytes } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { HttpError } from '../../../shared/errors/http-error.js';
import type {
  OrderListFilter,
  OrderRepository,
  PaymentDecisionInput,
  TransitionOrderInput,
} from '../application/order-repository.js';
import {
  OrderTransitionPolicy,
  type CreateOrderCommand,
  type OrderRecord,
  type OrderStatus,
} from '../domain/order.js';

const ORDER_INCLUDE = {
  lineas: { orderBy: { id: 'asc' as const } },
  historial: { orderBy: [{ fecha: 'asc' as const }, { id: 'asc' as const }] },
  auditoriaPagos: {
    orderBy: [{ fecha: 'asc' as const }, { id: 'asc' as const }],
    include: { responsableAdministrador: { select: { nombre: true } } },
  },
};

type OrderWithRelations = Prisma.PedidoGetPayload<{ include: typeof ORDER_INCLUDE }>;

export class PrismaOrderRepository implements OrderRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async createOrder(command: CreateOrderCommand): Promise<OrderRecord> {
    const customerId = this.numericId(command.customerId);
    if (!customerId) {
      throw new HttpError(401, 'La sesión no es válida.', 'UNAUTHENTICATED');
    }

    const order = await this.prisma.$transaction(async (tx) => {
      const customer = await tx.cliente.findFirst({
        where: { id: customerId, activo: true },
        select: { id: true, nombre: true, correo: true, telefono: true },
      });
      if (!customer) {
        throw new HttpError(401, 'La sesión no es válida.', 'UNAUTHENTICATED');
      }

      let subtotal = new Prisma.Decimal(0);
      let discount = new Prisma.Decimal(0);
      let total = new Prisma.Decimal(0);
      const lines: Prisma.LineaPedidoCreateWithoutPedidoInput[] = [];

      // Procesar en orden ascendente de ID para evitar bloqueos cruzados en concurrencia.
      for (const item of command.items) {
        const productId = this.numericId(item.productId);
        if (!productId) {
          throw new HttpError(400, 'El identificador del producto no es válido.', 'VALIDATION_ERROR');
        }
        const product = await tx.producto.findFirst({
          where: { id: productId, activo: true, categoria: { activa: true } },
          select: {
            id: true,
            sku: true,
            nombre: true,
            precioLista: true,
            precioOferta: true,
            stock: true,
          },
        });
        if (!product) {
          throw new HttpError(404, 'Uno de los productos no está disponible.', 'PRODUCT_NOT_FOUND');
        }

        const decremented = await tx.producto.updateMany({
          where: { id: product.id, activo: true, stock: { gte: item.quantity } },
          data: { stock: { decrement: item.quantity } },
        });
        if (decremented.count !== 1) {
          throw new HttpError(
            409,
            `Stock insuficiente para ${product.nombre}.`,
            'INSUFFICIENT_STOCK',
          );
        }

        const hasValidOffer =
          product.precioOferta !== null &&
          product.precioOferta.gt(0) &&
          product.precioOferta.lt(product.precioLista);
        const unitPrice = hasValidOffer && product.precioOferta
          ? product.precioOferta
          : product.precioLista;
        const quantityDecimal = new Prisma.Decimal(item.quantity);
        const regularLineTotal = product.precioLista.mul(quantityDecimal);
        const lineTotal = unitPrice.mul(quantityDecimal);
        const lineDiscount = regularLineTotal.minus(lineTotal);

        subtotal = subtotal.plus(regularLineTotal);
        discount = discount.plus(lineDiscount);
        total = total.plus(lineTotal);

        lines.push({
          producto: { connect: { id: product.id } },
          nombreProducto: product.nombre,
          skuProducto: product.sku,
          cantidad: item.quantity,
          precioReferenciaCop: product.precioLista,
          precioUnitarioCop: unitPrice,
          descuentoLineaCop: lineDiscount,
          totalLineaCop: lineTotal,
        });
      }

      const orderNumber = this.generateOrderNumber();
      return tx.pedido.create({
        data: {
          numero: orderNumber,
          cliente: { connect: { id: customer.id } },
          estado: 'NEW',
          subtotalCop: subtotal,
          descuentoCop: discount,
          totalCop: total,
          nombreCliente: customer.nombre,
          correoCliente: customer.correo,
          telefonoCliente: customer.telefono,
          nombreEntrega: command.delivery.fullName,
          telefonoEntrega: command.delivery.phone,
          direccionEntrega: command.delivery.address,
          ciudadEntrega: command.delivery.city,
          notasEntrega: command.delivery.notes ?? null,
          metodoPago: command.paymentMethod,
          estadoPago: command.paymentMethod === 'BANK_TRANSFER' ? 'PENDING_REVIEW' : 'NOT_REQUIRED',
          rutaComprobante: command.paymentProofName,
          claveIdempotencia: command.idempotencyKey,
          lineas: { create: lines },
          historial: {
            create: {
              estadoAnterior: null,
              estadoNuevo: 'NEW',
              tipoResponsable: 'CLIENTE',
              responsableCliente: { connect: { id: customer.id } },
              nota: 'Pedido creado por el cliente.',
            },
          },
        },
        include: ORDER_INCLUDE,
      });
    });

    return this.toDto(order);
  }

  async findOrderPage(
    filter: OrderListFilter,
    page: number,
    limit: number,
  ): Promise<{ readonly items: readonly OrderRecord[]; readonly total: number }> {
    const where: Prisma.PedidoWhereInput = {
      ...(filter.status ? { estado: filter.status } : {}),
      ...(filter.paymentStatus ? { estadoPago: filter.paymentStatus } : {}),
      ...(filter.customerId ? { clienteId: this.numericId(filter.customerId) } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.pedido.findMany({
        where,
        include: ORDER_INCLUDE,
        orderBy: [{ fechaCreacion: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.pedido.count({ where }),
    ]);
    return {
      items: rows.map((row) => this.toDto(row)),
      total,
    };
  }

  async findByIdempotencyKey(
    customerId: string,
    idempotencyKey: string,
  ): Promise<{ readonly order: OrderRecord; readonly paymentProofName: string | null } | null> {
    const numericCustomerId = this.numericId(customerId);
    if (!numericCustomerId) return null;
    const row = await this.prisma.pedido.findUnique({
      where: {
        clienteId_claveIdempotencia: {
          clienteId: numericCustomerId,
          claveIdempotencia: idempotencyKey,
        },
      },
      include: ORDER_INCLUDE,
    });
    return row ? { order: this.toDto(row), paymentProofName: row.rutaComprobante } : null;
  }

  async findPaymentProofName(id: string): Promise<string | null> {
    const numericId = this.numericId(id);
    if (!numericId) return null;
    const row = await this.prisma.pedido.findUnique({
      where: { id: numericId },
      select: { rutaComprobante: true },
    });
    return row?.rutaComprobante ?? null;
  }

  async decidePayment(input: PaymentDecisionInput): Promise<OrderRecord> {
    const orderId = this.numericId(input.orderId);
    const adminId = this.numericId(input.administratorId);
    if (!orderId) throw new HttpError(404, 'El pedido no existe.', 'ORDER_NOT_FOUND');
    if (!adminId) throw new HttpError(401, 'La sesión no es válida.', 'UNAUTHENTICATED');
    const rejected = input.decision === 'REJECT';
    const nextStatus = rejected ? 'REJECTED' : 'APPROVED';

    const updated = await this.prisma.$transaction(async (tx) => {
      // La condición sobre PENDING_REVIEW hace que solo una decisión se aplique.
      const changed = await tx.pedido.updateMany({
        where: { id: orderId, estado: 'NEW', estadoPago: 'PENDING_REVIEW' },
        data: { estadoPago: nextStatus, ...(rejected ? { estado: 'CANCELLED' as const } : {}) },
      });
      if (changed.count !== 1) {
        const exists = await tx.pedido.findUnique({ where: { id: orderId }, select: { id: true } });
        if (!exists) throw new HttpError(404, 'El pedido no existe.', 'ORDER_NOT_FOUND');
        throw new HttpError(409, 'El pago no está pendiente de revisión.', 'PAYMENT_NOT_PENDING');
      }

      if (rejected) {
        const lines = await tx.lineaPedido.findMany({
          where: { pedidoId: orderId },
          select: { productoId: true, cantidad: true },
        });
        await this.restock(tx, lines);
        await tx.historialPedido.create({
          data: {
            pedidoId: orderId,
            estadoAnterior: 'NEW',
            estadoNuevo: 'CANCELLED',
            tipoResponsable: 'ADMINISTRADOR',
            responsableAdministradorId: adminId,
            nota: input.reason,
          },
        });
      }

      await tx.auditoriaPago.create({
        data: {
          pedidoId: orderId,
          accion: input.decision,
          tipoResponsable: 'ADMINISTRADOR',
          responsableAdministradorId: adminId,
          motivo: input.reason,
          estadoPagoAnterior: 'PENDING_REVIEW',
          estadoPagoNuevo: nextStatus,
        },
      });

      return tx.pedido.findUniqueOrThrow({ where: { id: orderId }, include: ORDER_INCLUDE });
    });

    return this.toDto(updated);
  }

  async findOrderById(id: string): Promise<OrderRecord | null> {
    const numericId = this.numericId(id);
    if (!numericId) return null;
    const row = await this.prisma.pedido.findUnique({
      where: { id: numericId },
      include: ORDER_INCLUDE,
    });
    return row ? this.toDto(row) : null;
  }

  async transitionStatus(input: TransitionOrderInput): Promise<OrderRecord> {
    const numericOrderId = this.numericId(input.orderId);
    const numericAdminId = this.numericId(input.administratorId);
    if (!numericOrderId) {
      throw new HttpError(404, 'El pedido no existe.', 'ORDER_NOT_FOUND');
    }
    if (!numericAdminId) {
      throw new HttpError(401, 'La sesión no es válida.', 'UNAUTHENTICATED');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.pedido.findUnique({
        where: { id: numericOrderId },
        include: { lineas: { select: { productoId: true, cantidad: true } } },
      });
      if (!existing) {
        throw new HttpError(404, 'El pedido no existe.', 'ORDER_NOT_FOUND');
      }

      const currentStatus = existing.estado as OrderStatus;
      if (!OrderTransitionPolicy.canTransition(currentStatus, input.nextStatus)) {
        throw new HttpError(
          409,
          `No es posible cambiar un pedido de ${currentStatus} a ${input.nextStatus}.`,
          'INVALID_ORDER_TRANSITION',
        );
      }

      const paymentStatus = existing.estadoPago;
      if (
        input.nextStatus === 'IN_TRANSIT' &&
        (paymentStatus === 'PENDING_REVIEW' || paymentStatus === 'REJECTED')
      ) {
        throw new HttpError(
          409,
          'No se puede despachar un pedido sin el pago aprobado.',
          'PAYMENT_NOT_APPROVED',
        );
      }
      // Cancelar con pago pendiente lo cierra como rechazado para que salga de la cola.
      const closesPayment = input.nextStatus === 'CANCELLED' && paymentStatus === 'PENDING_REVIEW';

      const changed = await tx.pedido.updateMany({
        where: { id: numericOrderId, estado: currentStatus, estadoPago: paymentStatus },
        data: {
          estado: input.nextStatus,
          ...(closesPayment ? { estadoPago: 'REJECTED' as const } : {}),
        },
      });
      if (changed.count !== 1) {
        throw new HttpError(
          409,
          'El estado del pedido cambió antes de completar la operación.',
          'INVALID_ORDER_TRANSITION',
        );
      }

      if (OrderTransitionPolicy.shouldRestock(currentStatus, input.nextStatus)) {
        await this.restock(tx, existing.lineas);
      }

      if (closesPayment) {
        await tx.auditoriaPago.create({
          data: {
            pedidoId: numericOrderId,
            accion: 'CANCEL',
            tipoResponsable: 'ADMINISTRADOR',
            responsableAdministradorId: numericAdminId,
            motivo: input.note ?? null,
            estadoPagoAnterior: 'PENDING_REVIEW',
            estadoPagoNuevo: 'REJECTED',
          },
        });
      }

      await tx.historialPedido.create({
        data: {
          pedidoId: numericOrderId,
          estadoAnterior: currentStatus,
          estadoNuevo: input.nextStatus,
          tipoResponsable: 'ADMINISTRADOR',
          responsableAdministradorId: numericAdminId,
          nota: input.note ?? null,
        },
      });

      return tx.pedido.findUniqueOrThrow({
        where: { id: numericOrderId },
        include: ORDER_INCLUDE,
      });
    });

    return this.toDto(updated);
  }

  private async restock(
    tx: Prisma.TransactionClient,
    lines: readonly { readonly productoId: number; readonly cantidad: number }[],
  ): Promise<void> {
    // Mismo orden ascendente que al reservar, para evitar bloqueos cruzados.
    for (const line of [...lines].sort((a, b) => a.productoId - b.productoId)) {
      await tx.producto.update({
        where: { id: line.productoId },
        data: { stock: { increment: line.cantidad } },
      });
    }
  }

  private generateOrderNumber(): string {
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const day = String(now.getUTCDate()).padStart(2, '0');
    const suffix = randomBytes(4).toString('hex').toUpperCase();
    return `FER-${year}${month}${day}-${suffix}`;
  }

  private numericId(id: string): number {
    if (!/^[1-9]\d*$/.test(id)) return 0;
    const value = Number(id);
    return Number.isSafeInteger(value) ? value : 0;
  }

  private safeCop(value: Prisma.Decimal): number {
    const text = value.toString();
    const amount = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(amount) || amount < 0) {
      throw new HttpError(500, 'Un monto persistido no cabe en el contrato COP.', 'UNSAFE_COP_AMOUNT');
    }
    return amount;
  }

  private toDto(row: OrderWithRelations): OrderRecord {
    return {
      id: String(row.id),
      orderNumber: row.numero,
      status: row.estado as OrderStatus,
      currency: 'COP',
      subtotalCop: this.safeCop(row.subtotalCop),
      discountCop: this.safeCop(row.descuentoCop),
      totalCop: this.safeCop(row.totalCop),
      customer: {
        id: String(row.clienteId),
        name: row.nombreCliente,
        email: row.correoCliente,
        phone: row.telefonoCliente,
      },
      delivery: {
        fullName: row.nombreEntrega,
        phone: row.telefonoEntrega,
        address: row.direccionEntrega,
        city: row.ciudadEntrega,
        notes: row.notasEntrega,
      },
      items: row.lineas.map((line) => ({
        productId: String(line.productoId),
        sku: line.skuProducto,
        name: line.nombreProducto,
        quantity: line.cantidad,
        regularPriceCop: this.safeCop(line.precioReferenciaCop),
        unitPriceCop: this.safeCop(line.precioUnitarioCop),
        discountCop: this.safeCop(line.descuentoLineaCop),
        lineTotalCop: this.safeCop(line.totalLineaCop),
      })),
      history: row.historial.map((entry) => ({
        id: String(entry.id),
        previousStatus: (entry.estadoAnterior as OrderStatus | null) ?? null,
        status: entry.estadoNuevo as OrderStatus,
        actorType: entry.tipoResponsable,
        actorId:
          entry.tipoResponsable === 'ADMINISTRADOR'
            ? entry.responsableAdministradorId !== null
              ? String(entry.responsableAdministradorId)
              : null
            : entry.responsableClienteId !== null
              ? String(entry.responsableClienteId)
              : null,
        note: entry.nota,
        dateIso: entry.fecha.toISOString(),
      })),
      createdAtIso: row.fechaCreacion.toISOString(),
      updatedAtIso: row.fechaActualizacion.toISOString(),
      paymentMethod: row.metodoPago,
      paymentStatus: row.estadoPago,
      hasPaymentProof: Boolean(row.rutaComprobante),
      rejectionReason: row.auditoriaPagos.find((entry) => entry.accion === 'REJECT')?.motivo ?? null,
      paymentAudit: row.auditoriaPagos.map((entry) => ({
        action: entry.accion,
        adminName: entry.responsableAdministrador?.nombre ?? null,
        reason: entry.motivo,
        previousStatus: entry.estadoPagoAnterior,
        newStatus: entry.estadoPagoNuevo,
        createdAt: entry.fecha.toISOString(),
      })),
    };
  }
}
