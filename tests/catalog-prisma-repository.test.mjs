import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { PrismaProductCatalogRepository } from '../dist/features/product-catalog/infrastructure/prisma-product-catalog-repository.js';

const categoria = { id: 3, nombre: 'Herramientas', codigo: 'herramientas' };
function fila(sobre = {}) {
  return {
    id: 5, sku: 'FER-1', codigo: 'c', nombre: 'Taladro', descripcion: null,
    precioLista: new Prisma.Decimal(100000), precioOferta: new Prisma.Decimal(80000),
    stock: 3, destacado: true, imagenUrl: '/img.png', categoriaId: 3, categoria, ...sobre,
  };
}

function crear(sobre = {}) {
  const llamadas = {};
  const registrar = (n, v) => async (a) => { llamadas[n] = a; return typeof v === 'function' ? v(a) : v; };
  const prisma = {
    categoria: {
      findMany: registrar('catMany', [{ id: 3, nombre: 'Herramientas', codigo: 'herramientas' }]),
      findFirst: registrar('catFirst', { id: 3 }),
    },
    configuracion: { findUnique: registrar('conf', null) },
    producto: {
      findMany: registrar('prodMany', [fila()]),
      count: registrar('count', 1),
      create: registrar('create', fila()),
      update: registrar('update', fila()),
      findFirst: registrar('prodFirst', fila()),
      updateMany: registrar('updMany', { count: 1 }),
    },
    lineaPedido: { groupBy: registrar('group', [{ productoId: 5, _sum: { cantidad: 4 } }]) },
  };
  prisma.producto.findUniqueOrThrow = registrar('unique', fila());
  prisma.$transaction = async (fn) => fn(prisma);
  for (const [k, v] of Object.entries(sobre)) Object.assign(prisma[k], v);
  return { repo: new PrismaProductCatalogRepository(prisma), llamadas, prisma };
}

const escritura = { name: 'Taladro', categoryCode: 'herramientas', regularPriceCop: 100000, offerPriceCop: 80000, stock: 3, description: 'd', imageUrl: '/i.png' };

test('categorías y configuración (por defecto y persistida)', async () => {
  const { repo, llamadas } = crear();
  assert.deepEqual(await repo.getCategories(), [{ id: '3', name: 'Herramientas', code: 'herramientas' }]);
  assert.equal(llamadas.catMany.select.codigo, true);
  assert.deepEqual(await repo.getSettings(), { lowStockThreshold: 5, lowStockAlertsEnabled: true, minimumDiscountBadge: 2 });
  const { repo: r2 } = crear({ configuracion: { findUnique: async () => ({ umbralStockBajo: 9, alertasStockHabilitadas: false, descuentoMinimoInsignia: 7 }) } });
  assert.deepEqual(await r2.getSettings(), { lowStockThreshold: 9, lowStockAlertsEnabled: false, minimumDiscountBadge: 7 });
});

test('findProducts aplica filtros y mapea ventas y oferta', async () => {
  const { repo, llamadas } = crear();
  const items = await repo.findProducts({ search: 'tal', category: 'herramientas', lowStockOnly: true, offersOnly: true });
  assert.equal(items.length, 1);
  assert.equal(items[0].salesCount, 4);
  assert.equal(items[0].priceCop, 80000);
  assert.equal(items[0].originalPriceCop, 100000);
  assert.equal(items[0].description, '');
  assert.equal(llamadas.prodMany.where.categoria.codigo, 'herramientas');
  assert.equal(llamadas.prodMany.where.stock.lte, 5);
  assert.ok(llamadas.prodMany.where.OR);
  assert.deepEqual(llamadas.prodMany.where.precioOferta, { not: null });
});

test('findProducts filtra stock bajo cuando las alertas están deshabilitadas y omite ventas sin filas', async () => {
  const { repo } = crear({
    configuracion: { findUnique: async () => ({ umbralStockBajo: 9, alertasStockHabilitadas: false, descuentoMinimoInsignia: 2 }) },
  });
  assert.deepEqual(await repo.findProducts({ lowStockOnly: true }), []);
  const { repo: vacio, llamadas } = crear({ producto: { findMany: async () => [] } });
  assert.deepEqual(await vacio.findProducts({ lowStockOnly: false }), []);
  assert.equal(llamadas.group, undefined);
});

test('findProductPage pagina, cuenta y respeta alertas deshabilitadas', async () => {
  const { repo, llamadas } = crear();
  const pagina = await repo.findProductPage({ lowStockOnly: false }, 2, 10);
  assert.equal(pagina.total, 1);
  assert.equal(llamadas.prodMany.skip, 10);
  assert.equal(llamadas.prodMany.take, 10);
  assert.equal(pagina.items[0].salesCount, 4);
  const { repo: sin } = crear({
    configuracion: { findUnique: async () => ({ umbralStockBajo: 9, alertasStockHabilitadas: false, descuentoMinimoInsignia: 2 }) },
  });
  assert.deepEqual(await sin.findProductPage({ lowStockOnly: true }, 1, 10), { items: [], total: 0 });
});

test('toRecord: sin oferta válida, sin imagen y venta ausente', async () => {
  const { repo } = crear({
    producto: { findMany: async () => [fila({ precioOferta: new Prisma.Decimal(100000), imagenUrl: null, descripcion: 'x', id: 6 })] },
  });
  const [item] = await repo.findProducts({ lowStockOnly: false });
  assert.equal(item.priceCop, 100000);
  assert.equal(item.originalPriceCop, undefined);
  assert.deepEqual(item.images, []);
  assert.equal(item.salesCount, 0);
  assert.equal(item.description, 'x');
});

test('precio persistido inseguro produce error 500', async () => {
  const { repo } = crear({ producto: { findMany: async () => [fila({ precioLista: new Prisma.Decimal('10.5') })] } });
  await assert.rejects(() => repo.findProducts({ lowStockOnly: false }), (e) => e.statusCode === 500 || e.code === 'UNSAFE_COP_AMOUNT' || /COP/.test(e.message));
});

test('createProduct: éxito, sin oferta, categoría inválida y SKU duplicado', async () => {
  const { repo, llamadas } = crear();
  const creado = await repo.createProduct({ ...escritura, sku: 'S-1' });
  assert.equal(creado.id, '5');
  assert.equal(llamadas.create.data.sku, 'S-1');
  await repo.createProduct({ name: 'X', categoryCode: 'herramientas', regularPriceCop: 10, stock: 1, description: '' });
  assert.match(llamadas.create.data.sku, /^FER-/);
  assert.equal(llamadas.create.data.precioOferta, null);
  assert.equal(llamadas.create.data.descripcion, null);
  assert.equal(llamadas.create.data.imagenUrl, null);

  const { repo: sinCat } = crear({ categoria: { findFirst: async () => null } });
  await assert.rejects(() => sinCat.createProduct(escritura), (e) => e.code === 'INVALID_CATEGORY');
  const { repo: dup } = crear({ producto: { create: async () => { throw Object.assign(new Error('d'), { code: 'P2002' }); } } });
  await assert.rejects(() => dup.createProduct(escritura), (e) => e.code === 'SKU_ALREADY_EXISTS');
  const { repo: roto } = crear({ producto: { create: async () => { throw new Error('boom'); } } });
  await assert.rejects(() => roto.createProduct(escritura), /boom/);
});

test('updateProduct: éxito, inexistente y errores', async () => {
  const { repo, llamadas } = crear();
  await repo.updateProduct('5', { ...escritura, sku: 'NUEVO' }, 3);
  assert.equal(llamadas.updMany.data.sku, 'NUEVO');
  assert.equal('stock' in llamadas.updMany.data, false);
  assert.equal('stock' in llamadas.updMany.where, false);
  await repo.updateProduct('5', { ...escritura, offerPriceCop: undefined, stock: 10 }, 3);
  assert.equal('sku' in llamadas.updMany.data, false);
  assert.equal(llamadas.updMany.data.precioOferta, null);
  assert.equal(llamadas.updMany.data.stock, 10);
  assert.equal(llamadas.updMany.where.stock, 3);

  const { repo: cambio } = crear({ producto: { updateMany: async () => ({ count: 0 }) } });
  await assert.rejects(() => cambio.updateProduct('5', { ...escritura, stock: 10 }, 3), (e) => e.statusCode === 409 && e.code === 'STOCK_CHANGED');
  let consultas = 0;
  const { repo: retirado } = crear({ producto: { findFirst: async () => (consultas++ ? null : fila()), updateMany: async () => ({ count: 0 }) } });
  await assert.rejects(() => retirado.updateProduct('5', escritura, 3), (e) => e.code === 'PRODUCT_NOT_FOUND');

  const { repo: no } = crear({ producto: { findFirst: async () => null } });
  await assert.rejects(() => no.updateProduct('5', escritura, 3), (e) => e.code === 'PRODUCT_NOT_FOUND');
  const { repo: dup } = crear({ producto: { updateMany: async () => { throw Object.assign(new Error('d'), { code: 'P2002' }); } } });
  await assert.rejects(() => dup.updateProduct('5', escritura, 3), (e) => e.code === 'SKU_ALREADY_EXISTS');
  const { repo: sinCat } = crear({ categoria: { findFirst: async () => null } });
  await assert.rejects(() => sinCat.updateProduct('5', escritura, 3), (e) => e.code === 'INVALID_CATEGORY');
});

test('findProduct y softDeleteProduct validan ids y resultados', async () => {
  const { repo } = crear();
  assert.equal(await repo.findProduct('abc'), null);
  assert.equal((await repo.findProduct('5')).id, '5');
  assert.equal(await repo.softDeleteProduct('0'), false);
  assert.equal(await repo.softDeleteProduct('5'), true);
  const { repo: vacio } = crear({ producto: { findFirst: async () => null, updateMany: async () => ({ count: 0 }) } });
  assert.equal(await vacio.findProduct('5'), null);
  assert.equal(await vacio.softDeleteProduct('5'), false);
});
