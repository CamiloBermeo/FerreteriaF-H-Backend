import { HttpError } from '../../../shared/errors/http-error.js';

export interface CatalogSettings {
  readonly lowStockThreshold: number;
  readonly lowStockAlertsEnabled: boolean;
  readonly minimumDiscountBadge: number;
}

export type CatalogSort = 'bestSellers';

export interface CatalogFilter {
  readonly search?: string;
  readonly category?: string;
  readonly lowStockOnly: boolean;
  readonly offersOnly?: boolean;
  readonly ids?: readonly string[];
  readonly sort?: CatalogSort;
}

export interface ProductRecord {
  readonly id: string;
  readonly sku: string;
  readonly name: string;
  readonly categoryId: string;
  readonly categoryDatabaseId: string;
  readonly categoryName: string;
  readonly priceCop: number;
  readonly originalPriceCop?: number;
  readonly stock: number;
  readonly description: string;
  readonly images: readonly { readonly src: string; readonly alt: string }[];
  readonly salesCount: number;
  readonly featured: boolean;
}

export interface ProductCatalogRepository {
  getCategories(): Promise<readonly { readonly id: string; readonly name: string; readonly code: string }[]>;
  getSettings(): Promise<CatalogSettings>;
  findProducts(filter: CatalogFilter): Promise<readonly ProductRecord[]>;
  findProductPage(
    filter: CatalogFilter,
    page: number,
    limit: number,
  ): Promise<{ readonly items: readonly ProductRecord[]; readonly total: number }>;
  createProduct(input: ProductWrite): Promise<ProductRecord>;
  /** `expectedStock` es el stock que el administrador veía al abrir el formulario. */
  updateProduct(id: string, input: ProductWrite, expectedStock: number): Promise<ProductRecord>;
  findProduct(id: string): Promise<ProductRecord | null>;
  softDeleteProduct(id: string): Promise<boolean>;
}

export interface ProductWrite {
  readonly sku?: string;
  readonly name: string;
  readonly categoryCode: string;
  readonly regularPriceCop: number;
  readonly offerPriceCop?: number;
  readonly stock: number;
  readonly description: string;
  readonly imageUrl?: string;
}

const MAX_COP_AMOUNT = 99_999_999_999_999;
const MAX_DATABASE_INTEGER = 2_147_483_647;

export interface ProductDto {
  readonly id: string;
  readonly name: string;
  readonly category: { readonly id: string; readonly name: string };
  readonly categoryId: string;
  readonly priceCop: number;
  readonly originalPriceCop?: number;
  readonly stock: number;
  readonly description: string;
  readonly images: readonly { readonly src: string; readonly alt: string }[];
  readonly salesCount: number;
  readonly badge?: string;
  readonly lowStock: boolean;
  readonly featured: boolean;
}

export class ProductDtoMapper {
  static toDto(product: ProductRecord, settings: CatalogSettings): ProductDto {
    const discount = this.discount(product);
    const showDiscount = discount !== null && discount >= settings.minimumDiscountBadge;
    const lowStock = settings.lowStockAlertsEnabled && product.stock <= settings.lowStockThreshold;
    return {
      id: product.id,
      name: product.name,
      category: { id: product.categoryDatabaseId, name: product.categoryName },
      categoryId: product.categoryId,
      priceCop: product.priceCop,
      ...(product.originalPriceCop !== undefined ? { originalPriceCop: product.originalPriceCop } : {}),
      stock: product.stock,
      description: product.description,
      images: product.images,
      salesCount: product.salesCount,
      ...(showDiscount ? { badge: `-${discount}%` } : {}),
      lowStock,
      featured: product.featured,
    };
  }

  static discount(product: ProductRecord): number | null {
    const regular = product.originalPriceCop;
    const current = product.priceCop;
    if (
      regular === undefined ||
      !Number.isSafeInteger(regular) ||
      !Number.isSafeInteger(current) ||
      regular <= 0 ||
      current <= 0 ||
      current >= regular
    ) return null;
    return Math.round(((regular - current) / regular) * 100);
  }
}

export interface ProductQuery {
  readonly page: number;
  readonly limit: number;
  readonly search?: string;
  readonly category?: string;
  readonly offersOnly: boolean;
  readonly lowStockOnly: boolean;
  readonly ids?: readonly string[];
  readonly sort?: CatalogSort;
}

export interface ProductPage {
  readonly items: readonly ProductDto[];
  readonly pagination: { readonly page: number; readonly limit: number; readonly total: number; readonly totalPages: number };
}

export class ProductCatalog {
  constructor(private readonly repository: ProductCatalogRepository) {}

  getCategories() {
    return this.repository.getCategories();
  }

  async getProducts(query: ProductQuery): Promise<ProductPage> {
    const settings = await this.repository.getSettings();
    const filter: CatalogFilter = {
      ...(query.search ? { search: query.search } : {}),
      ...(query.category ? { category: query.category } : {}),
      lowStockOnly: query.lowStockOnly,
      offersOnly: query.offersOnly,
      ...(query.ids ? { ids: query.ids } : {}),
      ...(query.sort ? { sort: query.sort } : {}),
    };
    if (!query.offersOnly) {
      const page = await this.repository.findProductPage(filter, query.page, query.limit);
      return {
        items: page.items.map((product) => ProductDtoMapper.toDto(product, settings)),
        pagination: {
          page: query.page,
          limit: query.limit,
          total: page.total,
          totalPages: Math.ceil(page.total / query.limit),
        },
      };
    }

    const candidates = await this.repository.findProducts(filter);
    const filtered = candidates.filter((product) => {
      const discount = ProductDtoMapper.discount(product);
      if (discount === null || discount < settings.minimumDiscountBadge) return false;
      if (
        query.lowStockOnly &&
        (!settings.lowStockAlertsEnabled || product.stock > settings.lowStockThreshold)
      ) return false;
      return true;
    });
    // El orden es estable: empates conservan el orden por nombre del repositorio.
    if (query.sort === 'bestSellers') filtered.sort((left, right) => right.salesCount - left.salesCount);
    const offset = (query.page - 1) * query.limit;
    const items = filtered.slice(offset, offset + query.limit);
    return {
      items: items.map((product) => ProductDtoMapper.toDto(product, settings)),
      pagination: {
        page: query.page,
        limit: query.limit,
        total: filtered.length,
        totalPages: Math.ceil(filtered.length / query.limit),
      },
    };
  }

  async getFeaturedOffers(): Promise<readonly ProductDto[]> {
    const settings = await this.repository.getSettings();
    const candidates = await this.repository.findProducts({ lowStockOnly: false, offersOnly: true });
    return candidates
      .filter((product) => {
        const discount = ProductDtoMapper.discount(product);
        return discount !== null && discount >= settings.minimumDiscountBadge;
      })
      .map((product) => ProductDtoMapper.toDto(product, settings));
  }

  async create(input: ProductWrite): Promise<ProductDto> {
    const product = await this.repository.createProduct(input);
    return ProductDtoMapper.toDto(product, await this.repository.getSettings());
  }

  async update(id: string, input: ProductWrite, expectedStock: number): Promise<ProductDto> {
    const product = await this.repository.updateProduct(id, input, expectedStock);
    return ProductDtoMapper.toDto(product, await this.repository.getSettings());
  }

  async delete(id: string): Promise<void> {
    if (!/^[1-9]\d*$/.test(id) || !(await this.repository.softDeleteProduct(id))) {
      throw new HttpError(404, 'El producto no existe.', 'PRODUCT_NOT_FOUND');
    }
  }
}

export class ProductInputValidator {
  static parse(body: unknown, existingSku?: string): ProductWrite {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw this.invalid('El cuerpo de la solicitud no es válido.');
    }
    const value = body as Record<string, unknown>;
    const name = this.text(value.name, 'name', 180);
    const categoryCode = this.text(value.categoryId, 'categoryId', 100);
    const stock = this.integer(value.stock, 'stock', 0, MAX_DATABASE_INTEGER);
    const price = this.integer(value.price, 'price', 1, MAX_COP_AMOUNT);
    // The existing UI sends offer price as `price` and regular price as `originalPrice`.
    const regularPriceCop = value.originalPrice === undefined || value.originalPrice === null
      ? price
      : this.integer(value.originalPrice, 'originalPrice', 1, MAX_COP_AMOUNT);
    const hasRegularPrice = value.originalPrice !== undefined && value.originalPrice !== null;
    const offerPriceCop = hasRegularPrice ? price : undefined;
    if (offerPriceCop !== undefined && offerPriceCop >= regularPriceCop) {
      throw this.invalid('El precio de oferta debe ser menor al precio regular.');
    }
    const description = value.description === undefined ? '' : this.optionalText(value.description, 'description', 10000);
    const images = value.images === undefined ? [] : value.images;
    if (!Array.isArray(images) || images.length > 10) throw this.invalid('Las imágenes no son válidas.');
    const imageUrls = images.map((image) => this.imageUrl(image));
    const imageUrl = imageUrls[0];
    const sku = value.sku === undefined ? existingSku : this.text(value.sku, 'sku', 80);
    return {
      ...(sku ? { sku } : {}),
      name,
      categoryCode,
      regularPriceCop,
      ...(offerPriceCop !== undefined ? { offerPriceCop } : {}),
      stock,
      description,
      ...(imageUrl ? { imageUrl } : {}),
    };
  }

  static parseExpectedStock(body: unknown): number {
    const value = (body as { readonly expectedStock?: unknown }).expectedStock;
    return this.integer(value, 'expectedStock', 0, MAX_DATABASE_INTEGER);
  }

  private static imageUrl(value: unknown): string {
    if (typeof value === 'string') return this.imageText(value);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw this.invalid('Las imágenes no son válidas.');
    }
    const image = value as Record<string, unknown>;
    if (image.alt !== undefined) this.optionalText(image.alt, 'images.alt', 500);
    return this.imageText(image.src);
  }

  private static imageText(value: unknown): string {
    if (typeof value !== 'string' || value.length > 2048) throw this.invalid('La URL de imagen no es válida.');
    const url = value.trim();
    if (url && !url.startsWith('/') && !/^https?:\/\//i.test(url)) {
      throw this.invalid('La URL de imagen no es válida.');
    }
    if (url.startsWith('//')) throw this.invalid('La URL de imagen no es válida.');
    return url;
  }

  private static optionalText(value: unknown, field: string, maxLength: number): string {
    if (typeof value !== 'string' || value.trim().length > maxLength) {
      throw this.invalid(`El campo ${field} no es válido.`);
    }
    return value.trim();
  }

  private static text(value: unknown, field: string, maxLength: number): string {
    if (typeof value !== 'string' || value.trim().length === 0 || value.trim().length > maxLength) {
      throw this.invalid(`El campo ${field} no es válido.`);
    }
    return value.trim();
  }

  private static integer(value: unknown, field: string, minimum: number, maximum = Number.MAX_SAFE_INTEGER): number {
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < minimum ||
      value > maximum
    ) {
      throw this.invalid(`El campo ${field} debe ser un entero válido.`);
    }
    return value;
  }

  private static invalid(message: string): HttpError {
    return new HttpError(400, message, 'VALIDATION_ERROR');
  }
}
