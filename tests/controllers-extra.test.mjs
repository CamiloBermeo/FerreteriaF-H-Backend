import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CustomerProfileController } from '../dist/features/identity/presentation/customer-profile-controller.js';
import { ProductCatalogController } from '../dist/features/product-catalog/presentation/product-catalog-controller.js';
import { IdentityEmailConflictError } from '../dist/features/identity/application/identity-repository.js';
import {
  BootstrapAdministrator, LoginIdentity, LookupSession, RegisterCustomer,
} from '../dist/features/identity/application/authentication-use-cases.js';

const cookies = { ferro_session: 't' };
const cuenta = { id: '1', email: 'a@example.test', name: 'Ana', phone: '300', passwordHash: 'h', active: true, role: 'CLIENTE' };

function perfil({ identidad = { id: '1', email: 'a@example.test', name: 'Ana', role: 'CLIENTE' }, repositorio = {} } = {}) {
  const repo = {
    findCustomerByEmail: async () => null,
    findAdministratorByEmail: async () => null,
    findByIdAndRole: async () => cuenta,
    updateCustomerProfile: async (id, i) => ({ ...cuenta, email: i.email, name: i.name, phone: i.phone }),
    ...repositorio,
  };
  return new CustomerProfileController({ execute: async () => identidad }, repo);
}
const cuerpo = { fullName: ' Ana B ', phone: '301', email: 'NUEVO@example.test' };
const rechaza = (p, status, code) => assert.rejects(p, (e) => e.statusCode === status && (!code || e.code === code));

test('perfil de cliente: GET, rol incorrecto y ruta inexistente', async () => {
  const r = await perfil().handle({ method: 'GET', path: '/api/customer/profile', cookies });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.fullName, 'Ana');
  const sinNombre = await perfil({ identidad: { id: '1', role: 'CLIENTE', name: null } }).handle({ method: 'GET', path: '/api/customer/profile', cookies });
  assert.equal(sinNombre.body.fullName, '');
  await rechaza(perfil({ identidad: { id: '1', role: 'ADMINISTRADOR' } }).handle({ method: 'GET', path: '/api/customer/profile' }), 403);
  await rechaza(perfil().handle({ method: 'GET', path: '/otra', cookies }), 404, 'ROUTE_NOT_FOUND');
});

test('perfil de cliente: PUT actualiza y normaliza', async () => {
  const r = await perfil().handle({ method: 'PUT', path: '/api/customer/profile', cookies, body: cuerpo });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.email, 'nuevo@example.test');
  assert.equal(r.body.name, 'Ana B');
  assert.equal(r.body.fullName, 'Ana B');
  const mismo = await perfil().handle({ method: 'PUT', path: '/api/customer/profile', cookies, body: { name: 'X', phone: '1', email: 'a@example.test' } });
  assert.equal(mismo.statusCode, 200);
});

test('perfil de cliente: PUT valida cuerpo', async () => {
  const put = (body) => perfil().handle({ method: 'PUT', path: '/api/customer/profile', cookies, body });
  await rechaza(put(null), 400);
  await rechaza(put([]), 400);
  await rechaza(put({ ...cuerpo, fullName: 5 }), 400);
  await rechaza(put({ ...cuerpo, fullName: '   ' }), 400);
  await rechaza(put({ ...cuerpo, phone: 'x'.repeat(33) }), 400);
  await rechaza(put({ ...cuerpo, email: 5 }), 400);
  await rechaza(put({ ...cuerpo, email: 'sin-arroba' }), 400);
  await rechaza(put({ ...cuerpo, email: `${'a'.repeat(250)}@e.co` }), 400);
});

test('perfil de cliente: conflictos de correo y cuenta inexistente', async () => {
  const put = (c) => c.handle({ method: 'PUT', path: '/api/customer/profile', cookies, body: cuerpo });
  await rechaza(put(perfil({ repositorio: { findCustomerByEmail: async () => ({ ...cuenta, id: '2' }) } })), 409);
  await rechaza(put(perfil({ repositorio: { findAdministratorByEmail: async () => ({ ...cuenta, role: 'ADMINISTRADOR' }) } })), 409);
  assert.equal((await put(perfil({ repositorio: { findCustomerByEmail: async () => ({ ...cuenta, id: '1' }) } }))).statusCode, 200);
  await rechaza(put(perfil({ repositorio: { updateCustomerProfile: async () => { throw new IdentityEmailConflictError(); } } })), 409);
  await rechaza(put(perfil({ repositorio: { updateCustomerProfile: async () => null } })), 404, 'ACCOUNT_NOT_FOUND');
  await assert.rejects(put(perfil({ repositorio: { updateCustomerProfile: async () => { throw new Error('boom'); } } })), /boom/);
});

function catalogo(sobre = {}) {
  const producto = { id: '5', sku: 'S', name: 'T', categoryId: 'h', categoryDatabaseId: '3', categoryName: 'H', priceCop: 80, originalPriceCop: 100, stock: 3, description: '', images: [], salesCount: 0, featured: false };
  const ajustes = { lowStockThreshold: 5, lowStockAlertsEnabled: true, minimumDiscountBadge: 2 };
  const repo = {
    getCategories: async () => [{ id: '3', name: 'H' }],
    getSettings: async () => ajustes,
    findProducts: async () => [producto],
    findProductPage: async () => ({ items: [producto], total: 1 }),
    createProduct: async () => producto,
    updateProduct: async () => producto,
    findProduct: async () => producto,
    softDeleteProduct: async () => true,
    ...sobre,
  };
  return new ProductCatalogController(new (class { constructor() { } })() && catalogoUso(repo));
}
import { ProductCatalog } from '../dist/features/product-catalog/application/product-catalog.js';
function catalogoUso(repo) { return new ProductCatalog(repo); }

const bodyProducto = { name: 'Taladro', categoryId: 'h', stock: 2, price: 80, originalPrice: 100 };

test('controlador de catálogo: rutas de lectura y escritura', async () => {
  const c = catalogo();
  assert.equal((await c.handle({ method: 'GET', path: '/api/categories' })).body.items.length, 1);
  assert.equal((await c.handle({ method: 'GET', path: '/api/products/featured-offers' })).body.items.length, 1);
  const lista = await c.handle({ method: 'GET', path: '/api/products', query: { page: '2', limit: '5', search: ' taladro ', category: 'h', offersOnly: 'true', lowStockOnly: 'false' } });
  assert.equal(lista.statusCode, 200);
  assert.equal((await c.handle({ method: 'GET', path: '/api/products' })).body.pagination.limit, 20);
  assert.equal((await c.handle({ method: 'POST', path: '/api/products', body: bodyProducto })).statusCode, 201);
  assert.equal((await c.handle({ method: 'PUT', path: '/api/products/5', params: { id: '5' }, body: { ...bodyProducto, expectedStock: 2 } })).statusCode, 200);
  assert.equal((await c.handle({ method: 'DELETE', path: '/api/products/5', params: { id: '5' } })).statusCode, 200);
});

test('controlador de catálogo: validaciones y ruta inexistente', async () => {
  const c = catalogo();
  const get = (query) => c.handle({ method: 'GET', path: '/api/products', query });
  await rechaza(get({ page: '0' }), 400);
  await rechaza(get({ limit: 'abc' }), 400);
  await rechaza(get({ limit: '101' }), 400);
  await rechaza(get({ search: 'x'.repeat(121) }), 400);
  await rechaza(get({ category: 'x'.repeat(101) }), 400);
  await rechaza(get({ offersOnly: 'si' }), 400);
  await rechaza(get({ lowStockOnly: 'si' }), 400);
  await rechaza(c.handle({ method: 'PUT', path: '/x', params: { id: 'abc' }, body: bodyProducto }), 400);
  await rechaza(c.handle({ method: 'DELETE', path: '/x', params: { id: '' } }), 400);
  await rechaza(c.handle({ method: 'POST', path: '/api/products', body: null }), 400);
  for (const expectedStock of [undefined, -1, 1.5, '2']) {
    await rechaza(c.handle({ method: 'PUT', path: '/api/products/5', params: { id: '5' }, body: { ...bodyProducto, expectedStock } }), 400, 'VALIDATION_ERROR');
  }
  await rechaza(c.handle({ method: 'PATCH', path: '/nada' }), 404, 'ROUTE_NOT_FOUND');
  await rechaza(catalogo({ softDeleteProduct: async () => false }).handle({ method: 'DELETE', path: '/x', params: { id: '9' } }), 404, 'PRODUCT_NOT_FOUND');
});

test('casos de uso de autenticación: ramas de error', async () => {
  const hasher = { hash: async (p) => `h-${p}`, verify: async (h, p) => h === 'h' && p === 'ok' };
  const base = {
    findCustomerByEmail: async () => null,
    findAdministratorByEmail: async () => null,
    findByIdAndRole: async () => null,
    createCustomer: async (i) => ({ ...cuenta, email: i.email }),
    createAdministrator: async (i) => ({ ...cuenta, role: 'ADMINISTRADOR', email: i.email }),
  };
  const reg = (r) => new RegisterCustomer({ ...base, ...r }, hasher).execute({ name: 'n', email: 'e@x.co', phone: '1', password: 'p' });
  await rechaza(reg({ findCustomerByEmail: async () => cuenta }), 409);
  await rechaza(reg({ findAdministratorByEmail: async () => cuenta }), 409);
  await rechaza(reg({ createCustomer: async () => { throw new IdentityEmailConflictError(); } }), 409);
  await assert.rejects(reg({ createCustomer: async () => { throw new Error('boom'); } }), /boom/);

  const login = (rol, r) => new LoginIdentity({ ...base, ...r }, hasher, rol).execute('e', 'ok');
  assert.equal((await login('CLIENTE', { findCustomerByEmail: async () => cuenta })).role, 'CLIENTE');
  await rechaza(login('CLIENTE', {}), 401);
  await rechaza(login('CLIENTE', { findCustomerByEmail: async () => ({ ...cuenta, active: false }) }), 401);
  await rechaza(login('CLIENTE', { findCustomerByEmail: async () => ({ ...cuenta, role: 'ADMINISTRADOR' }) }), 401);
  await rechaza(login('ADMINISTRADOR', { findAdministratorByEmail: async () => ({ ...cuenta, passwordHash: 'x', role: 'ADMINISTRADOR' }) }), 401);

  const token = { verify: async (t) => t === 'v' ? { subject: '1', role: 'CLIENTE' } : null };
  const look = (t, r) => new LookupSession({ ...base, ...r }, token).execute(t);
  await rechaza(look(undefined), 401);
  await rechaza(look('malo'), 401);
  await rechaza(look('v'), 401);
  await rechaza(look('v', { findByIdAndRole: async () => ({ ...cuenta, active: false }) }), 401);
  assert.equal((await look('v', { findByIdAndRole: async () => cuenta })).id, '1');

  const boot = (r) => new BootstrapAdministrator({ ...base, ...r }, hasher).execute({ name: 'n', email: 'e@x.co', password: 'p' });
  assert.equal((await boot({})).role, 'ADMINISTRADOR');
  await rechaza(boot({ findAdministratorByEmail: async () => cuenta }), 409);
  await rechaza(boot({ findCustomerByEmail: async () => cuenta }), 409);
});
