import { HttpError } from '../../../shared/errors/http-error.js';
import type { HttpController, HttpRequest, HttpResponse } from '../../../shared/http/http-contracts.js';
import type { LookupSession } from '../../identity/application/authentication-use-cases.js';
import { SESSION_COOKIE_NAME } from '../../identity/presentation/auth-controller.js';
import {
  CreateOrder,
  DecidePayment,
  GetOrderDetail,
  GetPaymentProof,
  ListOrders,
  OrderInputValidator,
  TransitionOrderStatus,
} from '../application/order-use-cases.js';
import { ORDER_STATUSES } from '../domain/order.js';

export class OrderController implements HttpController {
  constructor(
    private readonly lookupSession: LookupSession,
    private readonly createOrder: CreateOrder,
    private readonly listOrders: ListOrders,
    private readonly getOrderDetail: GetOrderDetail,
    private readonly transitionOrderStatus: TransitionOrderStatus,
    private readonly decidePayment: DecidePayment,
    private readonly getPaymentProof: GetPaymentProof,
  ) {}

  async handle(request: HttpRequest): Promise<HttpResponse> {
    const identity = await this.lookupSession.execute(request.cookies?.[SESSION_COOKIE_NAME]);

    if (request.method === 'POST' && request.path === '/api/orders') {
      const input = OrderInputValidator.parseCreateBody(request.body);
      const order = await this.createOrder.execute(identity, input);
      return { statusCode: 201, body: order };
    }

    if (request.method === 'POST' && request.path.endsWith('/payment-decision')) {
      const orderId = OrderInputValidator.parseId(request.params?.id);
      const input = OrderInputValidator.parseDecisionBody(request.body);
      return {
        statusCode: 200,
        body: await this.decidePayment.execute(identity, { orderId, ...input }),
      };
    }

    if (request.method === 'GET' && request.path.endsWith('/payment-proof')) {
      const orderId = OrderInputValidator.parseId(request.params?.id);
      const proof = await this.getPaymentProof.execute(identity, orderId);
      return {
        statusCode: 200,
        body: proof.bytes,
        headers: {
          'content-type': proof.extension === 'jpg' ? 'image/jpeg' : `image/${proof.extension}`,
          'content-disposition': `inline; filename="comprobante-${orderId}.${proof.extension}"`,
          'content-security-policy': "default-src 'none'; sandbox",
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
      };
    }

    if (request.method === 'GET' && request.path === '/api/orders') {
      const params = request.query ?? {};
      const page = this.positiveInteger(params.page, 1, 'page');
      const limit = this.positiveInteger(params.limit, 20, 'limit');
      if (limit > 100) {
        throw new HttpError(400, 'limit debe ser menor o igual a 100.', 'VALIDATION_ERROR');
      }
      let status = undefined;
      if (params.status !== undefined && params.status.trim() !== '') {
        const parsed = OrderInputValidator.parseStatus(params.status);
        if (!parsed) {
          throw new HttpError(
            400,
            `El estado debe ser uno de: ${ORDER_STATUSES.join(', ')}.`,
            'VALIDATION_ERROR',
          );
        }
        status = parsed;
      }
      const paymentStatus = params.paymentStatus
        ? OrderInputValidator.parsePaymentStatus(params.paymentStatus)
        : undefined;
      return {
        statusCode: 200,
        body: await this.listOrders.execute(identity, {
          page,
          limit,
          ...(status ? { status } : {}),
          ...(paymentStatus ? { paymentStatus } : {}),
        }),
      };
    }

    if (request.method === 'GET' && request.params?.id !== undefined) {
      const orderId = OrderInputValidator.parseId(request.params.id);
      return { statusCode: 200, body: await this.getOrderDetail.execute(identity, orderId) };
    }

    if (request.method === 'PATCH' && request.params?.id !== undefined) {
      const orderId = OrderInputValidator.parseId(request.params.id);
      const input = OrderInputValidator.parseStatusBody(request.body);
      const updated = await this.transitionOrderStatus.execute(identity, {
        orderId,
        status: input.status,
        ...(input.note ? { note: input.note } : {}),
      });
      return { statusCode: 200, body: updated };
    }

    throw new HttpError(404, 'La ruta solicitada no existe.', 'ROUTE_NOT_FOUND');
  }

  private positiveInteger(value: string | undefined, defaultValue: number, field: string): number {
    if (value === undefined || value === '') return defaultValue;
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw new HttpError(400, `${field} debe ser un entero positivo.`, 'VALIDATION_ERROR');
    }
    return Number(value);
  }
}
