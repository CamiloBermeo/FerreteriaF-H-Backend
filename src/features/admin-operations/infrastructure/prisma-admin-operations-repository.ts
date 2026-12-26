import { Prisma, PrismaClient } from '@prisma/client';
import { HttpError } from '../../../shared/errors/http-error.js';
import type { OrderStatus } from '../../orders/domain/order.js';
import type { AdminOperationsRepository } from '../application/admin-operations-repository.js';
import type {
  AdminDashboardDto,
  AdminSettingsDto,
  DashboardRange,
  DashboardSeriesPoint,
} from '../domain/admin-operations.js';

const DEFAULT_SETTINGS: AdminSettingsDto = {
  currency: 'COP',
  lowStockThreshold: 5,
  lowStockAlertsEnabled: true,
  storeName: 'FERRO',
  contactEmail: '',
  deliveryDays: 3,
  notifications: {
    newOrders: true,
    cancelledOrders: true,
    lowStock: true,
  },
  minimumDiscountBadge: 2,
};

export class PrismaAdminOperationsRepository implements AdminOperationsRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async getSettings(): Promise<AdminSettingsDto> {
    const row = await this.prisma.configuracion.findUnique({ where: { clave: 'global' } });
    return row ? this.toSettingsDto(row) : DEFAULT_SETTINGS;
  }

  async saveSettings(input: AdminSettingsDto): Promise<AdminSettingsDto> {
    const row = await this.prisma.configuracion.upsert({
      where: { clave: 'global' },
      create: {
        clave: 'global',
        moneda: 'COP',
        umbralStockBajo: input.lowStockThreshold,
        alertasStockHabilitadas: input.lowStockAlertsEnabled,
        descuentoMinimoInsignia: input.minimumDiscountBadge,
        nombreTienda: input.storeName,
        correoContacto: input.contactEmail || null,
        diasEntrega: input.deliveryDays,
        notificarPedidosNuevos: input.notifications.newOrders,
        notificarPedidosCancelados: input.notifications.cancelledOrders,
        notificarStockBajo: input.notifications.lowStock,
      },
      update: {
        umbralStockBajo: input.lowStockThreshold,
        alertasStockHabilitadas: input.lowStockAlertsEnabled,
        descuentoMinimoInsignia: input.minimumDiscountBadge,
        nombreTienda: input.storeName,
        correoContacto: input.contactEmail || null,
        diasEntrega: input.deliveryDays,
        notificarPedidosNuevos: input.notifications.newOrders,
        notificarPedidosCancelados: input.notifications.cancelledOrders,
        notificarStockBajo: input.notifications.lowStock,
      },
    });
    return this.toSettingsDto(row);
  }

  async getDashboard(range: DashboardRange, now: Date): Promise<AdminDashboardDto> {
    const startDate = this.computeRangeStart(range, now);
    const settings = await this.getSettings();

    const [ordersInRange, activeProductsCount, lowStockRows] = await Promise.all([
      this.prisma.pedido.findMany({
        where: { fechaCreacion: { gte: startDate, lte: now } },
        select: {
          id: true,
          estado: true,
          totalCop: true,
          fechaCreacion: true,
          lineas: {
            select: {
              productoId: true,
              skuProducto: true,
              nombreProducto: true,
              cantidad: true,
              totalLineaCop: true,
            },
          },
        },
        orderBy: { fechaCreacion: 'asc' },
      }),
      this.prisma.producto.count({ where: { activo: true, categoria: { activa: true } } }),
      settings.lowStockAlertsEnabled
        ? this.prisma.producto.findMany({
            where: {
              activo: true,
              categoria: { activa: true },
              stock: { lte: settings.lowStockThreshold },
            },
            select: { id: true, sku: true, nombre: true, stock: true },
            orderBy: [{ stock: 'asc' }, { nombre: 'asc' }],
          })
        : Promise.resolve([]),
    ]);

    const ordersByStatus: Record<OrderStatus, number> = {
      NEW: 0,
      IN_TRANSIT: 0,
      DELIVERED: 0,
      CANCELLED: 0,
    };

    let nonCancelledValue = new Prisma.Decimal(0);
    const buckets = new Map<string, { ordersCount: number; value: Prisma.Decimal }>();
    const topProductTotals = new Map<
      number,
      { sku: string; name: string; unitsSold: number; value: Prisma.Decimal }
    >();

    for (const order of ordersInRange) {
      const status = order.estado as OrderStatus;
      ordersByStatus[status] += 1;
      if (status === 'CANCELLED') continue;

      nonCancelledValue = nonCancelledValue.plus(order.totalCop);
      const label = this.bucketLabel(range, order.fechaCreacion);
      const bucket = buckets.get(label) ?? { ordersCount: 0, value: new Prisma.Decimal(0) };
      bucket.ordersCount += 1;
      bucket.value = bucket.value.plus(order.totalCop);
      buckets.set(label, bucket);

      for (const line of order.lineas) {
        const entry = topProductTotals.get(line.productoId) ?? {
          sku: line.skuProducto,
          name: line.nombreProducto,
          unitsSold: 0,
          value: new Prisma.Decimal(0),
        };
        entry.unitsSold += line.cantidad;
        entry.value = entry.value.plus(line.totalLineaCop);
        topProductTotals.set(line.productoId, entry);
      }
    }

    const series: DashboardSeriesPoint[] = [...buckets.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([label, data]) => ({
        label,
        ordersCount: data.ordersCount,
        orderValueCop: this.safeCop(data.value),
      }));

    const topProducts = [...topProductTotals.entries()]
      .map(([productId, data]) => ({
        productId: String(productId),
        sku: data.sku,
        name: data.name,
        unitsSold: data.unitsSold,
        orderValueCop: this.safeCop(data.value),
      }))
      .sort((a, b) => b.unitsSold - a.unitsSold || b.orderValueCop - a.orderValueCop)
      .slice(0, 10);

    return {
      range,
      currency: 'COP',
      valueMetricLabel: 'Valor de pedidos no cancelados (no representa pagos cobrados)',
      includesPaidSettlement: false,
      ordersByStatus,
      totalOrders: ordersInRange.length,
      activeProductsCount,
      nonCancelledOrdersValueCop: this.safeCop(nonCancelledValue),
      series,
      topProducts,
      lowStockAlerts: lowStockRows.map((product) => ({
        productId: String(product.id),
        sku: product.sku,
        name: product.nombre,
        stock: product.stock,
        threshold: settings.lowStockThreshold,
      })),
      settings: {
        lowStockThreshold: settings.lowStockThreshold,
        lowStockAlertsEnabled: settings.lowStockAlertsEnabled,
        minimumDiscountBadge: settings.minimumDiscountBadge,
      },
    };
  }

  private computeRangeStart(range: DashboardRange, now: Date): Date {
    const start = new Date(now.getTime());
    if (range === '7d') {
      start.setUTCDate(start.getUTCDate() - 7);
    } else if (range === '30d') {
      start.setUTCDate(start.getUTCDate() - 30);
    } else {
      start.setUTCFullYear(start.getUTCFullYear() - 1);
    }
    return start;
  }

  private bucketLabel(range: DashboardRange, date: Date): string {
    const iso = date.toISOString();
    return range === '1y' ? iso.slice(0, 7) : iso.slice(0, 10);
  }

  private safeCop(value: Prisma.Decimal): number {
    const text = value.toString();
    const amount = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(amount) || amount < 0) {
      throw new HttpError(500, 'Un monto persistido no cabe en el contrato COP.', 'UNSAFE_COP_AMOUNT');
    }
    return amount;
  }

  private toSettingsDto(row: {
    umbralStockBajo: number;
    alertasStockHabilitadas: boolean;
    descuentoMinimoInsignia: number;
    nombreTienda: string;
    correoContacto: string | null;
    diasEntrega: number;
    notificarPedidosNuevos: boolean;
    notificarPedidosCancelados: boolean;
    notificarStockBajo: boolean;
  }): AdminSettingsDto {
    return {
      currency: 'COP',
      lowStockThreshold: row.umbralStockBajo,
      lowStockAlertsEnabled: row.alertasStockHabilitadas,
      storeName: row.nombreTienda,
      contactEmail: row.correoContacto ?? '',
      deliveryDays: row.diasEntrega,
      notifications: {
        newOrders: row.notificarPedidosNuevos,
        cancelledOrders: row.notificarPedidosCancelados,
        lowStock: row.notificarStockBajo,
      },
      minimumDiscountBadge: row.descuentoMinimoInsignia,
    };
  }
}
