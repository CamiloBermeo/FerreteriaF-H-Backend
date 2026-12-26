import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  LoginIdentity,
  LookupSession,
  RegisterCustomer,
} from '../dist/features/identity/application/authentication-use-cases.js';
import { Argon2PasswordHasher } from '../dist/features/identity/infrastructure/argon2-password-hasher.js';
import { JwtSessionToken } from '../dist/features/identity/infrastructure/jwt-session-token.js';
import { PrismaIdentityRepository } from '../dist/features/identity/infrastructure/prisma-identity-repository.js';
import { AuthController } from '../dist/features/identity/presentation/auth-controller.js';
import { IdentityAuthorization } from '../dist/features/identity/presentation/identity-authorization.js';

const customer = {
  id: '18',
  email: 'cliente@example.test',
  name: 'Cliente',
  phone: '3001234567',
  passwordHash: '$argon2id$hash-no-publicar',
  active: true,
  role: 'CLIENTE',
};

const admin = {
  ...customer,
  id: '2',
  email: 'admin@example.test',
  role: 'ADMINISTRADOR',
};

function createRepository() {
  return {
    findAdministratorByEmail: async (email) => email === admin.email ? admin : null,
    findCustomerByEmail: async (email) => email === customer.email ? customer : null,
    findByIdAndRole: async (id, role) =>
      id === customer.id && role === 'CLIENTE' ? customer : id === admin.id && role === 'ADMINISTRADOR' ? admin : null,
    createCustomer: async (input) => ({
      ...customer,
      email: input.email,
      name: input.name,
      phone: input.phone,
      passwordHash: input.passwordHash,
    }),
    createAdministrator: async () => admin,
  };
}

const hasher = {
  hash: async (password) => `argon2id-hash-for-${password}`,
  verify: async (hash, password) => hash === '$argon2id$hash-no-publicar' && password === 'correct-password',
};

const tokenService = {
  issue: async (id, role) => `signed-token-${role}-${id}`,
  verify: async (token) => token === 'signed-token-CLIENTE-18'
    ? { subject: '18', role: 'CLIENTE' }
    : null,
};

const refreshStub = { issue: async () => 'refresco-opaco', revoke: async () => {}, canRefresh: async () => false };

function controller(repository = createRepository()) {
  return new AuthController(
    new RegisterCustomer(repository, hasher),
    new LoginIdentity(repository, hasher, 'ADMINISTRADOR'),
    new LoginIdentity(repository, hasher, 'CLIENTE'),
    new LookupSession(repository, tokenService),
    tokenService,
    { secure: true },
    refreshStub,
  );
}

test('el registro de cliente crea rol CLIENTE, emite cookie HttpOnly y omite el hash', async () => {
  const response = await controller().handle({
    method: 'POST',
    path: '/api/auth/customer/register',
    body: {
      fullName: 'Cliente Nuevo',
      email: 'NUEVO@example.test',
      phone: '3001234567',
      password: 'a-valid-test-password',
    },
  });
  const output = JSON.stringify(response.body);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.role, 'CLIENTE');
  assert.equal(response.body.email, 'nuevo@example.test');
  assert.doesNotMatch(output, /passwordHash|argon2id-hash|signed-token/);
  assert.match(response.headers['set-cookie'][0], /HttpOnly/);
  assert.match(response.headers['set-cookie'][0], /SameSite=Lax/);
  assert.match(response.headers['set-cookie'][0], /Secure/);
});

test('login administrativo devuelve error genérico para correo inexistente y contraseña inválida', async () => {
  const instance = controller();
  for (const email of ['missing@example.test', admin.email]) {
    await assert.rejects(
      instance.handle({
        method: 'POST',
        path: '/api/auth/login',
        body: { email, password: 'wrong-password' },
      }),
      (error) => {
        assert.equal(error.statusCode, 401);
        assert.equal(error.message, 'Correo o contraseña inválidos.');
        return true;
      },
    );
  }
});

test('administrador y cliente existentes inician sesión con su rol correspondiente', async () => {
  const instance = controller();
  const adminResponse = await instance.handle({
    method: 'POST',
    path: '/api/auth/login',
    body: { email: admin.email, password: 'correct-password' },
  });
  const customerResponse = await instance.handle({
    method: 'POST',
    path: '/api/auth/customer/login',
    body: { email: customer.email, password: 'correct-password' },
  });
  assert.equal(adminResponse.body.role, 'ADMINISTRADOR');
  assert.equal(customerResponse.body.role, 'CLIENTE');
  assert.ok(adminResponse.headers['set-cookie'][0].includes('HttpOnly'));
  assert.ok(customerResponse.headers['set-cookie'][0].includes('HttpOnly'));
});

test('la sesión resuelve una cuenta activa sin incluir su hash', async () => {
  const response = await controller().handle({
    method: 'GET',
    path: '/api/auth/session',
    cookies: { ferro_session: 'signed-token-CLIENTE-18' },
  });
  assert.deepEqual(response.body, {
    authenticated: true,
    user: {
      id: '18',
      email: 'cliente@example.test',
      name: 'Cliente',
      phone: '3001234567',
      role: 'CLIENTE',
    },
  });
});

test('correo duplicado devuelve conflicto y no registra administradores públicamente', async () => {
  await assert.rejects(
    controller().handle({
      method: 'POST',
      path: '/api/auth/customer/register',
      body: {
        fullName: 'Duplicado',
        email: customer.email,
        phone: '3001234567',
        password: 'a-valid-test-password',
      },
    }),
    (error) => error.statusCode === 409,
  );
  await assert.rejects(
    controller().handle({
      method: 'POST',
      path: '/api/auth/admin/register',
      body: { email: 'admin-new@example.test', password: 'password' },
    }),
    (error) => error.statusCode === 404,
  );
});

test('el controlador valida cuerpo, correo y contraseña', async () => {
  const instance = controller();
  for (const body of [null, [], { email: 'not-an-email', password: 'pass' }, { email: 'a@b.test', password: '' }]) {
    await assert.rejects(
      instance.handle({ method: 'POST', path: '/api/auth/customer/login', body }),
      (error) => error.statusCode === 400 && error.code === 'VALIDATION_ERROR',
    );
  }
});

test('logout borra cookies de sesión y CSRF', async () => {
  const response = await controller().handle({
    method: 'POST',
    path: '/api/auth/logout',
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['set-cookie'].length, 3);
  assert.match(response.headers['set-cookie'][0], /HttpOnly; Max-Age=0/);
  assert.match(response.headers['set-cookie'][1], /Max-Age=0/);
});

test('autorización rechaza rol y titular ajenos', () => {
  assert.throws(
    () => IdentityAuthorization.requireRole(customer, 'ADMINISTRADOR'),
    (error) => error.statusCode === 403,
  );
  assert.throws(
    () => IdentityAuthorization.requireOwner(customer, 'otro-cliente'),
    (error) => error.statusCode === 403,
  );
  assert.equal(IdentityAuthorization.requireOwner(customer, customer.id), customer);
});

test('Argon2id almacena un hash y permite verificar sin conservar la contraseña', async () => {
  const passwordHasher = new Argon2PasswordHasher();
  const hash = await passwordHasher.hash('password-for-unit-test');
  assert.match(hash, /^\$argon2id\$/);
  assert.notEqual(hash, 'password-for-unit-test');
  assert.equal(await passwordHasher.verify(hash, 'password-for-unit-test'), true);
  assert.equal(await passwordHasher.verify(hash, 'another-password'), false);
});

test('JWT acepta una sesión firmada y rechaza una sesión vencida', async () => {
  const sessions = new JwtSessionToken('a-test-secret-longer-than-thirty-two-bytes', 1);
  const token = await sessions.issue('18', 'CLIENTE');
  assert.deepEqual(await sessions.verify(token), { subject: '18', role: 'CLIENTE' });
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal(await sessions.verify(token), null);
});

test('PrismaIdentityRepository usa hashContrasena alineado con el esquema Prisma', async () => {
  let savedData;
  const prisma = {
    administrador: {
      findUnique: async () => ({
        id: 2,
        correo: 'admin@example.test',
        hashContrasena: '$argon2id$hash-ok',
        activo: true,
        nombre: 'Admin',
        telefono: '3001234567',
      }),
      create: async ({ data }) => {
        savedData = data;
        return { id: 3, ...data };
      },
      update: async ({ data }) => ({
        id: 2,
        hashContrasena: '$argon2id$hash-ok',
        activo: true,
        ...data,
      }),
      updateMany: async () => ({ count: 1 }),
    },
    cliente: {
      findUnique: async () => null,
      create: async ({ data }) => {
        savedData = data;
        return { id: 4, ...data };
      },
      update: async ({ data }) => ({
        id: 4,
        hashContrasena: '$argon2id$hash-ok',
        activo: true,
        ...data,
      }),
      updateMany: async () => ({ count: 1 }),
    },
  };
  const repo = new PrismaIdentityRepository(prisma);
  const found = await repo.findAdministratorByEmail('admin@example.test');
  assert.equal(found.passwordHash, '$argon2id$hash-ok');
  await repo.createCustomer({
    name: 'Nuevo',
    email: 'nuevo@example.test',
    phone: '3001112233',
    passwordHash: '$argon2id$cliente',
  });
  assert.equal(savedData.hashContrasena, '$argon2id$cliente');
  assert.equal('contrasenaHash' in savedData, false);
});

test('el registro exige al menos 8 caracteres de contraseña', async () => {
  const body = { fullName: 'Corta', email: 'corta@example.test', phone: '3001234567' };
  const register = (password) => controller().handle({
    method: 'POST', path: '/api/auth/customer/register', body: { ...body, password },
  });
  await assert.rejects(register('1234567'), (error) => error.statusCode === 400);
  assert.equal((await register('12345678')).statusCode, 200);
});
