import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApplicationFactory } from '../dist/application/app.js';
import { JwtSessionToken } from '../dist/features/identity/infrastructure/jwt-session-token.js';
import {
  AdminInputValidator,
  ChangeAdminPassword,
} from '../dist/features/admin-operations/application/admin-operations-use-cases.js';

const config = {
  environment: 'dev',
  host: '127.0.0.1',
  port: 3000,
  databaseUrl: 'postgresql://test:test@localhost/test',
  jwtSecret: 'admin-ops-test-secret-with-at-least-thirty-two-bytes',
  corsOrigins: ['http://localhost:5173'],
};

const admin = {
  id: '1',
  email: 'admin@example.test',
  name: 'Ana Admin',
  phone: '3001234567',
  passwordHash: '$argon2id$dummy-hash',
  active: true,
  role: 'ADMINISTRADOR',
};

const customer = {
  id: '10',
  email: 'cliente@example.test',
  name: 'Carlos Cliente',
  phone: '3007654321',
  passwordHash: '$argon2id$dummy-hash',
  active: true,
  role: 'CLIENTE',
};

test('AdminInputValidator valida umbrales, porcentajes y rangos del dashboard', () => {
  assert.equal(AdminInputValidator.parseDashboardRange(undefined), '30d');
  assert.equal(AdminInputValidator.parseDashboardRange('7d'), '7d');
  assert.equal(AdminInputValidator.parseDashboardRange('1y'), '1y');
  assert.throws(
    () => AdminInputValidator.parseDashboardRange('90d'),
    (error) => error.statusCode === 400 && error.message.includes('7d, 30d, 1y'),
  );

  const validSettings = {
    lowStockThreshold: 5,
    lowStockAlertsEnabled: true,
    storeName: 'FERRO',
    contactEmail: 'contacto@ferro.test',
    deliveryDays: 2,
    notifications: { newOrders: true, cancelledOrders: true, lowStock: false },
    minimumDiscountBadge: 10,
  };
  assert.equal(AdminInputValidator.parseSettingsBody(validSettings).currency, 'COP');
  for (const invalid of [
    { ...validSettings, lowStockThreshold: 0 },
    { ...validSettings, minimumDiscountBadge: 101 },
    { ...validSettings, minimumDiscountBadge: -1 },
    { ...validSettings, deliveryDays: -1 },
    { ...validSettings, notifications: {} },
  ]) {
    assert.throws(() => AdminInputValidator.parseSettingsBody(invalid), (err) => err.statusCode === 400);
  }
});

test('rutas administrativas y de perfil cliente protegen roles y omiten hashes', async () => {
  let settingsState = {
    currency: 'COP',
    lowStockThreshold: 5,
    lowStockAlertsEnabled: true,
    storeName: 'FERRO',
    contactEmail: 'hola@ferro.test',
    deliveryDays: 3,
    notifications: { newOrders: true, cancelledOrders: true, lowStock: true },
    minimumDiscountBadge: 2,
  };
  let customerState = { ...customer };
  let adminState = { ...admin };

  const identityRepo = {
    findAdministratorByEmail: async (email) => (email === adminState.email ? adminState : null),
    findCustomerByEmail: async (email) => (email === customerState.email ? customerState : null),
    findByIdAndRole: async (id, role) => {
      if (role === 'ADMINISTRADOR' && id === adminState.id) return adminState;
      if (role === 'CLIENTE' && id === customerState.id) return customerState;
      return null;
    },
    createCustomer: async () => customerState,
    createAdministrator: async () => adminState,
    updateCustomerProfile: async (_id, input) => {
      customerState = { ...customerState, ...input };
      return customerState;
    },
    updateAdministratorProfile: async (_id, input) => {
      adminState = { ...adminState, ...input };
      return adminState;
    },
    updateAdministratorPassword: async () => true,
  };

  const adminOpsRepo = {
    getSettings: async () => settingsState,
    saveSettings: async (input) => {
      settingsState = input;
      return settingsState;
    },
    getDashboard: async (range) => ({
      range,
      currency: 'COP',
      valueMetricLabel: 'Valor de pedidos no cancelados (no representa pagos cobrados)',
      includesPaidSettlement: false,
      ordersByStatus: { NEW: 0, IN_TRANSIT: 0, DELIVERED: 0, CANCELLED: 0 },
      totalOrders: 0,
      activeProductsCount: 12,
      nonCancelledOrdersValueCop: 0,
      series: [],
      topProducts: [],
      lowStockAlerts: [],
      settings: {
        lowStockThreshold: settingsState.lowStockThreshold,
        lowStockAlertsEnabled: settingsState.lowStockAlertsEnabled,
        minimumDiscountBadge: settingsState.minimumDiscountBadge,
      },
    }),
  };

  const app = ApplicationFactory.create(
    { info() {}, error() {} },
    config,
    undefined,
    undefined,
    {
      identityRepository: identityRepo,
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
      orderRepository: {
        createOrder: async () => { throw new Error('unused'); },
        findOrderPage: async () => ({ items: [], total: 0 }),
        findOrderById: async () => null,
        transitionStatus: async () => { throw new Error('unused'); },
      },
      adminOperationsRepository: adminOpsRepo,
    },
  );

  const jwt = new JwtSessionToken(config.jwtSecret);
  const adminCookie = { ferro_session: await jwt.issue(admin.id, 'ADMINISTRADOR') };
  const customerCookie = { ferro_session: await jwt.issue(customer.id, 'CLIENTE') };

  // Cliente no puede acceder a dashboard ni settings
  assert.equal((await app.handle({ method: 'GET', path: '/api/admin/dashboard', cookies: customerCookie })).statusCode, 403);
  assert.equal((await app.handle({ method: 'GET', path: '/api/admin/settings', cookies: customerCookie })).statusCode, 403);

  // Admin consulta y actualiza perfil sin filtrar hash
  const profile = await app.handle({ method: 'GET', path: '/api/admin/profile', cookies: adminCookie });
  assert.equal(profile.statusCode, 200);
  assert.equal(profile.body.avatarInitials, 'AA');
  assert.doesNotMatch(JSON.stringify(profile.body), /passwordHash|argon2id/);

  const updatedProfile = await app.handle({
    method: 'PUT',
    path: '/api/admin/profile',
    cookies: adminCookie,
    body: { fullName: 'Ana Maria', email: 'admin@example.test', phone: '3009999999' },
  });
  assert.equal(updatedProfile.statusCode, 200);
  assert.equal(updatedProfile.body.avatarInitials, 'AM');

  // Admin actualiza settings y consulta dashboard
  const savedSettings = await app.handle({
    method: 'PUT',
    path: '/api/admin/settings',
    cookies: adminCookie,
    body: { ...settingsState, lowStockThreshold: 8, minimumDiscountBadge: 5 },
  });
  assert.equal(savedSettings.statusCode, 200);
  assert.equal(savedSettings.body.lowStockThreshold, 8);

  const dashboard = await app.handle({
    method: 'GET',
    path: '/api/admin/dashboard',
    query: { range: '7d' },
    cookies: adminCookie,
  });
  assert.equal(dashboard.statusCode, 200);
  assert.equal(dashboard.body.includesPaidSettlement, false);
  assert.equal(dashboard.body.nonCancelledOrdersValueCop, 0);
  assert.deepEqual(dashboard.body.series, []);

  // Perfil cliente
  const cProfile = await app.handle({
    method: 'PUT',
    path: '/api/customer/profile',
    cookies: customerCookie,
    body: { fullName: 'Carlos Actualizado', email: 'cliente@example.test', phone: '3112223344' },
  });
  assert.equal(cProfile.statusCode, 200);
  assert.equal(cProfile.body.fullName, 'Carlos Actualizado');
  assert.doesNotMatch(JSON.stringify(cProfile.body), /passwordHash|argon2id/);

  // Admin no puede usar /api/customer/profile
  assert.equal((await app.handle({ method: 'GET', path: '/api/customer/profile', cookies: adminCookie })).statusCode, 403);
});

test('ChangeAdminPassword verifica la contraseña actual antes de guardar nuevo hash', async () => {
  let updatedHash;
  const repo = {
    findByIdAndRole: async () => ({ ...admin, passwordHash: 'old-hash' }),
    updateAdministratorPassword: async (_id, hash) => { updatedHash = hash; return true; },
  };
  const hasher = {
    hash: async (password) => `hashed:${password}`,
    verify: async (hash, password) => hash === 'old-hash' && password === 'actual-correcta',
  };
  const useCase = new ChangeAdminPassword(repo, hasher);
  await assert.rejects(
    useCase.execute(admin, { currentPassword: 'mala', newPassword: 'nueva-password' }),
    (error) => error.statusCode === 401 && error.code === 'INVALID_CURRENT_PASSWORD',
  );
  assert.equal(updatedHash, undefined);
  await useCase.execute(admin, { currentPassword: 'actual-correcta', newPassword: 'nueva-password' });
  assert.equal(updatedHash, 'hashed:nueva-password');
});

test('OpenAPI documenta todas las rutas implementadas en el contrato', async () => {
  const { readFileSync } = await import('node:fs');
  const spec = readFileSync(new URL('../docs/openapi.yaml', import.meta.url), 'utf8');
  for (const pathKey of [
    '/health:',
    '/api/auth/csrf:',
    '/api/auth/session:',
    '/api/auth/login:',
    '/api/auth/customer/register:',
    '/api/auth/customer/login:',
    '/api/auth/refresh:',
    '/api/auth/logout:',
    '/api/orders/{id}/payment-proof:',
    '/api/orders/{id}/payment-decision:',
    '/api/customer/profile:',
    '/api/categories:',
    '/api/products:',
    '/api/products/featured-offers:',
    '/api/products/{id}:',
    '/api/orders:',
    '/api/orders/{id}:',
    '/api/orders/{id}/status:',
    '/api/admin/profile:',
    '/api/admin/profile/password:',
    '/api/admin/settings:',
    '/api/admin/dashboard:',
  ]) {
    assert.ok(spec.includes(pathKey), `Falta la ruta ${pathKey} en docs/openapi.yaml`);
  }
});
