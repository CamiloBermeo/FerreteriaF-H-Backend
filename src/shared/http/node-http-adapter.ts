import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from 'node:http';
import { HttpError } from '../errors/http-error.js';
import { CSRF_COOKIE_NAME, CSRF_HEADER_NAME } from './csrf-contract.js';
import type { HttpRequest, HttpResponse, HttpRouter } from './http-contracts.js';
import type { Logger } from '../logging/logger.js';

export interface HttpSecurityConfig {
  readonly corsOrigins: readonly string[];
}

const MAX_BODY_BYTES = 16 * 1024;
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export class NodeHttpAdapter {
  constructor(
    private readonly router: HttpRouter,
    private readonly logger: Logger,
    private readonly security: HttpSecurityConfig = {
      corsOrigins: [],
    },
  ) {}

  createServer(): Server {
    return createServer((request, response) => {
      void this.handleRequest(request, response);
    });
  }

  private async handleRequest(
    incomingRequest: IncomingMessage,
    outgoingResponse: ServerResponse,
  ): Promise<void> {
    let allowedOrigin: string | undefined;
    try {
      const method = (incomingRequest.method ?? '').toUpperCase();
      const origin = this.header(incomingRequest, 'origin');
      if (origin && !this.security.corsOrigins.includes(origin)) {
        this.writeJson(outgoingResponse, 403, {
          statusCode: 403,
          message: 'El origen de la solicitud no está permitido.',
          code: 'ORIGIN_NOT_ALLOWED',
        });
        return;
      }
      allowedOrigin = origin;

      if (method === 'OPTIONS') {
        this.handlePreflight(incomingRequest, outgoingResponse, origin);
        return;
      }

      const cookies = this.readCookies(this.header(incomingRequest, 'cookie') ?? '');
      if (MUTATING_METHODS.has(method)) this.assertCsrf(incomingRequest, cookies);
      const parsedUrl = new URL(incomingRequest.url ?? '/', 'http://localhost');
      // Sesión y CSRF se validan antes de aceptar un cuerpo mayor al habitual.
      const bodyLimit = await this.router.bodyLimit?.({
        method,
        path: parsedUrl.pathname,
        cookies,
      });
      const body = await this.readBody(incomingRequest, bodyLimit ?? MAX_BODY_BYTES);
      const query: Record<string, string> = {};
      for (const [key, value] of parsedUrl.searchParams) query[key] = value;
      const request: HttpRequest = {
        method,
        path: parsedUrl.pathname,
        query,
        headers: this.readHeaders(incomingRequest),
        body,
        cookies,
      };
      const result = await this.router.handle(request);
      this.writeJson(outgoingResponse, result.statusCode, result.body, result.headers, origin);
    } catch (error: unknown) {
      if (error instanceof HttpError) {
        this.writeJson(outgoingResponse, error.statusCode, {
          statusCode: error.statusCode,
          message: error.message,
          code: error.code,
        }, undefined, allowedOrigin);
        return;
      }
      this.logger.error('Error interno en el adaptador HTTP.');
      this.writeJson(outgoingResponse, 500, {
        statusCode: 500,
        message: 'Ocurrió un error interno.',
        code: 'INTERNAL_ERROR',
      }, undefined, allowedOrigin);
    }
  }

  private handlePreflight(
    request: IncomingMessage,
    response: ServerResponse,
    origin: string | undefined,
  ): void {
    const requestedMethod = this.header(request, 'access-control-request-method')?.toUpperCase();
    const requestedHeaders = (this.header(request, 'access-control-request-headers') ?? '')
      .split(',')
      .map((header) => header.trim().toLowerCase())
      .filter(Boolean);
    const allowedMethods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
    const allowedHeaders = ['content-type', CSRF_HEADER_NAME];
    if (
      !origin ||
      !requestedMethod ||
      !allowedMethods.includes(requestedMethod) ||
      requestedHeaders.some((header) => !allowedHeaders.includes(header))
    ) {
      this.writeJson(response, 403, {
        statusCode: 403,
        message: 'La solicitud CORS no está permitida.',
        code: 'CORS_PREFLIGHT_REJECTED',
      });
      return;
    }
    response.writeHead(204, {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-methods': allowedMethods.join(', '),
      'access-control-allow-headers': allowedHeaders.join(', '),
      'access-control-max-age': '600',
      vary: 'Origin',
      'x-content-type-options': 'nosniff',
    });
    response.end();
  }

  private assertCsrf(
    request: IncomingMessage,
    cookies: Readonly<Record<string, string>>,
  ): void {
    const cookieToken = cookies[CSRF_COOKIE_NAME];
    const headerToken = this.header(request, CSRF_HEADER_NAME);
    if (
      !cookieToken ||
      !headerToken ||
      !/^[A-Za-z0-9_-]{43}$/.test(cookieToken) ||
      cookieToken !== headerToken
    ) {
      throw new HttpError(403, 'La validación CSRF es requerida.', 'CSRF_VALIDATION_FAILED');
    }
  }

  private async readBody(request: IncomingMessage, limit: number): Promise<unknown> {
    const contentType = this.header(request, 'content-type');
    if (!contentType || !/^application\/json(?:\s*;|$)/i.test(contentType)) {
      const contentLength = Number(this.header(request, 'content-length') ?? '0');
      if (contentLength > 0 || request.headers['transfer-encoding']) {
        throw new HttpError(415, 'El cuerpo debe usar JSON.', 'UNSUPPORTED_MEDIA_TYPE');
      }
      return undefined;
    }

    const tooLarge = (): HttpError =>
      new HttpError(413, 'El cuerpo de la solicitud es demasiado grande.', 'BODY_TOO_LARGE');
    if (Number(this.header(request, 'content-length') ?? '0') > limit) throw tooLarge();
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      // Se drena un margen acotado para que el cliente alcance a recibir el 413.
      if (bytes > limit * 2) break;
      if (bytes <= limit) chunks.push(buffer);
    }
    if (bytes > limit) throw tooLarge();
    if (bytes === 0) return undefined;
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    } catch {
      throw new HttpError(400, 'El cuerpo JSON no es válido.', 'INVALID_JSON');
    }
  }

  private readCookies(header: string): Record<string, string> {
    const cookies = Object.create(null) as Record<string, string>;
    for (const part of header.split(';')) {
      const separator = part.indexOf('=');
      if (separator <= 0) continue;
      const key = part.slice(0, separator).trim();
      try {
        cookies[key] = decodeURIComponent(part.slice(separator + 1).trim());
      } catch {
        // Un valor malformado se ignora y no se refleja en respuestas ni logs.
      }
    }
    return cookies;
  }

  private readHeaders(request: IncomingMessage): Record<string, string | undefined> {
    const headers: Record<string, string | undefined> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      headers[name] = Array.isArray(value) ? value.join(', ') : value;
    }
    return headers;
  }

  private header(request: IncomingMessage, name: string): string | undefined {
    const value = request.headers[name];
    return Array.isArray(value) ? value[0] : value;
  }

  private writeJson(
    response: ServerResponse,
    statusCode: number,
    body: unknown,
    headers: HttpResponse['headers'] = {},
    origin?: string,
  ): void {
    const responseHeaders: OutgoingHttpHeaders = {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      vary: 'Origin',
    };
    for (const [name, value] of Object.entries(headers)) {
      responseHeaders[name] = typeof value === 'string' ? value : [...value];
    }
    if (origin && this.security.corsOrigins.includes(origin)) {
      responseHeaders['access-control-allow-origin'] = origin;
      responseHeaders['access-control-allow-credentials'] = 'true';
    }
    response.writeHead(statusCode, responseHeaders);
    response.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
  }
}
