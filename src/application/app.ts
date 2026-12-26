import { resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { RefreshSessions } from '../features/identity/application/refresh-sessions.js';
import type { RefreshSessionRepository } from '../features/identity/application/refresh-session-repository.js';
import { PrismaRefreshSessionRepository } from '../features/identity/infrastructure/prisma-refresh-session-repository.js';
import { AuthCookies } from '../features/identity/presentation/auth-cookies.js';
import type { PaymentProofStorage } from '../features/orders/application/payment-proof-storage.js';
import { FilePaymentProofStorage } from '../features/orders/infrastructure/file-payment-proof-storage.js';
import {
  LoginIdentity,
  LookupSession,
  RegisterCustomer,
} from '../features/identity/application/authentication-use-cases.js';
import type { IdentityRepository } from '../features/identity/application/identity-repository.js';
import { Argon2PasswordHasher } from '../features/identity/infrastructure/argon2-password-hasher.js';
import { JwtSessionToken } from '../features/identity/infrastructure/jwt-session-token.js';
import { PrismaIdentityRepository } from '../features/identity/infrastructure/prisma-identity-repository.js';
import { AuthController } from '../features/identity/presentation/auth-controller.js';
import { CustomerProfileController } from '../features/identity/presentation/customer-profile-controller.js';
import { IdentityAuthorizationMiddleware } from '../features/identity/presentation/identity-authorization.js';
import { HealthController } from '../features/health/presentation/health-controller.js';
import type { EnvironmentConfig } from '../config/environment-loader.js';
import { HttpRouterImpl } from '../shared/http/http-router.js';
import type { HttpRoute, HttpRouter } from '../shared/http/http-contracts.js';
import { ConsoleLogger, type Logger } from '../shared/logging/logger.js';
import {
  ProductCatalog,
  type ProductCatalogRepository,
} from '../features/product-catalog/application/product-catalog.js';
import { PrismaProductCatalogRepository } from '../features/product-catalog/infrastructure/prisma-product-catalog-repository.js';
import { ProductCatalogController } from '../features/product-catalog/presentation/product-catalog-controller.js';
import type { OrderRepository } from '../features/orders/application/order-repository.js';
import {
  CreateOrder,
  DecidePayment,
  GetOrderDetail,
  GetPaymentProof,
  ListOrders,
  TransitionOrderStatus,
} from '../features/orders/application/order-use-cases.js';
import { PrismaOrderRepository } from '../features/orders/infrastructure/prisma-order-repository.js';
import { OrderController } from '../features/orders/presentation/order-controller.js';
import type { AdminOperationsRepository } from '../features/admin-operations/application/admin-operations-repository.js';
import {
  ChangeAdminPassword,
  GetAdminDashboard,
  GetAdminProfile,
  GetAdminSettings,
  UpdateAdminProfile,
  UpdateAdminSettings,
} from '../features/admin-operations/application/admin-operations-use-cases.js';
import { PrismaAdminOperationsRepository } from '../features/admin-operations/infrastructure/prisma-admin-operations-repository.js';
import { AdminOperationsController } from '../features/admin-operations/presentation/admin-operations-controller.js';

/** Comprobante de 3 MB en base64 más los datos del pedido. */
const MAX_ORDER_BODY_BYTES = 4.5 * 1024 * 1024;

export interface ApplicationDependencies {
  readonly refreshSessionRepository?: RefreshSessionRepository;
  readonly paymentProofStorage?: PaymentProofStorage;
  readonly identityRepository?: IdentityRepository;
  readonly productCatalogRepository?: ProductCatalogRepository;
  readonly orderRepository?: OrderRepository;
  readonly adminOperationsRepository?: AdminOperationsRepository;
  readonly prismaClient?: PrismaClient;
}

export class ApplicationFactory {
  static create(
    logger: Logger = new ConsoleLogger(),
    configuration?: EnvironmentConfig,
    identityRepository?: IdentityRepository,
    productCatalogRepository?: ProductCatalogRepository,
    dependencies: ApplicationDependencies = {},
  ): HttpRouter {
    const healthController = new HealthController();
    const routes: HttpRoute[] = [
      { method: 'GET', path: '/health', controller: healthController },
    ];
    if (!configuration) return new HttpRouterImpl(routes, logger);

    const needsPrisma =
      !(dependencies.identityRepository ?? identityRepository) ||
      !(dependencies.productCatalogRepository ?? productCatalogRepository) ||
      !dependencies.orderRepository ||
      !dependencies.adminOperationsRepository ||
      !dependencies.refreshSessionRepository;
    const prisma =
      dependencies.prismaClient ??
      (needsPrisma
        ? new PrismaClient({
            datasources: { db: { url: configuration.databaseUrl } },
          })
        : undefined);

    const repository =
      dependencies.identityRepository ??
      identityRepository ??
      new PrismaIdentityRepository(prisma!);
    const passwordHasher = new Argon2PasswordHasher();
    const sessionToken = new JwtSessionToken(configuration.jwtSecret);
    const lookupSession = new LookupSession(repository, sessionToken);
    const identityAuthorization = new IdentityAuthorizationMiddleware(lookupSession);

    const refreshSessions = new RefreshSessions(
      dependencies.refreshSessionRepository ?? new PrismaRefreshSessionRepository(prisma!),
      repository,
    );
    const cookieOptions = { secure: configuration.environment === 'prod' };

    const authController = new AuthController(
      new RegisterCustomer(repository, passwordHasher),
      new LoginIdentity(repository, passwordHasher, 'ADMINISTRADOR'),
      new LoginIdentity(repository, passwordHasher, 'CLIENTE'),
      lookupSession,
      sessionToken,
      cookieOptions,
      refreshSessions,
    );
    const customerProfileController = new CustomerProfileController(lookupSession, repository);

    const catalogRepository =
      dependencies.productCatalogRepository ??
      productCatalogRepository ??
      new PrismaProductCatalogRepository(prisma!);
    const productController = new ProductCatalogController(new ProductCatalog(catalogRepository));

    const orderRepository = dependencies.orderRepository ?? new PrismaOrderRepository(prisma!);
    const proofStorage =
      dependencies.paymentProofStorage ??
      new FilePaymentProofStorage(configuration.proofDirectory ?? resolve('comprobantes'));
    const orderController = new OrderController(
      lookupSession,
      new CreateOrder(orderRepository, proofStorage),
      new ListOrders(orderRepository),
      new GetOrderDetail(orderRepository),
      new TransitionOrderStatus(orderRepository),
      new DecidePayment(orderRepository),
      new GetPaymentProof(orderRepository, proofStorage),
    );

    const adminOperationsRepository =
      dependencies.adminOperationsRepository ?? new PrismaAdminOperationsRepository(prisma!);
    const adminController = new AdminOperationsController(
      lookupSession,
      new GetAdminProfile(),
      new UpdateAdminProfile(repository),
      new ChangeAdminPassword(repository, passwordHasher),
      new GetAdminSettings(adminOperationsRepository),
      new UpdateAdminSettings(adminOperationsRepository),
      new GetAdminDashboard(adminOperationsRepository),
      refreshSessions,
      sessionToken,
      new AuthCookies(cookieOptions),
    );

    const adminOnly = [identityAuthorization.forRole('ADMINISTRADOR')];
    const customerOnly = [identityAuthorization.forRole('CLIENTE')];

    routes.push(
      // Identidad y sesión
      { method: 'GET', path: '/api/auth/csrf', controller: authController },
      { method: 'GET', path: '/api/auth/session', controller: authController },
      { method: 'POST', path: '/api/auth/login', controller: authController },
      { method: 'POST', path: '/api/auth/customer/register', controller: authController },
      { method: 'POST', path: '/api/auth/customer/login', controller: authController },
      { method: 'POST', path: '/api/auth/refresh', controller: authController },
      { method: 'POST', path: '/api/auth/logout', controller: authController },
      { method: 'GET', path: '/api/customer/profile', controller: customerProfileController, middleware: customerOnly },
      { method: 'PUT', path: '/api/customer/profile', controller: customerProfileController, middleware: customerOnly },

      // Catálogo
      { method: 'GET', path: '/api/categories', controller: productController },
      { method: 'GET', path: '/api/products', controller: productController },
      { method: 'GET', path: '/api/products/featured-offers', controller: productController },
      { method: 'POST', path: '/api/products', controller: productController, middleware: adminOnly },
      { method: 'PUT', path: '/api/products/:id', controller: productController, middleware: adminOnly },
      { method: 'DELETE', path: '/api/products/:id', controller: productController, middleware: adminOnly },

      // Pedidos
      { method: 'POST', path: '/api/orders', controller: orderController, middleware: customerOnly, maxBodyBytes: MAX_ORDER_BODY_BYTES },
      { method: 'GET', path: '/api/orders/:id/payment-proof', controller: orderController, middleware: adminOnly },
      { method: 'POST', path: '/api/orders/:id/payment-decision', controller: orderController, middleware: adminOnly },
      { method: 'GET', path: '/api/orders', controller: orderController },
      { method: 'GET', path: '/api/orders/:id', controller: orderController },
      { method: 'PATCH', path: '/api/orders/:id/status', controller: orderController, middleware: adminOnly },

      // Operaciones administrativas
      { method: 'GET', path: '/api/admin/profile', controller: adminController, middleware: adminOnly },
      { method: 'PUT', path: '/api/admin/profile', controller: adminController, middleware: adminOnly },
      { method: 'PATCH', path: '/api/admin/profile/password', controller: adminController, middleware: adminOnly },
      { method: 'GET', path: '/api/admin/settings', controller: adminController, middleware: adminOnly },
      { method: 'PUT', path: '/api/admin/settings', controller: adminController, middleware: adminOnly },
      { method: 'GET', path: '/api/admin/dashboard', controller: adminController, middleware: adminOnly },
    );

    return new HttpRouterImpl(routes, logger);
  }
}
