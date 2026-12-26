import type { HttpController, HttpRequest, HttpResponse } from '../../../shared/http/http-contracts.js';

export class HealthController implements HttpController {
  handle(_request: HttpRequest): HttpResponse {
    return {
      statusCode: 200,
      body: { status: 'ok' },
    };
  }
}
