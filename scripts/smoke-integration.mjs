import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PrismaClient, Prisma } from '@prisma/client';
import { EnvironmentLoader } from '../dist/config/environment-loader.js';
import { Argon2PasswordHasher } from '../dist/features/identity/infrastructure/argon2-password-hasher.js';
import { PrismaIdentityRepository } from '../dist/features/identity/infrastructure/prisma-identity-repository.js';
import { PrismaProductCatalogRepository } from '../dist/features/product-catalog/infrastructure/prisma-product-catalog-repository.js';
import { PrismaOrderRepository } from '../dist/features/orders/infrastructure/prisma-order-repository.js';
import { PrismaAdminOperationsRepository } from '../dist/features/admin-operations/infrastructure/prisma-admin-operations-repository.js';

const config = new EnvironmentLoader(process.cwd()).load({ ...process.env, APP_ACTIV: process.env.APP_ACTIV ?? 'dev' });
const prisma = new PrismaClient({ datasources: { db: { url: config.databaseUrl } } });
const suffix = randomUUID().slice(0, 8);

const created = {
  categoryId: null,
  productIds: [],
  customerIds: [],
  adminId: null,
  orderIds: [],
};

try {
  const identityRepo = new PrismaIdentityRepository(prisma);
  const catalogRepo = new PrismaProductCatalogRepository(prisma);
  const orderRepo = new PrismaOrderRepository(prisma);
  const adminOpsRepo = new PrismaAdminOperationsRepository(prisma);
  const hasher = new Argon2PasswordHasher();

  // 1. Identidad (cliente + admin temporal) verificando hashContrasena real
  const customerHash = await hasher.hash('clave-cliente-prueba-123');
  const customerA = await identityRepo.createCustomer({
    name: 'Cliente Smoke A',
    email: `smoke-a-${suffix}@example.test`,
    phone: '3001002003',
    passwordHash: customerHash,
  });
  created.customerIds.push(Number(customerA.id));
  const customerLookup = await identityRepo.findCustomerByEmail(customerA.email);
  assert.equal(customerLookup?.passwordHash, customerHash);
  assert.equal(await hasher.verify(customerLookup.passwordHash, 'clave-cliente-prueba-123'), true);

  const adminHash = await hasher.hash('clave-admin-prueba-123');
  const admin = await identityRepo.createAdministrator({
    name: 'Admin Smoke',
    email: `smoke-admin-${suffix}@example.test`,
    passwordHash: adminHash,
  });
  created.adminId = Number(admin.id);
  const updatedAdmin = await identityRepo.updateAdministratorProfile(admin.id, {
    name: 'Admin Smoke Editado',
    email: admin.email,
    phone: '3009998888',
  });
  assert.equal(updatedAdmin?.name, 'Admin Smoke Editado');

  const customerB = await identityRepo.createCustomer({
    name: 'Cliente Smoke B',
    email: `smoke-b-${suffix}@example.test`,
    phone: '3001002004',
    passwordHash: customerHash,
  });
  created.customerIds.push(Number(customerB.id));

  // 2. Categoría y producto temporal con stock limitado = 1 para concurrencia
  const category = await prisma.categoria.create({
    data: { codigo: `smoke-cat-${suffix}`, nombre: `Smoke Cat ${suffix}`, activa: true },
  });
  created.categoryId = category.id;

  const product = await prisma.producto.create({
    data: {
      sku: `SMK-${suffix}`,
      codigo: `smoke-prod-${suffix}`,
      nombre: `Producto Smoke ${suffix}`,
      precioLista: new Prisma.Decimal(100000),
      precioOferta: new Prisma.Decimal(80000),
      stock: 1,
      categoriaId: category.id,
      activo: true,
    },
  });
  created.productIds.push(product.id);

  // 3. Concurrencia de pedidos por la última unidad
  const delivery = {
    fullName: 'Cliente Smoke A',
    phone: '3001002003',
    address: 'Calle Prueba 123',
    city: 'Bogotá',
  };
  const results = await Promise.allSettled(
    [customerA, customerB].map((buyer) =>
      orderRepo.createOrder({
        customerId: buyer.id,
        items: [{ productId: String(product.id), quantity: 1 }],
        delivery,
        paymentMethod: 'CASH_ON_DELIVERY',
        idempotencyKey: randomUUID(),
        paymentProofName: null,
      }),
    ),
  );
  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1, 'Solo un pedido concurrente debe confirmarse.');
  assert.equal(rejected.length, 1, 'El segundo pedido debe rechazarse por stock.');
  assert.equal(rejected[0].reason.statusCode, 409);
  assert.equal(rejected[0].reason.code, 'INSUFFICIENT_STOCK');

  const wonOrder = fulfilled[0].value;
  created.orderIds.push(Number(wonOrder.id));
  assert.equal(wonOrder.subtotalCop, 100000);
  assert.equal(wonOrder.discountCop, 20000);
  assert.equal(wonOrder.totalCop, 80000);

  const afterOrderProduct = await prisma.producto.findUniqueOrThrow({ where: { id: product.id } });
  assert.equal(afterOrderProduct.stock, 0, 'El stock nunca debe quedar negativo.');

  // 4. Cancelación concurrente: repone stock EXACTAMENTE una vez
  const cancelResults = await Promise.allSettled([
    orderRepo.transitionStatus({
      orderId: wonOrder.id,
      nextStatus: 'CANCELLED',
      administratorId: admin.id,
      note: 'Cancelación 1',
    }),
    orderRepo.transitionStatus({
      orderId: wonOrder.id,
      nextStatus: 'CANCELLED',
      administratorId: admin.id,
      note: 'Cancelación 2',
    }),
  ]);
  assert.equal(cancelResults.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(cancelResults.filter((r) => r.status === 'rejected').length, 1);
  assert.equal(cancelResults.find((r) => r.status === 'rejected').reason.statusCode, 409);

  const afterCancelProduct = await prisma.producto.findUniqueOrThrow({ where: { id: product.id } });
  assert.equal(afterCancelProduct.stock, 1, 'Cancelar NEW debe reponer stock exactamente una vez.');

  // 5. Retiro lógico preserva línea histórica del pedido
  assert.equal(await catalogRepo.softDeleteProduct(String(product.id)), true);
  const preservedOrder = await orderRepo.findOrderById(wonOrder.id);
  assert.equal(preservedOrder?.items[0].name, `Producto Smoke ${suffix}`);

  // 6. Dashboard y settings reales
  const dashboard = await adminOpsRepo.getDashboard('30d', new Date());
  assert.equal(dashboard.includesPaidSettlement, false);
  assert.equal(dashboard.currency, 'COP');
  assert.ok(dashboard.ordersByStatus.CANCELLED >= 1);

  console.info('Smoke de integración contra PostgreSQL completado correctamente.');
} finally {
  if (created.orderIds.length > 0) {
    await prisma.historialPedido.deleteMany({ where: { pedidoId: { in: created.orderIds } } });
    await prisma.lineaPedido.deleteMany({ where: { pedidoId: { in: created.orderIds } } });
    await prisma.pedido.deleteMany({ where: { id: { in: created.orderIds } } });
  }
  if (created.productIds.length > 0) {
    await prisma.producto.deleteMany({ where: { id: { in: created.productIds } } });
  }
  if (created.categoryId !== null) {
    await prisma.categoria.deleteMany({ where: { id: created.categoryId } });
  }
  if (created.customerIds.length > 0) {
    await prisma.cliente.deleteMany({ where: { id: { in: created.customerIds } } });
  }
  if (created.adminId !== null) {
    await prisma.administrador.deleteMany({ where: { id: created.adminId } });
  }
  await prisma.$disconnect();
}
