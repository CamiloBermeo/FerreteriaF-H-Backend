import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { HttpError } from '../../../shared/errors/http-error.js';
import type {
  CatalogFilter,
  CatalogSettings,
  ProductCatalogRepository,
  ProductRecord,
  ProductWrite,
} from '../application/product-catalog.js';

interface ProductRow {
  readonly id: number;
  readonly sku: string;
  readonly codigo: string;
  readonly nombre: string;
  readonly descripcion: string | null;
  readonly precioLista: Prisma.Decimal;
  readonly precioOferta: Prisma.Decimal | null;
  readonly stock: number;
  readonly destacado: boolean;
  readonly imagenUrl: string | null;
  readonly categoriaId: number;
  readonly categoria: { readonly id: number; readonly nombre: string; readonly codigo: string };
}

export class PrismaProductCatalogRepository implements ProductCatalogRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async getCategories(): Promise<readonly { id: string; name: string; code: string }[]> {
    const rows = await this.prisma.categoria.findMany({
      where: { activa: true },
      orderBy: [{ nombre: 'asc' }, { id: 'asc' }],
      select: { id: true, nombre: true, codigo: true },
    });
    return rows.map((row) => ({ id: String(row.id), name: row.nombre, code: row.codigo }));
  }

  async getSettings(): Promise<CatalogSettings> {
    const settings = await this.prisma.configuracion.findUnique({
      where: { clave: 'global' },
      select: {
        umbralStockBajo: true,
        alertasStockHabilitadas: true,
        descuentoMinimoInsignia: true,
      },
    });
    return settings
      ? {
          lowStockThreshold: settings.umbralStockBajo,
          lowStockAlertsEnabled: settings.alertasStockHabilitadas,
          minimumDiscountBadge: settings.descuentoMinimoInsignia,
        }
      : { lowStockThreshold: 5, lowStockAlertsEnabled: true, minimumDiscountBadge: 2 };
  }

  async findProducts(filter: CatalogFilter): Promise<readonly ProductRecord[]> {
    const settings = await this.getSettings();
    const rows = await this.prisma.producto.findMany({
      where: this.productWhere(filter, settings),
      include: { categoria: { select: { id: true, nombre: true, codigo: true } } },
      orderBy: [{ nombre: 'asc' }, { id: 'asc' }],
    });
    return this.mapRows(rows as unknown as ProductRow[], filter, settings);
  }

  async findProductPage(
    filter: CatalogFilter,
    page: number,
    limit: number,
  ): Promise<{ readonly items: readonly ProductRecord[]; readonly total: number }> {
    const settings = await this.getSettings();
    if (filter.lowStockOnly && !settings.lowStockAlertsEnabled) {
      return { items: [], total: 0 };
    }
    const where = this.productWhere(filter, settings);
    const include = { categoria: { select: { id: true, nombre: true, codigo: true } } } as const;
    const [rows, total] = await Promise.all([
      filter.sort === 'bestSellers'
        ? this.bestSellerRows(where, include, page, limit)
        : this.prisma.producto.findMany({
            where,
            include,
            orderBy: [{ nombre: 'asc' }, { id: 'asc' }],
            skip: (page - 1) * limit,
            take: limit,
          }),
      this.prisma.producto.count({ where }),
    ]);
    return {
      items: await this.mapRows(rows as unknown as ProductRow[], filter, settings),
      total,
    };
  }

  /** Ordena por ventas todo el conjunto filtrado antes de cortar la página. */
  private async bestSellerRows(
    where: ReturnType<PrismaProductCatalogRepository['productWhere']>,
    include: { categoria: { select: { id: true; nombre: true; codigo: true } } },
    page: number,
    limit: number,
  ) {
    const candidates = await this.prisma.producto.findMany({
      where,
      select: { id: true },
      orderBy: [{ nombre: 'asc' }, { id: 'asc' }],
    });
    const sales = await this.salesById(candidates.map((row) => row.id));
    const pageIds = candidates
      .map((row) => row.id)
      .sort((left, right) => (sales.get(right) ?? 0) - (sales.get(left) ?? 0))
      .slice((page - 1) * limit, page * limit);
    const rows = await this.prisma.producto.findMany({ where: { id: { in: pageIds } }, include });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return pageIds.flatMap((id) => byId.get(id) ?? []);
  }

  private async salesById(ids: number[]): Promise<Map<number, number>> {
    if (ids.length === 0) return new Map();
    const sales = await this.prisma.lineaPedido.groupBy({
      by: ['productoId'],
      where: { productoId: { in: ids }, pedido: { estado: { not: 'CANCELLED' } } },
      _sum: { cantidad: true },
    });
    return new Map(sales.map((row) => [row.productoId, row._sum.cantidad ?? 0]));
  }

  private async mapRows(
    typedRows: ProductRow[],
    filter: CatalogFilter,
    settings: CatalogSettings,
  ): Promise<ProductRecord[]> {
    const salesById = await this.salesById(typedRows.map((row) => row.id));
    return typedRows
      .filter((row) => !filter.lowStockOnly || (settings.lowStockAlertsEnabled && row.stock <= settings.lowStockThreshold))
      .map((row) => ({
        ...this.toRecord(row),
        salesCount: salesById.get(row.id) ?? 0,
      }));
  }

  private productWhere(filter: CatalogFilter, settings: CatalogSettings) {
    return {
      activo: true,
      ...(filter.ids ? { id: { in: filter.ids.map(Number) } } : {}),
      ...(filter.search ? {
        OR: [
          { nombre: { contains: filter.search, mode: 'insensitive' as const } },
          { descripcion: { contains: filter.search, mode: 'insensitive' as const } },
        ],
      } : {}),
      categoria: {
        activa: true,
        ...(filter.category ? { codigo: filter.category } : {}),
      },
      ...(filter.lowStockOnly ? { stock: { lte: settings.lowStockThreshold } } : {}),
      ...(filter.offersOnly ? { precioOferta: { not: null } } : {}),
    };
  }

  async createProduct(input: ProductWrite): Promise<ProductRecord> {
    const category = await this.activeCategory(input.categoryCode);
    try {
      const row = await this.prisma.producto.create({
        data: {
          sku: input.sku ?? `FER-${randomUUID()}`,
          codigo: `producto-${randomUUID()}`,
          nombre: input.name,
          categoriaId: category.id,
          precioLista: new Prisma.Decimal(input.regularPriceCop),
          precioOferta: input.offerPriceCop === undefined ? null : new Prisma.Decimal(input.offerPriceCop),
          stock: input.stock,
          descripcion: input.description || null,
          imagenUrl: input.imageUrl ?? null,
        },
        include: { categoria: { select: { id: true, nombre: true, codigo: true } } },
      });
      return this.toRecord(row as unknown as ProductRow);
    } catch (error) {
      this.throwUniqueOrRethrow(error);
    }
  }

  async updateProduct(id: string, input: ProductWrite, expectedStock: number): Promise<ProductRecord> {
    const numericId = this.numericId(id);
    const existing = await this.prisma.producto.findFirst({ where: { id: numericId, activo: true } });
    if (!existing) throw new HttpError(404, 'El producto no existe.', 'PRODUCT_NOT_FOUND');
    const category = await this.activeCategory(input.categoryCode);
    // Sin intención de cambiarlo no se escribe el stock: se conservan las ventas intermedias.
    const changesStock = input.stock !== expectedStock;
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        // La condición sobre el stock hace atómica la comparación frente a pedidos simultáneos.
        const changed = await tx.producto.updateMany({
          where: { id: numericId, activo: true, ...(changesStock ? { stock: expectedStock } : {}) },
          data: {
            ...(input.sku ? { sku: input.sku } : {}),
            nombre: input.name,
            categoriaId: category.id,
            precioLista: new Prisma.Decimal(input.regularPriceCop),
            precioOferta: input.offerPriceCop === undefined ? null : new Prisma.Decimal(input.offerPriceCop),
            ...(changesStock ? { stock: input.stock } : {}),
            descripcion: input.description || null,
            imagenUrl: input.imageUrl ?? null,
          },
        });
        if (changed.count !== 1) {
          const current = await tx.producto.findFirst({ where: { id: numericId, activo: true } });
          if (!current) throw new HttpError(404, 'El producto no existe.', 'PRODUCT_NOT_FOUND');
          throw new HttpError(
            409,
            'El stock cambió mientras editaba el producto. Actualice los datos e intente de nuevo.',
            'STOCK_CHANGED',
          );
        }
        return tx.producto.findUniqueOrThrow({
          where: { id: numericId },
          include: { categoria: { select: { id: true, nombre: true, codigo: true } } },
        });
      });
      return this.toRecord(row as unknown as ProductRow);
    } catch (error) {
      this.throwUniqueOrRethrow(error);
    }
  }

  async findProduct(id: string): Promise<ProductRecord | null> {
    const numericId = this.numericId(id);
    if (!numericId) return null;
    const row = await this.prisma.producto.findFirst({
      where: { id: numericId, activo: true },
      include: { categoria: { select: { id: true, nombre: true, codigo: true } } },
    });
    return row ? this.toRecord(row as unknown as ProductRow) : null;
  }

  async softDeleteProduct(id: string): Promise<boolean> {
    const numericId = this.numericId(id);
    if (!numericId) return false;
    const result = await this.prisma.producto.updateMany({
      where: { id: numericId, activo: true },
      data: { activo: false },
    });
    return result.count > 0;
  }

  private async activeCategory(code: string): Promise<{ id: number }> {
    const category = await this.prisma.categoria.findFirst({
      where: { codigo: code, activa: true },
      select: { id: true },
    });
    if (!category) throw new HttpError(400, 'La categoría no existe o está inactiva.', 'INVALID_CATEGORY');
    return category;
  }

  private numericId(id: string): number {
    const value = Number(id);
    return /^[1-9]\d*$/.test(id) && Number.isSafeInteger(value) ? value : 0;
  }

  private safeCop(value: Prisma.Decimal): number {
    const text = value.toString();
    const amount = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(amount) || amount < 0) {
      throw new HttpError(500, 'Un precio persistido no cabe en el contrato COP.', 'UNSAFE_COP_AMOUNT');
    }
    return amount;
  }

  private toRecord(row: ProductRow): ProductRecord {
    const regular = this.safeCop(row.precioLista);
    const current = row.precioOferta ? this.safeCop(row.precioOferta) : regular;
    const hasValidOffer = current > 0 && current < regular;
    return {
      id: String(row.id),
      sku: row.sku,
      name: row.nombre,
      categoryId: row.categoria.codigo,
      categoryDatabaseId: String(row.categoria.id),
      categoryName: row.categoria.nombre,
      priceCop: hasValidOffer ? current : regular,
      ...(hasValidOffer ? { originalPriceCop: regular } : {}),
      stock: row.stock,
      description: row.descripcion ?? '',
      images: row.imagenUrl ? [{ src: row.imagenUrl, alt: row.nombre }] : [],
      salesCount: 0,
      featured: row.destacado,
    };
  }

  private throwUniqueOrRethrow(error: unknown): never {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'P2002'
    ) throw new HttpError(409, 'El SKU ya está registrado.', 'SKU_ALREADY_EXISTS');
    throw error;
  }
}
