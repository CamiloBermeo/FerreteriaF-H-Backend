export interface HttpRequest {
  readonly method: string;
  readonly path: string;
  readonly params?: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string>>;
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly body?: unknown;
  readonly cookies?: Readonly<Record<string, string>>;
}

export interface HttpResponse {
  readonly statusCode: number;
  readonly body: unknown;
  readonly headers?: Readonly<Record<string, string | readonly string[]>>;
}

export interface HttpController {
  handle(request: HttpRequest): HttpResponse | Promise<HttpResponse>;
}

export interface HttpRoute {
  readonly method: string;
  readonly path: string;
  readonly controller: HttpController;
  readonly middleware?: readonly HttpMiddleware[];
  /** Límite de cuerpo ampliado; solo aplica si el middleware autoriza la solicitud. */
  readonly maxBodyBytes?: number;
}

export interface HttpMiddleware {
  handle(request: HttpRequest): void | Promise<void>;
}

export interface HttpRouter {
  handle(request: HttpRequest): Promise<HttpResponse>;
  /** Se consulta antes de leer el cuerpo. Lanza si la ruta ampliada no está autorizada. */
  bodyLimit?(request: HttpRequest): Promise<number | undefined>;
}
