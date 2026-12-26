import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApplicationFactory } from '../dist/application/app.js';
import { ProductCatalog, ProductInputValidator } from '../dist/features/product-catalog/application/product-catalog.js';
import { PrismaProductCatalogRepository } from '../dist/features/product-catalog/infrastructure/prisma-product-catalog-repository.js';
import { JwtSessionToken } from '../dist/features/identity/infrastructure/jwt-session-token.js';

const settings = {
  lowStockThreshold: 5,
  lowStockAlertsEnabled: true,
  minimumDiscountBadge: 10,
};

const products = [
  {
    id: '1', sku: 'A', name: 'Taladro', categoryId: 'herramientas', categoryDatabaseId: '4',
    categoryName: 'Herramientas', priceCop: 90_000, originalPriceCop: 100_000, stock: 5,
    description: 'Taladro eléctrico', images: [{ src: '/taladro.png', alt: 'Taladro' }],
    salesCount: 7, featured: true,
  },
  {
    id: '2', sku: 'B', name: 'Brocha', categoryId: 'pinturas', categoryDatabaseId: '6',
    categoryName: 'Pinturas', priceCop: 49_000, originalPriceCop: 50_000, stock: 20,
    description: '', images: [], salesCount: 0, featured: false,
  },
  {
    id: '3', sku: 'C', name: 'Martillo', categoryId: 'herramientas', categoryDatabaseId: '4',
    categoryName: 'Herramientas', priceCop: 20_000, stock: 0, description: '',
    images: [], salesCount: 1, featured: false,
  },
];

function repository(overrides = {}) {
  return {
    getCategories: async () => [{ id: '4', name: 'Herramientas' }],
    getSettings: async () => settings,
    findProducts: async (filter) => products.filter((product) =>
      (!filter.search || `${product.name} ${product.description}`.toLowerCase().includes(filter.search.toLowerCase()))
      && (!filter.category || product.categoryId === filter.category)
      && (!filter.offersOnly || product.originalPriceCop !== undefined)
      && (!filter.lowStockOnly || product.stock <= settings.lowStockThreshold),
    ),
    findProductPage: async (filter, page, limit) => {
      const matching = products.filter((product) =>
        (!filter.search || `${product.name} ${product.description}`.toLowerCase().includes(filter.search.toLowerCase()))
        && (!filter.category || product.categoryId === filter.category)
        && (!filter.lowStockOnly || product.stock <= settings.lowStockThreshold));
      return { items: matching.slice((page - 1) * limit, page * limit), total: matching.length };
    },
    createProduct: async (input) => ({ ...products[0], ...input, id: '9' }),
    updateProduct: async (id, input) => ({ ...products[0], ...input, id }),
    softDeleteProduct: async () => true,
    findProduct: async () => products[0],
    ...overrides,
  };
}

test('filtros combinados, página vacía y metadatos de paginación son coherentes', async () => {
  const catalog = new ProductCatalog(repository());
  const filtered = await catalog.getProducts({
    page: 1, limit: 1, search: 'taladro', category: 'herramientas',
    offersOnly: true, lowStockOnly: true,
  });
  assert.equal(filtered.items.length, 1);
  assert.equal(filtered.pagination.total, 1);
  assert.equal(filtered.items[0].category.id, '4');
  assert.equal(filtered.items[0].categoryId, 'herramientas');

  const empty = await catalog.getProducts({
    page: 12, limit: 5, category: 'no-existe', offersOnly: false, lowStockOnly: false,
  });
  assert.deepEqual(empty.items, []);
  assert.deepEqual(empty.pagination, { page: 12, limit: 5, total: 0, totalPages: 0 });
});

test('ofertas y badge respetan el descuento mínimo configurado y redondean porcentajes', async () => {
  const catalog = new ProductCatalog(repository());
  const offers = await catalog.getFeaturedOffers();
  assert.deepEqual(offers.map((product) => product.id), ['1']);
  assert.equal(offers[0].badge, '-10%');
  assert.equal(offers[0].originalPriceCop, 100_000);
  assert.equal(offers[0].lowStock, true);

  const listed = await catalog.getProducts({
    page: 1, limit: 20, offersOnly: true, lowStockOnly: false,
  });
  assert.deepEqual(listed.items.map((product) => product.id), ['1']);
});

test('DTO no presenta badge de promoción menor que el umbral y alertas desactivadas', async () => {
  const repo = repository({
    getSettings: async () => ({ ...settings, minimumDiscountBadge: 15, lowStockAlertsEnabled: false }),
  });
  const result = await new ProductCatalog(repo).getProducts({
    page: 1, limit: 20, offersOnly: false, lowStockOnly: false,
  });
  assert.equal(result.items.find((product) => product.id === '1').badge, undefined);
  assert.equal(result.items.find((product) => product.id === '1').lowStock, false);
});

test('validación rechaza montos fraccionarios/no seguros, promociones inválidas, stock negativo y entradas mal formadas', () => {
  const valid = {
    name: 'Producto',
    categoryId: 'herramientas',
    price: 90_000,
    originalPrice: 100_000,
    stock: 0,
    description: '',
    images: [{ src: '/producto.png', alt: 'Producto' }],
  };
  assert.equal(ProductInputValidator.parse(valid).regularPriceCop, 100_000);
  for (const body of [
    { ...valid, price: 100_000 },
    { ...valid, price: 1.5 },
    { ...valid, originalPrice: Number.MAX_SAFE_INTEGER + 1 },
    { ...valid, stock: -1 },
    { ...valid, images: [{ src: 'javascript:alert(1)' }] },
    { ...valid, images: [{ src: '/valid.png' }, { src: 'javascript:alert(1)' }] },
    { ...valid, categoryId: '' },
  ]) {
    assert.throws(() => ProductInputValidator.parse(body), (error) => error.statusCode === 400);
  }
});

test('rutas dinámicas autorizan por sesión y rol antes de mutar', async () => {
  const config = {
    environment: 'dev',
    host: '127.0.0.1',
    port: 3000,
    databaseUrl: 'postgresql://test:test@localhost/test',
    jwtSecret: 'catalog-test-secret-with-at-least-thirty-two-bytes',
    corsOrigins: ['http://localhost:3000'],
  };
  const identity = {
    id: '17', email: 'admin@example.test', name: 'Admin', phone: null,
    passwordHash: 'not-returned', active: true, role: 'ADMINISTRADOR',
  };
  const identityRepo = {
    findAdministratorByEmail: async () => identity,
    findCustomerByEmail: async () => null,
    findByIdAndRole: async (id, role) => id === '17' && role === 'ADMINISTRADOR' ? identity : null,
    createCustomer: async () => identity,
    createAdministrator: async () => identity,
  };
  let created = 0;
  let generatedSku;
  let deletedId;
  let updatedWrite;
  const catalogRepo = repository({
    createProduct: async (input) => {
      created += 1;
      generatedSku = input.sku;
      return { ...products[0], ...input, id: '11' };
    },
    updateProduct: async (id, input) => {
      updatedWrite = input;
      return { ...products[0], ...input, id };
    },
    softDeleteProduct: async (id) => { deletedId = id; return true; },
  });
  const app = ApplicationFactory.create({ info() {}, error() {} }, config, identityRepo, catalogRepo);
  const categories = await app.handle({ method: 'GET', path: '/api/categories' });
  assert.equal(categories.statusCode, 200);
  assert.equal(categories.body.items[0].name, 'Herramientas');
  const invalidQuery = await app.handle({
    method: 'GET', path: '/api/products', query: { page: '0' },
  });
  assert.equal(invalidQuery.statusCode, 400);
  const noSession = await app.handle({
    method: 'POST', path: '/api/products', body: { name: 'X' },
  });
  assert.equal(noSession.statusCode, 401);

  const clientTokenRepo = {
    ...identityRepo,
    findByIdAndRole: async () => ({ ...identity, id: '18', role: 'CLIENTE' }),
  };
  const clientApp = ApplicationFactory.create({ info() {}, error() {} }, config, clientTokenRepo, catalogRepo);
  const signedToken = await new JwtSessionToken(config.jwtSecret).issue('17', 'ADMINISTRADOR');
  const sessionCookie = { ferro_session: signedToken };
  const forbidden = await clientApp.handle({
    method: 'DELETE', path: '/api/products/12', cookies: sessionCookie,
  });
  assert.equal(forbidden.statusCode, 403);

  const deleted = await app.handle({
    method: 'DELETE', path: '/api/products/12', cookies: sessionCookie,
  });
  assert.equal(deleted.statusCode, 200);
  assert.equal(deletedId, '12');
  const updated = await app.handle({
    method: 'PUT', path: '/api/products/1', cookies: sessionCookie,
    body: {
      name: 'Producto actualizado', categoryId: 'herramientas', price: 90_000,
      originalPrice: 100_000, stock: 3, expectedStock: 5, description: '', images: [],
    },
  });
  assert.equal(updated.statusCode, 200);
  assert.equal(updatedWrite.regularPriceCop, 100_000);
  assert.equal(updatedWrite.offerPriceCop, 90_000);
  const added = await app.handle({
    method: 'POST', path: '/api/products', cookies: sessionCookie,
    body: { name: 'Producto nuevo', categoryId: 'herramientas', price: 1234, stock: 2, images: [] },
  });
  assert.equal(added.statusCode, 201);
  assert.equal(created, 1);
  assert.equal(generatedSku, undefined);
});

test('SKU y código internos omitidos se generan con valores únicos al persistir', async () => {
  const { Prisma } = await import('@prisma/client');
  const writes = [];
  const category = { id: 8 };
  const prisma = {
    categoria: { findFirst: async () => category },
    producto: {
      create: async ({ data }) => {
        writes.push(data);
        return {
          ...data,
          id: writes.length,
          destacado: false,
          categoria: { id: 8, nombre: 'Herramientas', codigo: 'herramientas' },
        };
      },
    },
  };
  const repo = new PrismaProductCatalogRepository(prisma);
  const input = {
    name: 'Producto', categoryCode: 'herramientas', regularPriceCop: 5000,
    stock: 1, description: '',
  };
  await repo.createProduct(input);
  await repo.createProduct(input);
  assert.match(writes[0].sku, /^FER-[0-9a-f-]{36}$/i);
  assert.match(writes[0].codigo, /^producto-[0-9a-f-]{36}$/i);
  assert.notEqual(writes[0].sku, writes[1].sku);
  assert.notEqual(writes[0].codigo, writes[1].codigo);
  assert.ok(writes[0].precioLista instanceof Prisma.Decimal);
});

test('SKU repetido da conflicto y categoría inactiva no crea producto', async () => {
  const input = {
    name: 'Producto', categoryCode: 'herramientas', regularPriceCop: 5000,
    stock: 1, description: '',
  };
  const duplicateSku = new PrismaProductCatalogRepository({
    categoria: { findFirst: async () => ({ id: 8 }) },
    producto: { create: async () => { throw { code: 'P2002' }; } },
  });
  await assert.rejects(duplicateSku.createProduct({ ...input, sku: 'DUPLICADO' }), (error) =>
    error.statusCode === 409 && error.code === 'SKU_ALREADY_EXISTS');

  const inactiveCategory = new PrismaProductCatalogRepository({
    categoria: { findFirst: async () => null },
    producto: { create: async () => assert.fail('No debe crear sin categoría activa') },
  });
  await assert.rejects(inactiveCategory.createProduct(input), (error) =>
    error.statusCode === 400 && error.code === 'INVALID_CATEGORY');
});

test('retiro lógico cambia activo sin borrar registros históricos ni eliminar fila', async () => {
  let updateArgs;
  let deleted = false;
  const prisma = {
    producto: {
      updateMany: async (args) => { updateArgs = args; return { count: 1 }; },
      delete: async () => { deleted = true; },
    },
  };
  const repo = new PrismaProductCatalogRepository(prisma);
  assert.equal(await repo.softDeleteProduct('23'), true);
  assert.deepEqual(updateArgs, {
    where: { id: 23, activo: true },
    data: { activo: false },
  });
  assert.equal(deleted, false);
});
