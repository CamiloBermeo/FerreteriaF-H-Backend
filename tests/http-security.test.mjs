import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import {
  NodeHttpAdapter,
} from '../dist/shared/http/node-http-adapter.js';
import {
  CSRF_COOKIE_NAME,
  CSRF_HEADER_NAME,
} from '../dist/shared/http/csrf-contract.js';

const logger = { info() {}, error() {} };
const allowedOrigin = 'https://store.example.test';

async function startServer(context, router) {
  const server = new NodeHttpAdapter(router, logger, { corsOrigins: [allowedOrigin] }).createServer();
  context.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

test('CSRF endpoint entrega token doble-submit y permite mutación solo con cookie y header coincidentes', async (context) => {
  const router = {
    async handle(request) {
      if (request.path === '/api/auth/csrf') {
        const { AuthController } = await import('../dist/features/identity/presentation/auth-controller.js');
        return new AuthController({}, {}, {}, {}, {}, { secure: false }).handle(request);
      }
      return { statusCode: 200, body: { accepted: true } };
    },
  };
  const baseUrl = await startServer(context, router);
  const csrfResponse = await fetch(`${baseUrl}/api/auth/csrf`, {
    headers: { Origin: allowedOrigin },
  });
  const csrf = await csrfResponse.json();
  const cookie = csrfResponse.headers.get('set-cookie');
  assert.equal(csrfResponse.status, 200);
  assert.match(cookie, new RegExp(`${CSRF_COOKIE_NAME}=${csrf.csrfToken}`));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.equal(csrfResponse.headers.get('access-control-allow-credentials'), 'true');

  const denied = await fetch(`${baseUrl}/api/mutate`, {
    method: 'POST',
    headers: { Origin: allowedOrigin, 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, 'CSRF_VALIDATION_FAILED');

  const accepted = await fetch(`${baseUrl}/api/mutate`, {
    method: 'POST',
    headers: {
      Origin: allowedOrigin,
      'Content-Type': 'application/json',
      Cookie: `${CSRF_COOKIE_NAME}=${csrf.csrfToken}`,
      [CSRF_HEADER_NAME]: csrf.csrfToken,
    },
    body: '{}',
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { accepted: true });
});

test('CORS rechaza origen fuera de la allowlist y preflight admite solo cabeceras requeridas', async (context) => {
  const baseUrl = await startServer(context, {
    async handle() {
      return { statusCode: 200, body: { ok: true } };
    },
  });
  const denied = await fetch(`${baseUrl}/health`, {
    headers: { Origin: 'https://attacker.example.test' },
  });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, 'ORIGIN_NOT_ALLOWED');

  const preflight = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'OPTIONS',
    headers: {
      Origin: allowedOrigin,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': `content-type, ${CSRF_HEADER_NAME}`,
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), allowedOrigin);
  assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
});
