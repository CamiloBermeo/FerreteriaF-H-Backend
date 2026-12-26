import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RefreshSessions } from '../dist/features/identity/application/refresh-sessions.js';
import { PrismaRefreshSessionRepository } from '../dist/features/identity/infrastructure/prisma-refresh-session-repository.js';
import { AuthController } from '../dist/features/identity/presentation/auth-controller.js';
import { CustomerProfileController } from '../dist/features/identity/presentation/customer-profile-controller.js';
import {
  CreateOrder,
  DecidePayment,
  GetPaymentProof,
  OrderInputValidator,
} from '../dist/features/orders/application/order-use-cases.js';
import { OrderViewMapper } from '../dist/features/orders/domain/order.js';
import { PaymentProofParser } from '../dist/features/orders/domain/payment-proof.js';
import { FilePaymentProofStorage } from '../dist/features/orders/infrastructure/file-payment-proof-storage.js';
import { ProductCatalog } from '../dist/features/product-catalog/application/product-catalog.js';
import { PrismaProductCatalogRepository } from '../dist/features/product-catalog/infrastructure/prisma-product-catalog-repository.js';
import { ProductCatalogController } from '../dist/features/product-catalog/presentation/product-catalog-controller.js';
import { HttpRouterImpl } from '../dist/shared/http/http-router.js';
import { NodeHttpAdapter } from '../dist/shared/http/node-http-adapter.js';
import { HttpError } from '../dist/shared/errors/http-error.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const proofBody = (bytes, mimeType = 'image/png') => ({ mimeType, dataBase64: bytes.toString('base64') });
const customer = { id: '10', email: 'c@example.test', name: 'C', phone: '1', role: 'CLIENTE' };
const admin = { id: '1', email: 'a@example.test', name: 'A', phone: null, role: 'ADMINISTRADOR' };
const record = {
  id: '7',
  history: [{ actorType: 'ADMINISTRADOR', actorId: '1' }],
  paymentAudit: [{ action: 'APPROVE', adminName: 'A' }],
  hasPaymentProof: true,
};

test('el comprobante se valida por tipo, firma binaria y tamaño', () => {
  assert.equal(PaymentProofParser.parse(proofBody(PNG)).extension, 'png');
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  assert.equal(PaymentProofParser.parse(proofBody(jpg, 'image/jpeg')).extension, 'jpg');
  const webp = Buffer.from('RIFF0000WEBPVP8 ', 'latin1');
  assert.equal(PaymentProofParser.parse(proofBody(webp, 'image/webp')).extension, 'webp');
  for (const invalid of [
    undefined,
    proofBody(PNG, 'image/gif'),
    proofBody(PNG, 'image/jpeg'),
    proofBody(Buffer.from('<script>alert(1)</script>')),
    { mimeType: 'image/png', dataBase64: `data:image/png;base64,${PNG.toString('base64')}` },
    { mimeType: 'image/png', dataBase64: '' },
  ]) {
    assert.throws(() => PaymentProofParser.parse(invalid), (e) => e.code === 'INVALID_PAYMENT_PROOF');
  }
  const big = Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024)]);
  assert.throws(() => PaymentProofParser.parse(proofBody(big)), (e) => e.statusCode === 413);
  const exact = Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024 - PNG.length)]);
  assert.equal(PaymentProofParser.parse(proofBody(exact)).bytes.length, 3 * 1024 * 1024);
});

test('el pedido exige método de pago, UUID y comprobante solo en transferencia', () => {
  const base = {
    items: [{ productId: '1', quantity: 1 }],
    delivery: { fullName: 'A', phone: '1', address: 'B', city: 'C' },
    paymentMethod: 'BANK_TRANSFER',
    idempotencyKey: '3F1C2B9A-8D7E-4C6B-9A5F-0E1D2C3B4A59',
    paymentProof: proofBody(PNG),
  };
  assert.equal(OrderInputValidator.parseCreateBody(base).idempotencyKey, base.idempotencyKey.toLowerCase());
  for (const change of [
    { paymentMethod: 'CARD' },
    { idempotencyKey: 'abc' },
    { idempotencyKey: undefined },
    { paymentProof: undefined },
    { paymentMethod: 'CASH_ON_DELIVERY' },
  ]) {
    assert.throws(() => OrderInputValidator.parseCreateBody({ ...base, ...change }), (e) => e.statusCode === 400);
  }
  assert.throws(() => OrderInputValidator.parseDecisionBody({ decision: 'REJECT', reason: '  ' }), (e) => e.statusCode === 400);
  assert.throws(() => OrderInputValidator.parseDecisionBody({ decision: 'X' }), (e) => e.statusCode === 400);
  assert.deepEqual(OrderInputValidator.parseDecisionBody({ decision: 'APPROVE' }), { decision: 'APPROVE', reason: null });
});

test('el comprobante se borra si la transacción falla y el reintento devuelve el pedido', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'ferro-comprobantes-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const storage = new FilePaymentProofStorage(directory);
  const input = {
    items: [{ productId: '1', quantity: 1 }],
    delivery: {},
    paymentMethod: 'BANK_TRANSFER',
    idempotencyKey: 'k',
    paymentProof: { bytes: PNG, extension: 'png' },
  };
  const failing = new CreateOrder({
    findByIdempotencyKey: async () => null,
    createOrder: async () => { throw new HttpError(409, 'Stock insuficiente.', 'INSUFFICIENT_STOCK'); },
  }, storage);
  await assert.rejects(failing.execute(customer, input), (e) => e.code === 'INSUFFICIENT_STOCK');
  assert.equal(readdirSync(directory).length, 0);

  // Otra solicitud con la misma clave ganó la carrera.
  let lookups = 0;
  const raced = new CreateOrder({
    findByIdempotencyKey: async () => (lookups++ ? { order: record, paymentProofName: 'otro' } : null),
    createOrder: async () => { throw new Error('clave duplicada'); },
  }, storage);
  assert.equal((await raced.execute(customer, input)).id, '7');
  assert.equal(readdirSync(directory).length, 0);

  const replay = new CreateOrder({
    findByIdempotencyKey: async () => ({ order: record, paymentProofName: null }),
    createOrder: async () => assert.fail('no debe crear otro pedido'),
  }, storage);
  assert.equal((await replay.execute(customer, input)).id, '7');
  assert.equal(readdirSync(directory).length, 0);

  await assert.rejects(storage.read('../secreto.png'), /inválido/);
  assert.equal(await storage.read('00000000-0000-4000-8000-000000000000.png'), null);
});

test('cliente no ve comprobante, auditoría ni administrador; decisión y archivo son solo admin', async () => {
  const forCustomer = OrderViewMapper.toDto(record, 'CLIENTE');
  assert.equal('paymentProofUrl' in forCustomer || 'paymentAudit' in forCustomer, false);
  assert.equal(forCustomer.history[0].actorId, null);
  const forAdmin = OrderViewMapper.toDto(record, 'ADMINISTRADOR');
  assert.equal(forAdmin.paymentProofUrl, '/api/orders/7/payment-proof');
  assert.equal(forAdmin.history[0].actorId, '1');

  const repo = { findPaymentProofName: async () => 'x.png', decidePayment: async () => record };
  const getProof = new GetPaymentProof(repo, { read: async () => PNG });
  await assert.rejects(getProof.execute(customer, '7'), (e) => e.statusCode === 403);
  assert.equal((await getProof.execute(admin, '7')).extension, 'png');
  await assert.rejects(
    new GetPaymentProof({ findPaymentProofName: async () => null }, {}).execute(admin, '7'),
    (e) => e.statusCode === 404,
  );
  const decide = new DecidePayment(repo);
  await assert.rejects(decide.execute(customer, { orderId: '7', decision: 'APPROVE', reason: null }), (e) => e.statusCode === 403);
  assert.equal((await decide.execute(admin, { orderId: '7', decision: 'APPROVE', reason: null })).id, '7');
});

function memorySessions() {
  const rows = [];
  return {
    rows,
    create: async (input) => { rows.push({ id: String(rows.length + 1), replacedAt: null, revokedAt: null, ...input }); },
    findByHash: async (hash) => { const row = rows.find((r) => r.tokenHash === hash); return row ? { ...row } : null; },
    rotate: async (current, next, now) => {
      const row = rows.find((r) => r.id === current.id);
      if (row.replacedAt || row.revokedAt) return false;
      row.replacedAt = now;
      rows.push({ ...row, id: String(rows.length + 1), replacedAt: null, ...next });
      return true;
    },
    revokeFamily: async (family, now) => { rows.filter((r) => r.family === family).forEach((r) => { r.revokedAt ??= now; }); },
    revokeAccount: async (id, role, now) => { rows.filter((r) => r.accountId === id && r.role === role).forEach((r) => { r.revokedAt ??= now; }); },
  };
}

const identities = { findByIdAndRole: async () => ({ ...customer, active: true, passwordHash: 'h' }) };

test('refresco: guarda hash, rota, tolera pestañas simultáneas y revoca la familia al reutilizar', async () => {
  const repository = memorySessions();
  let now = new Date('2026-12-26T12:00:00Z');
  const sessions = new RefreshSessions(repository, identities, () => now);
  const first = await sessions.issue('10', 'CLIENTE');
  assert.notEqual(repository.rows[0].tokenHash, first);
  assert.match(repository.rows[0].tokenHash, /^[0-9a-f]{64}$/);

  const [a, b] = await Promise.all([sessions.rotate(first), sessions.rotate(first)]);
  const second = a.refreshToken ?? b.refreshToken;
  assert.equal([a.refreshToken, b.refreshToken].filter(Boolean).length, 1);
  assert.equal(repository.rows.length, 2);
  assert.equal(await sessions.canRefresh(second), true);

  now = new Date(now.getTime() + 11_000);
  await assert.rejects(sessions.rotate(first), (e) => e.code === 'SESSION_EXPIRED');
  await assert.rejects(sessions.rotate(second), (e) => e.code === 'SESSION_EXPIRED');
  assert.equal(await sessions.canRefresh(second), false);

  const expiring = await sessions.issue('10', 'CLIENTE');
  now = new Date(now.getTime() + 31 * 24 * 60 * 60 * 1000);
  await assert.rejects(sessions.rotate(expiring), (e) => e.code === 'SESSION_EXPIRED');
  await assert.rejects(sessions.rotate('basura'), (e) => e.code === 'SESSION_EXPIRED');

  const inactive = new RefreshSessions(repository, { findByIdAndRole: async () => null }, () => now);
  const token = await inactive.issue('10', 'CLIENTE');
  await assert.rejects(inactive.rotate(token), (e) => e.code === 'SESSION_EXPIRED');
  await sessions.revokeAccount('10', 'CLIENTE');
  assert.ok(repository.rows.every((row) => row.revokedAt));
});

test('sesión, renovación y logout: visitante sin 401 y tokens solo en cookies HttpOnly', async () => {
  const sessions = new RefreshSessions(memorySessions(), identities);
  const lookup = {
    execute: async (token) => {
      if (token !== 'ok') throw new HttpError(401, 'La sesión no es válida.', 'UNAUTHENTICATED');
      return customer;
    },
  };
  const controller = new AuthController({}, {}, {}, lookup, { issue: async () => 'jwt-acceso' }, { secure: true }, sessions);
  const session = (cookies) => controller.handle({ method: 'GET', path: '/api/auth/session', cookies });
  assert.deepEqual((await session({})).body, { authenticated: false, user: null });
  assert.equal((await session({ ferro_session: 'ok' })).body.authenticated, true);

  const refresh = await sessions.issue('10', 'CLIENTE');
  await assert.rejects(session({ ferro_refresh: refresh }), (e) => e.code === 'ACCESS_TOKEN_EXPIRED');
  const renewed = await controller.handle({ method: 'POST', path: '/api/auth/refresh', cookies: { ferro_refresh: refresh } });
  const [access, next] = renewed.headers['set-cookie'];
  assert.match(access, /^ferro_session=.*Path=\/;.*Secure; HttpOnly; Max-Age=900$/);
  assert.match(next, /^ferro_refresh=.*Path=\/api\/auth;.*HttpOnly; Max-Age=2592000$/);
  assert.doesNotMatch(JSON.stringify(renewed.body), /jwt-acceso|ferro_/);

  const token = next.slice('ferro_refresh='.length, next.indexOf(';'));
  await controller.handle({ method: 'POST', path: '/api/auth/logout', cookies: { ferro_refresh: token } });
  assert.deepEqual((await session({ ferro_refresh: token })).body, { authenticated: false, user: null });
});

test('repositorio Prisma de refresco asigna un único dueño y revoca en dos pasadas', async () => {
  const calls = [];
  let count = 1;
  const delegate = {
    create: async (a) => calls.push(['create', a.data]),
    updateMany: async (a) => { calls.push(['updateMany', a]); return { count }; },
    findUnique: async ({ where }) => where.hashToken === 'h'
      ? { id: 1, rol: 'ADMINISTRADOR', administradorId: 2, clienteId: null, familia: 'f', fechaExpiracion: new Date(), fechaReemplazo: null, fechaRevocacion: null }
      : null,
  };
  const repo = new PrismaRefreshSessionRepository({
    sesionRefresco: delegate,
    $transaction: async (fn) => fn({ sesionRefresco: delegate }),
  });
  await repo.create({ accountId: '3', role: 'CLIENTE', family: 'f', tokenHash: 'h', expiresAt: new Date() });
  assert.equal(calls[0][1].clienteId, 3);
  assert.equal('administradorId' in calls[0][1], false);
  const found = await repo.findByHash('h');
  assert.equal(found.accountId, '2');
  assert.equal(await repo.findByHash('x'), null);
  assert.equal(await repo.rotate(found, { tokenHash: 'n', expiresAt: new Date() }, new Date()), true);
  assert.equal(calls[1][1].where.fechaReemplazo, null);
  count = 0;
  assert.equal(await repo.rotate(found, { tokenHash: 'n', expiresAt: new Date() }, new Date()), false);
  calls.length = 0;
  await repo.revokeFamily('f', new Date());
  await repo.revokeAccount('2', 'ADMINISTRADOR', new Date());
  assert.equal(calls.length, 4);
});

test('perfil guarda y borra dirección y ciudad, y las conserva si se omiten', async () => {
  let saved;
  const controller = new CustomerProfileController({ execute: async () => customer }, {
    updateCustomerProfile: async (_id, input) => {
      saved = input;
      return { ...customer, passwordHash: 'h', active: true, address: input.address ?? null, city: input.city ?? null };
    },
  });
  const put = (extra) => controller.handle({
    method: 'PUT', path: '/api/customer/profile',
    body: { fullName: 'C', phone: '1', email: customer.email, ...extra },
  });
  assert.equal((await put({ address: ' Calle 1 ', city: 'Cali' })).body.address, 'Calle 1');
  await put({ address: '', city: null });
  assert.equal(saved.address, null);
  assert.equal(saved.city, null);
  await put({});
  assert.equal('address' in saved || 'city' in saved, false);
  await assert.rejects(put({ address: 'x'.repeat(301) }), (e) => e.statusCode === 400);
  await assert.rejects(put({ city: 5 }), (e) => e.statusCode === 400);
});

test('catálogo: bestSellers ordena todo el conjunto antes de paginar y valida ids', async () => {
  const rows = [1, 2, 3].map((id) => ({
    id, sku: `S${id}`, nombre: `P${id}`, descripcion: null, precioLista: { toString: () => '10' },
    precioOferta: null, stock: 1, destacado: false, imagenUrl: null, categoria: { id: 1, nombre: 'C', codigo: 'c' },
  }));
  const prisma = {
    configuracion: { findUnique: async () => null },
    producto: {
      count: async () => 3,
      findMany: async ({ where }) => (where.id?.in ? rows.filter((r) => where.id.in.includes(r.id)) : rows),
    },
    lineaPedido: { groupBy: async () => [{ productoId: 3, _sum: { cantidad: 9 } }, { productoId: 2, _sum: { cantidad: 4 } }] },
  };
  const controller = new ProductCatalogController(new ProductCatalog(new PrismaProductCatalogRepository(prisma)));
  const get = (query) => controller.handle({ method: 'GET', path: '/api/products', query });
  const first = await get({ sort: 'bestSellers', limit: '2' });
  assert.deepEqual(first.body.items.map((p) => p.id), ['3', '2']);
  assert.deepEqual((await get({ sort: 'bestSellers', limit: '2', page: '2' })).body.items.map((p) => p.id), ['1']);
  assert.equal((await get({ ids: '1,2' })).statusCode, 200);
  for (const query of [{ ids: '1,a' }, { ids: '0' }, { ids: '9999999999' }, { sort: 'price' }]) {
    await assert.rejects(get(query), (e) => e.statusCode === 400);
  }
});

test('solo la ruta de pedidos autorizada admite cuerpos mayores de 16 KiB', async (context) => {
  const session = {
    handle: async (request) => {
      if (request.cookies?.ferro_session !== 'ok') throw new HttpError(401, 'Sin sesión.', 'UNAUTHENTICATED');
    },
  };
  const echo = { handle: async () => ({ statusCode: 200, body: { ok: true } }) };
  const router = new HttpRouterImpl([
    { method: 'POST', path: '/api/orders', controller: echo, middleware: [session], maxBodyBytes: 100 * 1024 },
    { method: 'POST', path: '/api/other', controller: echo },
  ], { info() {}, error() {} });
  const server = new NodeHttpAdapter(router, { info() {}, error() {} }).createServer();
  context.after(() => new Promise((resolve) => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const csrf = 'a'.repeat(43);
  const post = async (path, size, cookie = '', header = csrf) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: `ferro_csrf=${csrf}; ${cookie}`, 'x-csrf-token': header },
      body: JSON.stringify({ data: 'x'.repeat(size) }),
    });
    return [response.status, (await response.json()).code];
  };
  assert.deepEqual(await post('/api/orders', 50_000, 'ferro_session=ok'), [200, undefined]);
  assert.deepEqual(await post('/api/orders', 50_000), [401, 'UNAUTHENTICATED']);
  assert.deepEqual(await post('/api/orders', 50_000, 'ferro_session=ok', 'mal'), [403, 'CSRF_VALIDATION_FAILED']);
  assert.deepEqual(await post('/api/orders', 120_000, 'ferro_session=ok'), [413, 'BODY_TOO_LARGE']);
  assert.deepEqual(await post('/api/other', 50_000, 'ferro_session=ok'), [413, 'BODY_TOO_LARGE']);
});
