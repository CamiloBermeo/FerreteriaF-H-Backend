// Pagos, stock concurrente y sesiones contra PostgreSQL real, a través de HTTP.
// Solo crea filas marcadas con un sufijo aleatorio y las elimina al terminar.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { ApplicationFactory } from '../dist/application/app.js';
import { EnvironmentLoader } from '../dist/config/environment-loader.js';
import { Argon2PasswordHasher } from '../dist/features/identity/infrastructure/argon2-password-hasher.js';
import { NodeHttpAdapter } from '../dist/shared/http/node-http-adapter.js';

const logger = { info() {}, error() {} };
const loaded = new EnvironmentLoader(process.cwd()).load({ ...process.env, APP_ACTIV: process.env.APP_ACTIV ?? 'dev' });
const proofDirectory = mkdtempSync(join(tmpdir(), 'ferro-integracion-'));
const config = { ...loaded, proofDirectory };
const prisma = new PrismaClient({ datasources: { db: { url: config.databaseUrl } } });
const suffix = randomUUID().slice(0, 8);
const mail = (name) => `${name}-${suffix}@example.test`;
const PASSWORD = 'clave-de-integracion-123';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200_000, 7)]);

const server = new NodeHttpAdapter(
  ApplicationFactory.create(logger, config, undefined, undefined, { prismaClient: prisma }),
  logger,
).createServer();

let baseUrl;

class Browser {
  cookies = new Map();

  async send(method, path, body) {
    if (method !== 'GET' && !this.cookies.has('ferro_csrf')) await this.send('GET', '/api/auth/csrf');
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(method !== 'GET' ? { 'x-csrf-token': this.cookies.get('ferro_csrf') } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    for (const header of response.headers.getSetCookie()) {
      const [pair] = header.split(';');
      const [name, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    const isJson = response.headers.get('content-type')?.includes('json');
    return {
      status: response.status,
      headers: response.headers,
      body: isJson ? await response.json() : Buffer.from(await response.arrayBuffer()),
    };
  }
}

async function customer(name) {
  const browser = new Browser();
  const response = await browser.send('POST', '/api/auth/customer/register', {
    fullName: `Cliente ${name}`, email: mail(name), phone: '3001002003', password: PASSWORD,
  });
  assert.equal(response.status, 200);
  browser.id = response.body.id;
  return browser;
}

const order = (items, extra = {}) => ({
  items,
  delivery: { fullName: 'Cliente Integración', phone: '3001002003', address: 'Calle 1', city: 'Bogotá' },
  paymentMethod: 'CASH_ON_DELIVERY',
  idempotencyKey: randomUUID(),
  ...extra,
});
const transfer = (items) => order(items, {
  paymentMethod: 'BANK_TRANSFER',
  paymentProof: { mimeType: 'image/png', dataBase64: PNG.toString('base64') },
});

let categoryId;
let productCount = 0;
async function product(stock) {
  productCount += 1;
  const row = await prisma.producto.create({
    data: {
      sku: `INT-${suffix}-${productCount}`,
      codigo: `int-${suffix}-${productCount}`,
      nombre: `Integración ${suffix} ${productCount}`,
      precioLista: new Prisma.Decimal(1000),
      stock,
      categoriaId: categoryId,
    },
  });
  return String(row.id);
}
const stockOf = async (id) => (await prisma.producto.findUniqueOrThrow({ where: { id: Number(id) } })).stock;
const statuses = (responses) => responses.map((r) => r.status).sort();
const files = () => readdirSync(proofDirectory).length;

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  categoryId = (await prisma.categoria.create({
    data: { codigo: `int-cat-${suffix}`, nombre: `Integración ${suffix}` },
  })).id;
  await prisma.administrador.create({
    data: { nombre: 'Admin Integración', correo: mail('admin'), hashContrasena: await new Argon2PasswordHasher().hash(PASSWORD) },
  });
  const admin = new Browser();
  assert.equal((await admin.send('POST', '/api/auth/login', { email: mail('admin'), password: PASSWORD })).status, 200);
  const buyers = [];
  for (let index = 0; index < 8; index += 1) buyers.push(await customer(`comprador${index}`));
  const [ana, beto] = buyers;

  // Última unidad disputada por dos clientes.
  const last = await product(1);
  const duel = await Promise.all([ana, beto].map((b) => b.send('POST', '/api/orders', order([{ productId: last, quantity: 1 }]))));
  assert.deepEqual(statuses(duel), [201, 409]);
  assert.equal(duel.find((r) => r.status === 409).body.code, 'INSUFFICIENT_STOCK');
  assert.equal(await stockOf(last), 0);

  // 8 transferencias simultáneas por 3 unidades: exactamente 3 pedidos y 3 archivos.
  const scarce = await product(3);
  const rush = await Promise.all(buyers.map((b) => b.send('POST', '/api/orders', transfer([{ productId: scarce, quantity: 1 }]))));
  assert.deepEqual(statuses(rush), [201, 201, 201, 409, 409, 409, 409, 409]);
  assert.equal(await stockOf(scarce), 0);
  assert.equal(files(), 3);

  // Pedido con varias líneas: si una no alcanza, no se reserva ninguna.
  const plenty = await product(5);
  const partial = await ana.send('POST', '/api/orders', transfer([{ productId: plenty, quantity: 2 }, { productId: last, quantity: 1 }]));
  assert.equal(partial.status, 409);
  assert.equal(await stockOf(plenty), 5);
  assert.equal(files(), 3);

  // Misma confirmación enviada 5 veces a la vez, con stock justo para una.
  for (const stock of [1, 10]) {
    const item = await product(stock);
    const payload = transfer([{ productId: item, quantity: 1 }]);
    const before = files();
    const retries = await Promise.all(Array.from({ length: 5 }, () => ana.send('POST', '/api/orders', payload)));
    assert.deepEqual(statuses(retries), [201, 201, 201, 201, 201]);
    assert.equal(new Set(retries.map((r) => r.body.id)).size, 1);
    assert.equal(await stockOf(item), stock - 1);
    assert.equal(files(), before + 1);
  }

  // Comprobante: solo administrador.
  const disputed = await product(20);
  const create = async () => {
    const response = await ana.send('POST', '/api/orders', transfer([{ productId: disputed, quantity: 1 }]));
    assert.equal(response.status, 201);
    return response.body;
  };
  const pending = await create();
  assert.equal(pending.paymentStatus, 'PENDING_REVIEW');
  assert.equal('paymentProofUrl' in pending, false);
  const proofPath = `/api/orders/${pending.id}/payment-proof`;
  assert.equal((await new Browser().send('GET', proofPath)).status, 401);
  assert.equal((await ana.send('GET', proofPath)).status, 403);
  const proof = await admin.send('GET', proofPath);
  assert.equal(proof.status, 200);
  assert.equal(proof.headers.get('content-type'), 'image/png');
  assert.equal(proof.headers.get('cache-control'), 'no-store');
  assert.equal(proof.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(proof.body.equals(PNG));
  assert.equal((await beto.send('GET', `/api/orders/${pending.id}`)).status, 404);
  const queue = await admin.send('GET', '/api/orders?paymentStatus=PENDING_REVIEW&limit=100');
  assert.ok(queue.body.items.some((o) => o.id === pending.id && o.paymentProofUrl === proofPath));

  // Despacho bloqueado y decisiones simultáneas: una sola, stock repuesto una vez.
  const dispatch = await admin.send('PATCH', `/api/orders/${pending.id}/status`, { status: 'IN_TRANSIT' });
  assert.equal(dispatch.body.code, 'PAYMENT_NOT_APPROVED');
  const decide = (id, decision, reason) => admin.send('POST', `/api/orders/${id}/payment-decision`, { decision, reason });
  assert.equal((await decide(pending.id, 'REJECT', '')).status, 400);
  assert.equal(await stockOf(disputed), 19);
  const twice = await Promise.all([decide(pending.id, 'REJECT', 'Foto ilegible'), decide(pending.id, 'REJECT', 'Foto ilegible')]);
  assert.deepEqual(statuses(twice), [200, 409]);
  assert.equal(await stockOf(disputed), 20);
  const own = (await ana.send('GET', `/api/orders/${pending.id}`)).body;
  assert.equal(own.status, 'CANCELLED');
  assert.equal(own.paymentStatus, 'REJECTED');
  assert.equal(own.rejectionReason, 'Foto ilegible');
  assert.equal('paymentAudit' in own, false);
  assert.ok(own.history.every((h) => h.actorType !== 'ADMINISTRADOR' || h.actorId === null));
  const detail = (await admin.send('GET', `/api/orders/${pending.id}`)).body;
  assert.deepEqual(detail.paymentAudit.map((a) => [a.action, a.adminName, a.newStatus]), [['REJECT', 'Admin Integración', 'REJECTED']]);

  // Aprobar contra cancelar a la vez: el stock y la auditoría quedan coherentes.
  for (let round = 0; round < 4; round += 1) {
    const before = await stockOf(disputed);
    const target = await create();
    await Promise.all([
      decide(target.id, 'APPROVE'),
      admin.send('PATCH', `/api/orders/${target.id}/status`, { status: 'CANCELLED' }),
    ]);
    const final = (await admin.send('GET', `/api/orders/${target.id}`)).body;
    assert.equal(await stockOf(disputed), final.status === 'CANCELLED' ? before : before - 1);
    if (final.paymentStatus === 'APPROVED') assert.equal(final.paymentAudit[0].action, 'APPROVE');
    else assert.deepEqual(final.paymentAudit.map((a) => a.action), ['CANCEL']);
  }

  // Aprobado: se puede despachar.
  const approved = await create();
  assert.equal((await decide(approved.id, 'APPROVE')).body.paymentStatus, 'APPROVED');
  assert.equal((await admin.send('PATCH', `/api/orders/${approved.id}/status`, { status: 'IN_TRANSIT' })).status, 200);

  // Más buscados e ids sobre datos reales.
  const sorted = await ana.send('GET', `/api/products?sort=bestSellers&ids=${plenty},${scarce}`);
  assert.deepEqual(sorted.body.items.map((p) => p.id), [scarce, plenty]);

  // Edición desde el panel con ventas intermedias.
  const edited = await product(5);
  const sell = async (quantity) => assert.equal((await ana.send('POST', '/api/orders', order([{ productId: edited, quantity }]))).status, 201);
  const save = (stock, expectedStock, name) => admin.send('PUT', `/api/products/${edited}`, {
    name, categoryId: `int-cat-${suffix}`, price: 1000, stock, expectedStock, description: '', images: [],
  });
  const nameOf = async () => (await prisma.producto.findUniqueOrThrow({ where: { id: Number(edited) } })).nombre;
  await sell(2);
  const originalName = await nameOf();
  const rejected = await save(8, 5, `Integración ${suffix} no guardar`);
  assert.equal(rejected.status, 409);
  assert.equal(rejected.body.code, 'STOCK_CHANGED');
  assert.equal(await stockOf(edited), 3);
  assert.equal(await nameOf(), originalName);
  // Solo cambia el nombre: el formulario aún muestra 5, pero no se restauran las 2 vendidas.
  const renamed = await save(5, 5, `Integración ${suffix} renombrado`);
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.stock, 3);
  assert.equal(await stockOf(edited), 3);
  assert.equal((await save(10, 3, `Integración ${suffix} reabastecido`)).body.stock, 10);
  // Venta y ajuste simultáneos: ninguna unidad vendida reaparece.
  for (let round = 0; round < 5; round += 1) {
    const before = await stockOf(edited);
    const [sale, edit] = await Promise.all([
      ana.send('POST', '/api/orders', order([{ productId: edited, quantity: 1 }])),
      save(before + 4, before, `Integración ${suffix} ronda ${round}`),
    ]);
    assert.equal(sale.status, 201);
    assert.ok(edit.status === 200 || edit.body.code === 'STOCK_CHANGED');
    assert.equal(await stockOf(edited), edit.status === 200 ? before + 3 : before - 1);
  }

  // Perfil persistente.
  await beto.send('PUT', '/api/customer/profile', {
    fullName: 'Beto', email: mail('comprador1'), phone: '3001002003', address: 'Carrera 2', city: 'Cali',
  });
  assert.equal((await beto.send('GET', '/api/customer/profile')).body.address, 'Carrera 2');

  // Sesiones: hash en base, rotación concurrente, reutilización y logout.
  const original = ana.cookies.get('ferro_refresh');
  const stored = await prisma.sesionRefresco.findMany({ where: { clienteId: Number(ana.id) } });
  assert.ok(stored.every((row) => row.hashToken !== original && /^[0-9a-f]{64}$/.test(row.hashToken)));
  ana.cookies.delete('ferro_session');
  assert.equal((await ana.send('GET', '/api/auth/session')).body.code, 'ACCESS_TOKEN_EXPIRED');
  const tabs = await Promise.all(Array.from({ length: 4 }, () => {
    const tab = new Browser();
    tab.cookies = new Map(ana.cookies);
    return tab.send('POST', '/api/auth/refresh').then((r) => ({ r, tab }));
  }));
  assert.ok(tabs.every(({ r }) => r.status === 200));
  const winners = tabs.filter(({ tab }) => tab.cookies.get('ferro_refresh') !== original);
  assert.equal(winners.length, 1);
  const live = () => prisma.sesionRefresco.count({ where: { clienteId: Number(ana.id), fechaReemplazo: null, fechaRevocacion: null } });
  assert.equal(await live(), 1);
  // Se envejece el reemplazo (solo filas de prueba) para salir del margen de 10 s.
  await prisma.sesionRefresco.updateMany({
    where: { clienteId: Number(ana.id), fechaReemplazo: { not: null } },
    data: { fechaReemplazo: new Date(Date.now() - 60_000) },
  });
  const thief = new Browser();
  thief.cookies.set('ferro_refresh', original);
  assert.equal((await thief.send('POST', '/api/auth/refresh')).status, 401);
  assert.equal((await winners[0].tab.send('POST', '/api/auth/refresh')).status, 401);
  assert.equal(await live(), 0);

  const stale = beto.cookies.get('ferro_refresh');
  await beto.send('POST', '/api/auth/logout');
  const revived = new Browser();
  revived.cookies.set('ferro_refresh', stale);
  assert.equal((await revived.send('POST', '/api/auth/refresh')).status, 401);

  // Cambiar la contraseña revoca las demás sesiones del administrador.
  const other = new Browser();
  await other.send('POST', '/api/auth/login', { email: mail('admin'), password: PASSWORD });
  const changed = await admin.send('PATCH', '/api/admin/profile/password', { currentPassword: PASSWORD, newPassword: `${PASSWORD}-nueva` });
  assert.equal(changed.status, 200);
  assert.equal((await other.send('POST', '/api/auth/refresh')).status, 401);
  assert.equal((await admin.send('POST', '/api/auth/refresh')).status, 200);

  console.info('Integración de pagos, stock y sesiones completada correctamente.');
} finally {
  server.closeAllConnections();
  server.close();
  const customers = await prisma.cliente.findMany({
    where: { correo: { endsWith: `-${suffix}@example.test` } },
    select: { id: true },
  });
  const orders = await prisma.pedido.findMany({
    where: { clienteId: { in: customers.map((c) => c.id) } },
    select: { id: true },
  });
  const inOrders = { pedidoId: { in: orders.map((o) => o.id) } };
  await prisma.auditoriaPago.deleteMany({ where: inOrders });
  await prisma.historialPedido.deleteMany({ where: inOrders });
  await prisma.lineaPedido.deleteMany({ where: inOrders });
  await prisma.pedido.deleteMany({ where: { id: { in: orders.map((o) => o.id) } } });
  await prisma.producto.deleteMany({ where: { sku: { startsWith: `INT-${suffix}-` } } });
  await prisma.categoria.deleteMany({ where: { codigo: `int-cat-${suffix}` } });
  // Las sesiones de refresco se eliminan en cascada con la cuenta.
  await prisma.cliente.deleteMany({ where: { id: { in: customers.map((c) => c.id) } } });
  await prisma.administrador.deleteMany({ where: { correo: mail('admin') } });
  await prisma.$disconnect();
  rmSync(proofDirectory, { recursive: true, force: true });
}
