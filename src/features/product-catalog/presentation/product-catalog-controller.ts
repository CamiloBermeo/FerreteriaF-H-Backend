import { HttpError } from '../../../shared/errors/http-error.js';
import type { HttpController, HttpRequest, HttpResponse } from '../../../shared/http/http-contracts.js';
import {
  ProductCatalog,
  ProductInputValidator,
  type ProductQuery,
} from '../application/product-catalog.js';

export class ProductCatalogController implements HttpController {
  constructor(private readonly catalog: ProductCatalog) {}

  async handle(request: HttpRequest): Promise<HttpResponse> {
    if (request.method === 'GET' && request.path === '/api/categories') {
      return { statusCode: 200, body: { items: await this.catalog.getCategories() } };
    }
    if (request.method === 'GET' && request.path === '/api/products/featured-offers') {
      return { statusCode: 200, body: { items: await this.catalog.getFeaturedOffers() } };
    }
    if (request.method === 'GET' && request.path === '/api/products') {
      const result = await this.catalog.getProducts(this.query(request.query ?? {}));
      return { statusCode: 200, body: result };
    }
    if (request.method === 'POST' && request.path === '/api/products') {
      return { statusCode: 201, body: await this.catalog.create(ProductInputValidator.parse(request.body)) };
    }
    if (request.method === 'PUT' && request.params?.id !== undefined) {
      const id = this.productId(request.params?.id);
      const input = ProductInputValidator.parse(request.body);
      const expectedStock = ProductInputValidator.parseExpectedStock(request.body);
      return { statusCode: 200, body: await this.catalog.update(id, input, expectedStock) };
    }
    if (request.method === 'DELETE' && request.params?.id !== undefined) {
      await this.catalog.delete(this.productId(request.params?.id));
      return { statusCode: 200, body: { message: 'Producto retirado del catálogo.' } };
    }
    throw new HttpError(404, 'La ruta solicitada no existe.', 'ROUTE_NOT_FOUND');
  }

  private query(params: Readonly<Record<string, string>>): ProductQuery {
    const page = this.positiveInteger(params.page, 1, 'page');
    const limit = this.positiveInteger(params.limit, 20, 'limit');
    if (limit > 100) throw this.validation('limit debe ser menor o igual a 100.');
    const ids = this.idList(params.ids);
    const sort = this.sort(params.sort);
    return {
      page,
      limit,
      ...(ids ? { ids } : {}),
      ...(sort ? { sort } : {}),
      ...(params.search?.trim() ? { search: this.textQuery(params.search, 120, 'search') } : {}),
      ...(params.category?.trim() ? { category: this.textQuery(params.category, 100, 'category') } : {}),
      offersOnly: this.boolean(params.offersOnly, 'offersOnly'),
      lowStockOnly: this.boolean(params.lowStockOnly, 'lowStockOnly'),
    };
  }

  private idList(value: string | undefined): readonly string[] | undefined {
    if (!value) return undefined;
    const ids = value.split(',').map((id) => id.trim());
    if (
      ids.length > 100 ||
      ids.some((id) => !/^[1-9]\d*$/.test(id) || Number(id) > 2_147_483_647)
    ) {
      throw this.validation('ids debe ser una lista de hasta 100 identificadores separados por comas.');
    }
    return ids;
  }

  private sort(value: string | undefined): ProductQuery['sort'] {
    if (!value) return undefined;
    if (value !== 'bestSellers') throw this.validation('sort debe ser bestSellers.');
    return value;
  }

  private textQuery(value: string, maximumLength: number, field: string): string {
    const normalized = value.trim();
    if (normalized.length > maximumLength) {
      throw this.validation(`${field} supera la longitud permitida.`);
    }
    return normalized;
  }

  private positiveInteger(value: string | undefined, defaultValue: number, field: string): number {
    if (value === undefined || value === '') return defaultValue;
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw this.validation(`${field} debe ser un entero positivo.`);
    }
    return Number(value);
  }

  private boolean(value: string | undefined, field: string): boolean {
    if (value === undefined || value === '') return false;
    if (value === 'true') return true;
    if (value === 'false') return false;
    throw this.validation(`${field} debe ser true o false.`);
  }

  private productId(value: string | undefined): string {
    if (!value || !/^[1-9]\d*$/.test(value)) throw this.validation('El identificador del producto no es válido.');
    return value;
  }

  private validation(message: string): HttpError {
    return new HttpError(400, message, 'VALIDATION_ERROR');
  }
}
