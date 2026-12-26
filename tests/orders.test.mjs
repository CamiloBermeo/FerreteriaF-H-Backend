import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApplicationFactory } from '../dist/application/app.js';
import { JwtSessionToken } from '../dist/features/identity/infrastructure/jwt-session-token.js';
import { OrderTransitionPolicy } from '../dist/features/orders/domain/order.js';
import {
  CreateOrder,
  GetOrderDetail,
  OrderInputValidator,
} from '../dist/features/orders/application/order-use-cases.js';
import { HttpError } from '../dist/shared/errors/http-error.js';

const config = {
  environment: 'dev',
  host: '127.0.0.1',
  port: 3000,
  databaseUrl: 'postgresql://test:test@localhost/test',
  jwtSecret: 'orders-test-secret-with-at-least-thirty-two-bytes',
  corsOrigins: ['http://localhost:5173'],
};

const admin = {
  id: '1',
  email: 'admin@example.test',
  name: 'Admin Ferro',
  phone: '3000000001',
  passwordHash: 'not-returned',
  active: true,
  role: 'ADMINISTRADOR',
};

const customerA = {
  id: '10',
  email: 'cliente.a@example.test',
  name: 'Cliente A',
  phone: '3001111111',
  passwordHash: 'not-returned',
  active: true,
  role: 'CLIENTE',
};

const customerB = {
  id: '20',
  email: 'cliente.b@example.test',
  name: 'Cliente B',
  phone: '3002222222',
  passwordHash: 'not-returned',
  active: true,
  role: 'CLIENTE',
};

const baseOrder = {
  id: '99',
  orderNumber: 'FER-20261222-ABCDEF12',
  status: 'NEW',
  currency: 'COP',
  subtotalCop: 189900,
  discountCop: 20000,
  totalCop: 169900,
  customer: {
    id: customerA.id,
    name: customerA.name,
    email: customerA.email,
    phone: customerA.phone,
  },
  delivery: {
    fullName: 'Cliente A',
    phone: '3001111111',
    address: 'Calle 10 # 20-30',
    city: 'Medellín',
    notes: null,
  },
  items: [
    {
      productId: '5',
      sku: 'FER-TA-650',
      name: 'Taladro',
      quantity: 1,
      regularPriceCop: 189900,
      unitPriceCop: 169900,
      discountCop: 20000,
      lineTotalCop: 169900,
    },
  ],
  history: [
    {
      id: '1',
      previousStatus: null,
      status: 'NEW',
      actorType: 'CLIENTE',
      actorId: customerA.id,
      note: 'Pedido creado por el cliente.',
      dateIso: '2026-12-22T12:00:00.000Z',
    },
  ],
  createdAtIso: '2026-12-22T12:00:00.000Z',
  updatedAtIso: '2026-12-22T12:00:00.000Z',
  paymentMethod: 'CASH_ON_DELIVERY',
  paymentStatus: 'NOT_REQUIRED',
  rejectionReason: null,
  hasPaymentProof: false,
  paymentAudit: [],
};

const paymentFields = () => ({
  paymentMethod: 'CASH_ON_DELIVERY',
  idempotencyKey: '3f1c2b9a-8d7e-4c6b-9a5f-0e1d2c3b4a59',
});

function createIdentityRepo() {
  return {
    findAdministratorByEmail: async (e) => (e === admin.email ? admin : null),
    findCustomerByEmail: async (e) =>
      e === customerA.email ? customerA : e === customerB.email ? customerB : null,
    findByIdAndRole: async (id, role) => {
      if (role === 'ADMINISTRADOR' && id === admin.id) return admin;
      if (role === 'CLIENTE' && id === customerA.id) return customerA;
      if (role === 'CLIENTE' && id === customerB.id) return customerB;
      return null;
    },
    createCustomer: async () => customerA,
    createAdministrator: async () => admin,
    updateCustomerProfile: async () => customerA,
    updateAdministratorProfile: async () => admin,
    updateAdministratorPassword: async () => true,
  };
}

function createOrderApp(orderRepo) {
  return ApplicationFactory.create(
    { info() {}, error() {} },
    config,
    undefined,
    undefined,
    {
      identityRepository: createIdentityRepo(),
      productCatalogRepository: {
        getCategories: async () => [],
        getSettings: async () => ({ lowStockThreshold: 5, lowStockAlertsEnabled: true, minimumDiscountBadge: 2 }),
        findProducts: async () => [],
        findProductPage: async () => ({ items: [], total: 0 }),
        createProduct: async () => { throw new Error('unused'); },
        updateProduct: async () => { throw new Error('unused'); },
        findProduct: async () => null,
        softDeleteProduct: async () => false,
      },
      orderRepository: orderRepo,
      adminOperationsRepository: {
        getSettings: async () => { throw new Error('unused'); },
        saveSettings: async () => { throw new Error('unused'); },
        getDashboard: async () => { throw new Error('unused'); },
      },
    },
  );
}

test('política de transiciones solo permite NEW -> IN_TRANSIT|CANCELLED y IN_TRANSIT -> DELIVERED', () => {
  assert.equal(OrderTransitionPolicy.canTransition('NEW', 'IN_TRANSIT'), true);
  assert.equal(OrderTransitionPolicy.canTransition('NEW', 'CANCELLED'), true);
  assert.equal(OrderTransitionPolicy.canTransition('IN_TRANSIT', 'DELIVERED'), true);
  assert.equal(OrderTransitionPolicy.canTransition('NEW', 'DELIVERED'), false);
  assert.equal(OrderTransitionPolicy.canTransition('IN_TRANSIT', 'CANCELLED'), false);
  assert.equal(OrderTransitionPolicy.canTransition('CANCELLED', 'NEW'), false);
  assert.equal(OrderTransitionPolicy.canTransition('DELIVERED', 'CANCELLED'), false);
  assert.equal(OrderTransitionPolicy.shouldRestock('NEW', 'CANCELLED'), true);
  assert.equal(OrderTransitionPolicy.shouldRestock('IN_TRANSIT', 'CANCELLED'), false);
});

test('OrderInputValidator rechaza pedidos vacíos, cantidades inválidas y entrega incompleta', () => {
  const validDelivery = {
    fullName: 'Ana Pérez',
    phone: '3001234567',
    address: 'Cra 1 # 2-3',
    city: 'Bogotá',
  };
  const parsed = OrderInputValidator.parseCreateBody({
    items: [{ productId: '5', quantity: 2, priceCop: 1 }],
    delivery: validDelivery,
    ...paymentFields(),
  });
  assert.equal(parsed.items.length, 1);
  assert.equal('priceCop' in parsed.items[0], false);

  for (const body of [
    null,
    { items: [], delivery: validDelivery },
    { items: [{ productId: '0', quantity: 1 }], delivery: validDelivery },
    { items: [{ productId: '5', quantity: 0 }], delivery: validDelivery },
    { items: [{ productId: '5', quantity: 1.5 }], delivery: validDelivery },
    { items: [{ productId: '5', quantity: 1 }], delivery: { ...validDelivery, address: '   ' } },
  ]) {
    assert.throws(() => OrderInputValidator.parseCreateBody(body), (err) => err.statusCode === 400);
  }
});

test('CreateOrder agrega líneas duplicadas y ordena por productId antes de persistir', async () => {
  let received;
  const useCase = new CreateOrder({
    createOrder: async (cmd) => { received = cmd; return baseOrder; },
    findByIdempotencyKey: async () => null,
    findOrderPage: async () => ({ items: [], total: 0 }),
    findOrderById: async () => null,
    transitionStatus: async () => baseOrder,
  });
  await useCase.execute(customerA, {
    items: [
      { productId: '9', quantity: 2 },
      { productId: '3', quantity: 1 },
      { productId: '9', quantity: 3 },
    ],
    delivery: { fullName: 'Cliente A', phone: '3001111111', address: 'Calle 1', city: 'Cali' },
    ...paymentFields(),
    paymentProof: null,
  });
  assert.deepEqual(received.items, [
    { productId: '3', quantity: 1 },
    { productId: '9', quantity: 5 },
  ]);
});

test('rutas de pedidos protegen rol, privacidad de pedido ajeno y conflictos', async () => {
  let lastFilter;
  const repo = {
    createOrder: async () => baseOrder,
    findByIdempotencyKey: async () => null,
    findOrderPage: async (filter) => {
      lastFilter = filter;
      return { items: [baseOrder], total: 1 };
    },
    findOrderById: async (id) => (id === '99' ? baseOrder : null),
    transitionStatus: async ({ nextStatus }) => {
      if (nextStatus === 'DELIVERED') {
        throw new HttpError(409, 'Transición inválida.', 'INVALID_ORDER_TRANSITION');
      }
      return { ...baseOrder, status: nextStatus };
    },
  };
  const app = createOrderApp(repo);
  const jwt = new JwtSessionToken(config.jwtSecret);
  const cookieA = { ferro_session: await jwt.issue(customerA.id, 'CLIENTE') };
  const cookieB = { ferro_session: await jwt.issue(customerB.id, 'CLIENTE') };
  const cookieAdmin = { ferro_session: await jwt.issue(admin.id, 'ADMINISTRADOR') };

  // Sin sesión -> 401
  assert.equal((await app.handle({ method: 'GET', path: '/api/orders' })).statusCode, 401);

  // Admin no puede crear pedido -> 403
  const adminCreate = await app.handle({
    method: 'POST',
    path: '/api/orders',
    cookies: cookieAdmin,
    body: {
      items: [{ productId: '5', quantity: 1 }],
      delivery: { fullName: 'A', phone: '3001234567', address: 'Dir', city: 'Bogotá' },
    },
  });
  assert.equal(adminCreate.statusCode, 403);

  // Cliente A crea pedido -> 201
  const created = await app.handle({
    method: 'POST',
    path: '/api/orders',
    cookies: cookieA,
    body: {
      items: [{ productId: '5', quantity: 1, priceCop: 1 }],
      delivery: { fullName: 'Cliente A', phone: '3001111111', address: 'Calle 10', city: 'Medellín' },
      ...paymentFields(),
    },
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.body.totalCop, 169900);

  // Listado de cliente filtra por customerId propio
  await app.handle({ method: 'GET', path: '/api/orders', cookies: cookieA });
  assert.equal(lastFilter.customerId, customerA.id);

  // Cliente B consulta pedido de Cliente A -> 404 (no revela existencia)
  const otherCustomerDetail = await app.handle({
    method: 'GET',
    path: '/api/orders/99',
    cookies: cookieB,
  });
  assert.equal(otherCustomerDetail.statusCode, 404);

  // Cliente A sí consulta su pedido
  assert.equal((await app.handle({ method: 'GET', path: '/api/orders/99', cookies: cookieA })).statusCode, 200);

  // Cliente no puede transicionar estado -> 403
  assert.equal((await app.handle({
    method: 'PATCH',
    path: '/api/orders/99/status',
    cookies: cookieA,
    body: { status: 'IN_TRANSIT' },
  })).statusCode, 403);

  // Admin transición inválida -> 409
  assert.equal((await app.handle({
    method: 'PATCH',
    path: '/api/orders/99/status',
    cookies: cookieAdmin,
    body: { status: 'DELIVERED' },
  })).statusCode, 409);

  // Admin transición válida -> 200
  const moved = await app.handle({
    method: 'PATCH',
    path: '/api/orders/99/status',
    cookies: cookieAdmin,
    body: { status: 'IN_TRANSIT', note: 'Despachado' },
  });
  assert.equal(moved.statusCode, 200);
  assert.equal(moved.body.status, 'IN_TRANSIT');
});

test('GetOrderDetail no revela pedido ajeno a cliente', async () => {
  const useCase = new GetOrderDetail({
    createOrder: async () => baseOrder,
    findOrderPage: async () => ({ items: [], total: 0 }),
    findOrderById: async () => baseOrder,
    transitionStatus: async () => baseOrder,
  });
  await assert.rejects(
    useCase.execute(customerB, '99'),
    (error) => error.statusCode === 404 && error.code === 'ORDER_NOT_FOUND',
  );
});
