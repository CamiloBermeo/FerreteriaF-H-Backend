import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { ApplicationFactory } from '../dist/application/app.js';
import { NodeHttpAdapter } from '../dist/shared/http/node-http-adapter.js';
import { HttpRouterImpl } from '../dist/shared/http/http-router.js';

const logger = {
  info() {},
  error() {},
};

test('la ruta de salud devuelve 200 sin depender del adaptador HTTP', async () => {
  const application = ApplicationFactory.create(logger);
  const response = await application.handle({ method: 'GET', path: '/health' });

  assert.deepEqual(response, { statusCode: 200, body: { status: 'ok' } });
});

test('una ruta inexistente responde con el sobre de error HTTP acordado', async () => {
  const application = ApplicationFactory.create(logger);
  const response = await application.handle({ method: 'GET', path: '/no-existe' });

  assert.equal(response.statusCode, 404);
  assert.deepEqual(response.body, {
    statusCode: 404,
    message: 'La ruta solicitada no existe.',
    code: 'ROUTE_NOT_FOUND',
  });
});

test('los errores inesperados no exponen ni registran el mensaje original', async () => {
  const mensajesRegistrados = [];
  const router = new HttpRouterImpl(
    [{
      method: 'GET',
      path: '/falla',
      controller: {
        handle() {
          throw new Error('dato-sensible-de-prueba');
        },
      },
    }],
    {
      info() {},
      error(message) {
        mensajesRegistrados.push(message);
      },
    },
  );

  const response = await router.handle({ method: 'GET', path: '/falla' });
  const output = JSON.stringify({ response, mensajesRegistrados });

  assert.equal(response.statusCode, 500);
  assert.doesNotMatch(output, /dato-sensible-de-prueba/);
  assert.match(output, /INTERNAL_ERROR/);
});

test('el adaptador Node publica el endpoint de salud como JSON', async (context) => {
  const server = new NodeHttpAdapter(ApplicationFactory.create(logger), logger).createServer();
  context.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const response = await fetch(`http://127.0.0.1:${address.port}/health`);

  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /application\/json/);
  assert.deepEqual(await response.json(), { status: 'ok' });
});
