import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  EnvironmentConfigurationError,
  EnvironmentLoader,
} from '../dist/config/environment-loader.js';

function withEnvironmentFiles(callback) {
  const directory = mkdtempSync(join(tmpdir(), 'ferro-config-test-'));
  writeFileSync(
    join(directory, '.env.development'),
    'HOST=127.0.0.1\nPORT=3100\nDATABASE_URL=postgresql://localhost:5432/ferro\nJWT_SECRET=development-only-test-secret-at-least-32-bytes\nCORS_ORIGINS=http://localhost:5173\n',
  );
  writeFileSync(
    join(directory, '.env.production'),
    'HOST=0.0.0.0\nPORT=3200\nDATABASE_URL=postgresql://db:5432/ferro\nJWT_SECRET=production-only-test-secret-at-least-32-bytes\nCORS_ORIGINS=https://ferro.example.test\n',
  );
  try {
    callback(new EnvironmentLoader(directory));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('APP_ACTIV selecciona el archivo del ambiente y valida la configuración', () => {
  withEnvironmentFiles((loader) => {
    assert.deepEqual(loader.load({ APP_ACTIV: 'dev' }), {
      environment: 'dev',
      host: '127.0.0.1',
      port: 3100,
      databaseUrl: 'postgresql://localhost:5432/ferro',
      jwtSecret: 'development-only-test-secret-at-least-32-bytes',
      corsOrigins: ['http://localhost:5173'],
      proofDirectory: join(loader.environmentDirectory, 'comprobantes'),
    });
    assert.equal(loader.load({ APP_ACTIV: 'prod' }).port, 3200);
  });
});

test('rechaza APP_ACTIV inválido sin revelar su valor', () => {
  withEnvironmentFiles((loader) => {
    assert.throws(
      () => loader.load({ APP_ACTIV: 'secreto-no-valido' }),
      (error) => {
        assert.ok(error instanceof EnvironmentConfigurationError);
        assert.match(error.message, /APP_ACTIV/);
        assert.doesNotMatch(error.message, /secreto-no-valido/);
        return true;
      },
    );
  });
});

test('reporta nombres de variables faltantes, nunca sus valores', () => {
  withEnvironmentFiles((loader) => {
    assert.throws(
      () => loader.load({
        APP_ACTIV: 'dev',
        HOST: '127.0.0.1',
        PORT: '3100',
        DATABASE_URL: '',
      }),
      (error) => {
        assert.match(error.message, /DATABASE_URL/);
        assert.doesNotMatch(error.message, /password|localhost/i);
        return true;
      },
    );
  });
});

test('rechaza puertos inválidos y protocolos ajenos a PostgreSQL', () => {
  withEnvironmentFiles((loader) => {
    assert.throws(
      () => loader.load({ APP_ACTIV: 'dev', PORT: '70000' }),
      /PORT debe ser un entero/,
    );
    assert.throws(
      () => loader.load({ APP_ACTIV: 'dev', DATABASE_URL: 'https://example.test' }),
      /DATABASE_URL debe ser una URL válida/,
    );
  });
});

test('requiere secreto JWT robusto y una allowlist CORS sin comodines', () => {
  withEnvironmentFiles((loader) => {
    assert.throws(
      () => loader.load({ APP_ACTIV: 'dev', JWT_SECRET: 'too-short' }),
      /JWT_SECRET debe tener al menos 32 bytes/,
    );
    assert.throws(
      () => loader.load({ APP_ACTIV: 'dev', CORS_ORIGINS: '*' }),
      /CORS_ORIGINS debe contener orígenes HTTP/,
    );
  });
});

test('producción acepta configuración inyectada por el despliegue sin archivo local', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ferro-prod-env-test-'));
  try {
    const configuration = new EnvironmentLoader(directory).load({
      APP_ACTIV: 'prod',
      HOST: '0.0.0.0',
      PORT: '3200',
      DATABASE_URL: 'postgresql://db:5432/ferro',
      JWT_SECRET: 'production-only-test-secret-at-least-32-bytes',
      CORS_ORIGINS: 'https://ferro.example.test',
    });
    assert.equal(configuration.environment, 'prod');
    assert.equal(configuration.port, 3200);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
