import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { PrismaOrderRepository } from '../dist/features/orders/infrastructure/prisma-order-repository.js';
import { PrismaAdminOperationsRepository } from '../dist/features/admin-operations/infrastructure/prisma-admin-operations-repository.js';
import { ConsoleLogger } from '../dist/shared/logging/logger.js';

function makeOrderRow(overrides = {}) {
  return {
    id: 11,
    numero: 'FER-20261222-TEST0001',
    clienteId: 10,
    estado: 'NEW',
    subtotalCop: new Prisma.Decimal(100000),
    descuentoCop: new Prisma.Decimal(20000),
    totalCop: new Prisma.Decimal(80000),
    nombreCliente: 'Ana',
    correoCliente: 'ana@example.test',
    telefonoCliente: '3001234567',
    nombreEntrega: 'Ana',
    telefonoEntrega: '3001234567',
    direccionEntrega: 'Calle 1',
    ciudadEntrega: 'Bogotá',
    notasEntrega: null,
    metodoPago: 'CASH_ON_DELIVERY',
    estadoPago: 'NOT_REQUIRED',
    rutaComprobante: null,
    auditoriaPagos: [],
    fechaCreacion: new Date('2026-12-20T12:00:00.000Z'),
    fechaActualizacion: new Date('2026-12-20T12:00:00.000Z'),
    lineas: [
      {
        productoId: 5,
        skuProducto: 'FER-TA-650',
        nombreProducto: 'Taladro',
        cantidad: 1,
        precioReferenciaCop: new Prisma.Decimal(100000),
        precioUnitarioCop: new Prisma.Decimal(80000),
        descuentoLineaCop: new Prisma.Decimal(20000),
        totalLineaCop: new Prisma.Decimal(80000),
      },
    ],
    historial: [
      {
        id: 1,
        estadoAnterior: null,
        estadoNuevo: 'NEW',
        tipoResponsable: 'CLIENTE',
        responsableAdministradorId: null,
        responsableClienteId: 10,
        nota: 'Creado',
        fecha: new Date('2026-12-20T12:00:00.000Z'),
      },
    ],
    ...overrides,
  };
}

test('PrismaOrderRepository crea pedido con aritmética Decimal y rechaza stock insuficiente/producto ausente', async () => {
  let stockUpdateCount = 1;
  let productRow = {
    id: 5,
    sku: 'FER-TA-650',
    nombre: 'Taladro',
    precioLista: new Prisma.Decimal(100000),
    precioOferta: new Prisma.Decimal(80000),
    stock: 2,
  };
  let createdData;
  const tx = {
    cliente: {
      findFirst: async () => ({ id: 10, nombre: 'Ana', correo: 'ana@example.test', telefono: '3001234567' }),
    },
    producto: {
      findFirst: async () => productRow,
      updateMany: async () => ({ count: stockUpdateCount }),
    },
    pedido: {
      create: async ({ data }) => {
        createdData = data;
        return makeOrderRow();
      },
    },
  };
  const prisma = {
    $transaction: async (fn) => fn(tx),
    pedido: {
      findMany: async () => [makeOrderRow()],
      count: async () => 1,
      findUnique: async ({ where }) => (where.id === 11 ? makeOrderRow() : null),
    },
  };
  const repo = new PrismaOrderRepository(prisma);
  const created = await repo.createOrder({
    customerId: '10',
    items: [{ productId: '5', quantity: 1 }],
    delivery: { fullName: 'Ana', phone: '3001234567', address: 'Calle 1', city: 'Bogotá' },
  });
  assert.equal(created.subtotalCop, 100000);
  assert.equal(created.discountCop, 20000);
  assert.equal(created.totalCop, 80000);
  assert.ok(createdData.subtotalCop instanceof Prisma.Decimal);

  // List y findById
  const page = await repo.findOrderPage({ customerId: '10', status: 'NEW' }, 1, 10);
  assert.equal(page.total, 1);
  assert.equal(await repo.findOrderById('999'), null);
  assert.equal(await repo.findOrderById('abc'), null);
  assert.equal((await repo.findOrderById('11'))?.id, '11');

  // Stock insuficiente -> 409
  stockUpdateCount = 0;
  await assert.rejects(
    repo.createOrder({
      customerId: '10',
      items: [{ productId: '5', quantity: 1 }],
      delivery: { fullName: 'Ana', phone: '3001234567', address: 'Calle 1', city: 'Bogotá' },
    }),
    (err) => err.statusCode === 409 && err.code === 'INSUFFICIENT_STOCK',
  );

  // Producto no encontrado -> 404
  productRow = null;
  await assert.rejects(
    repo.createOrder({
      customerId: '10',
      items: [{ productId: '5', quantity: 1 }],
      delivery: { fullName: 'Ana', phone: '3001234567', address: 'Calle 1', city: 'Bogotá' },
    }),
    (err) => err.statusCode === 404 && err.code === 'PRODUCT_NOT_FOUND',
  );
});

test('PrismaOrderRepository transiciona estados, repone al cancelar NEW y rechaza saltos inválidos', async () => {
  let restocked = 0;
  let existingRow = { id: 11, estado: 'NEW', lineas: [{ productoId: 5, cantidad: 2 }] };
  let updateManyCount = 1;
  const tx = {
    pedido: {
      findUnique: async () => existingRow,
      updateMany: async () => ({ count: updateManyCount }),
      findUniqueOrThrow: async () => makeOrderRow({ estado: 'CANCELLED' }),
    },
    producto: {
      update: async ({ data }) => { restocked += data.stock.increment; },
    },
    historialPedido: {
      create: async () => ({}),
    },
  };
  const repo = new PrismaOrderRepository({ $transaction: async (fn) => fn(tx) });

  const cancelled = await repo.transitionStatus({
    orderId: '11',
    nextStatus: 'CANCELLED',
    administratorId: '1',
    note: 'Cliente desistió',
  });
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal(restocked, 2);

  // Transición concurrente -> 409 sin reponer
  updateManyCount = 0;
  await assert.rejects(
    repo.transitionStatus({ orderId: '11', nextStatus: 'CANCELLED', administratorId: '1' }),
    (err) => err.statusCode === 409,
  );
  assert.equal(restocked, 2);

  // Estado terminal -> 409
  existingRow = { id: 11, estado: 'DELIVERED', lineas: [] };
  await assert.rejects(
    repo.transitionStatus({ orderId: '11', nextStatus: 'CANCELLED', administratorId: '1' }),
    (err) => err.statusCode === 409 && err.code === 'INVALID_ORDER_TRANSITION',
  );

  // Pedido inexistente -> 404
  existingRow = null;
  await assert.rejects(
    repo.transitionStatus({ orderId: '11', nextStatus: 'IN_TRANSIT', administratorId: '1' }),
    (err) => err.statusCode === 404 && err.code === 'ORDER_NOT_FOUND',
  );
  await assert.rejects(
    repo.transitionStatus({ orderId: 'invalid', nextStatus: 'IN_TRANSIT', administratorId: '1' }),
    (err) => err.statusCode === 404 && err.code === 'ORDER_NOT_FOUND',
  );
});

test('PrismaAdminOperationsRepository calcula dashboard para 7d/30d/1y y gestiona settings singleton', async () => {
  const settingsRow = {
    umbralStockBajo: 5,
    alertasStockHabilitadas: true,
    descuentoMinimoInsignia: 5,
    nombreTienda: 'FERRO',
    correoContacto: 'hola@ferro.test',
    diasEntrega: 2,
    notificarPedidosNuevos: true,
    notificarPedidosCancelados: true,
    notificarStockBajo: true,
  };
  let currentSettings = null;
  const prisma = {
    configuracion: {
      findUnique: async () => currentSettings,
      upsert: async () => settingsRow,
    },
    pedido: {
      findMany: async () => [
        {
          id: 1,
          estado: 'NEW',
          totalCop: new Prisma.Decimal(80000),
          fechaCreacion: new Date('2026-12-21T10:00:00.000Z'),
          lineas: [{ productoId: 5, skuProducto: 'FER-1', nombreProducto: 'Taladro', cantidad: 2, totalLineaCop: new Prisma.Decimal(80000) }],
        },
        {
          id: 2,
          estado: 'CANCELLED',
          totalCop: new Prisma.Decimal(50000),
          fechaCreacion: new Date('2026-12-21T11:00:00.000Z'),
          lineas: [{ productoId: 5, skuProducto: 'FER-1', nombreProducto: 'Taladro', cantidad: 1, totalLineaCop: new Prisma.Decimal(50000) }],
        },
      ],
    },
    producto: {
      count: async () => 12,
      findMany: async () => [{ id: 5, sku: 'FER-1', nombre: 'Taladro', stock: 3 }],
    },
  };
  const repo = new PrismaAdminOperationsRepository(prisma);
  assert.equal((await repo.getSettings()).storeName, 'FERRO');
  currentSettings = settingsRow;
  assert.equal((await repo.saveSettings({
    currency: 'COP',
    lowStockThreshold: 5,
    lowStockAlertsEnabled: true,
    storeName: 'FERRO',
    contactEmail: 'hola@ferro.test',
    deliveryDays: 2,
    notifications: { newOrders: true, cancelledOrders: true, lowStock: true },
    minimumDiscountBadge: 5,
  })).contactEmail, 'hola@ferro.test');

  const d7 = await repo.getDashboard('7d', new Date('2026-12-22T12:00:00.000Z'));
  assert.equal(d7.nonCancelledOrdersValueCop, 80000);
  assert.equal(d7.ordersByStatus.NEW, 1);
  assert.equal(d7.ordersByStatus.CANCELLED, 1);
  assert.equal(d7.topProducts[0].unitsSold, 2);
  assert.equal(d7.lowStockAlerts.length, 1);
  assert.equal(d7.series[0].label, '2026-12-21');

  const d1y = await repo.getDashboard('1y', new Date('2026-12-22T12:00:00.000Z'));
  assert.equal(d1y.series[0].label, '2026-12');
});

test('ConsoleLogger escribe mensajes estructurados sin fallar', () => {
  const logger = new ConsoleLogger();
  const originalInfo = console.info;
  const originalError = console.error;
  const captured = [];
  console.info = (msg) => captured.push(String(msg));
  console.error = (msg) => captured.push(String(msg));
  try {
    logger.info('inicio');
    logger.error('fallo');
    assert.equal(captured.length, 2);
    assert.match(captured[0], /inicio/);
    assert.match(captured[1], /fallo/);
  } finally {
    console.info = originalInfo;
    console.error = originalError;
  }
});
