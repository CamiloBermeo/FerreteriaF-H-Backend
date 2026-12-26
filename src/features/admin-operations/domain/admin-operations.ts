import type { OrderStatus } from '../../orders/domain/order.js';

export type DashboardRange = '7d' | '30d' | '1y';

export const DASHBOARD_RANGES: readonly DashboardRange[] = ['7d', '30d', '1y'];

export interface AdminProfileDto {
  readonly id: string;
  readonly fullName: string;
  readonly name: string;
  readonly email: string;
  readonly phone: string;
  readonly role: 'ADMINISTRADOR';
  readonly avatarInitials: string;
}

export interface AdminSettingsDto {
  readonly currency: 'COP';
  readonly lowStockThreshold: number;
  readonly lowStockAlertsEnabled: boolean;
  readonly storeName: string;
  readonly contactEmail: string;
  readonly deliveryDays: number;
  readonly notifications: {
    readonly newOrders: boolean;
    readonly cancelledOrders: boolean;
    readonly lowStock: boolean;
  };
  readonly minimumDiscountBadge: number;
}

export interface DashboardSeriesPoint {
  readonly label: string;
  readonly ordersCount: number;
  readonly orderValueCop: number;
}

export interface DashboardTopProduct {
  readonly productId: string;
  readonly sku: string;
  readonly name: string;
  readonly unitsSold: number;
  readonly orderValueCop: number;
}

export interface DashboardLowStockAlert {
  readonly productId: string;
  readonly sku: string;
  readonly name: string;
  readonly stock: number;
  readonly threshold: number;
}

export interface AdminDashboardDto {
  readonly range: DashboardRange;
  readonly currency: 'COP';
  readonly valueMetricLabel: 'Valor de pedidos no cancelados (no representa pagos cobrados)';
  readonly includesPaidSettlement: false;
  readonly ordersByStatus: Readonly<Record<OrderStatus, number>>;
  readonly totalOrders: number;
  readonly activeProductsCount: number;
  readonly nonCancelledOrdersValueCop: number;
  readonly series: readonly DashboardSeriesPoint[];
  readonly topProducts: readonly DashboardTopProduct[];
  readonly lowStockAlerts: readonly DashboardLowStockAlert[];
  readonly settings: {
    readonly lowStockThreshold: number;
    readonly lowStockAlertsEnabled: boolean;
    readonly minimumDiscountBadge: number;
  };
}
