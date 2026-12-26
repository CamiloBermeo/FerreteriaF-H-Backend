import { HttpError, type HttpErrorEnvelope } from '../errors/http-error.js';
import type {
  HttpRequest,
  HttpResponse,
  HttpRoute,
  HttpRouter,
} from './http-contracts.js';
import type { Logger } from '../logging/logger.js';

export class RouteNotFoundError extends HttpError {
  constructor() {
    super(404, 'La ruta solicitada no existe.', 'ROUTE_NOT_FOUND');
  }
}

export class HttpRouterImpl implements HttpRouter {
  constructor(
    private readonly routes: readonly HttpRoute[],
    private readonly logger: Logger,
  ) {}

  async bodyLimit(request: HttpRequest): Promise<number | undefined> {
    const matched = this.find(request);
    if (!matched?.route.maxBodyBytes) return undefined;
    for (const middleware of matched.route.middleware ?? []) {
      await middleware.handle(request);
    }
    return matched.route.maxBodyBytes;
  }

  private find(request: HttpRequest) {
    return this.routes
      .filter((candidate) => candidate.method === request.method.toUpperCase())
      .map((candidate) => ({ route: candidate, params: this.match(candidate.path, request.path) }))
      .filter((entry) => entry.params !== null)
      .sort((left, right) => this.staticSegments(right.route.path) - this.staticSegments(left.route.path))[0];
  }

  async handle(request: HttpRequest): Promise<HttpResponse> {
    try {
      const matched = this.find(request);
      if (!matched) throw new RouteNotFoundError();
      const routedRequest = { ...request, params: matched.params ?? {} };
      for (const middleware of matched.route.middleware ?? []) {
        await middleware.handle(routedRequest);
      }
      return await matched.route.controller.handle(routedRequest);
    } catch (error: unknown) {
      if (error instanceof HttpError) {
        return {
          statusCode: error.statusCode,
          body: this.toEnvelope(error),
        };
      }

      // No se registran mensajes, trazas ni datos del error: pueden contener información sensible.
      this.logger.error('Error interno al procesar una solicitud HTTP.');
      return {
        statusCode: 500,
        body: {
          statusCode: 500,
          message: 'Ocurrió un error interno.',
          code: 'INTERNAL_ERROR',
        } satisfies HttpErrorEnvelope,
      };
    }
  }

  private match(pattern: string, path: string): Readonly<Record<string, string>> | null {
    const expected = pattern.split('/').filter(Boolean);
    const actual = path.split('/').filter(Boolean);
    if (expected.length !== actual.length) return null;
    const params: Record<string, string> = {};
    for (let index = 0; index < expected.length; index += 1) {
      const segment = expected[index] ?? '';
      const value = actual[index] ?? '';
      if (segment.startsWith(':')) {
        if (!value || value.includes('/')) return null;
        try {
          params[segment.slice(1)] = decodeURIComponent(value);
        } catch {
          return null;
        }
      } else if (segment !== value) {
        return null;
      }
    }
    return params;
  }

  private staticSegments(path: string): number {
    return path.split('/').filter((segment) => segment && !segment.startsWith(':')).length;
  }

  private toEnvelope(error: HttpError): HttpErrorEnvelope {
    return {
      statusCode: error.statusCode,
      message: error.message,
      code: error.code,
    };
  }
}
