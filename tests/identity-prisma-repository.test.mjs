import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrismaIdentityRepository } from '../dist/features/identity/infrastructure/prisma-identity-repository.js';
import { IdentityEmailConflictError } from '../dist/features/identity/application/identity-repository.js';

const fila = { id: 7, correo: 'a@example.test', hashContrasena: 'h', activo: true, nombre: 'Ana', telefono: '300' };

function crearDelegado(sobrescrituras = {}) {
  const llamadas = [];
  const delegado = {
    findUnique: async (a) => { llamadas.push(['findUnique', a]); return fila; },
    create: async (a) => { llamadas.push(['create', a]); return fila; },
    update: async (a) => { llamadas.push(['update', a]); return fila; },
    updateMany: async (a) => { llamadas.push(['updateMany', a]); return { count: 1 }; },
    ...sobrescrituras,
  };
  return { delegado, llamadas };
}

function repo(admin = {}, cliente = {}) {
  const a = crearDelegado(admin);
  const c = crearDelegado(cliente);
  return { repo: new PrismaIdentityRepository({ administrador: a.delegado, cliente: c.delegado }), a, c };
}

const p2002 = () => Object.assign(new Error('dup'), { code: 'P2002' });

test('búsquedas por correo mapean la fila y devuelven null si no existe', async () => {
  const { repo: r } = repo();
  const cuenta = await r.findAdministratorByEmail('a@example.test');
  assert.equal(cuenta.role, 'ADMINISTRADOR');
  assert.equal(cuenta.id, '7');
  assert.equal((await r.findCustomerByEmail('a@example.test')).role, 'CLIENTE');
  const { repo: vacio } = repo({ findUnique: async () => null }, { findUnique: async () => null });
  assert.equal(await vacio.findAdministratorByEmail('x@example.test'), null);
  assert.equal(await vacio.findCustomerByEmail('x@example.test'), null);
});

test('findByIdAndRole valida ids y elige delegado por rol', async () => {
  const { repo: r, a, c } = repo();
  assert.equal(await r.findByIdAndRole('abc', 'CLIENTE'), null);
  assert.equal(await r.findByIdAndRole('0', 'CLIENTE'), null);
  assert.equal(await r.findByIdAndRole('99999999999999999999', 'CLIENTE'), null);
  assert.ok(await r.findByIdAndRole('7', 'ADMINISTRADOR'));
  assert.ok(await r.findByIdAndRole('7', 'CLIENTE'));
  assert.equal(a.llamadas.length, 1);
  assert.equal(c.llamadas.length, 1);
  const { repo: vacio } = repo({}, { findUnique: async () => null });
  assert.equal(await vacio.findByIdAndRole('7', 'CLIENTE'), null);
});

test('crear cliente y administrador traduce P2002 y relanza otros errores', async () => {
  const { repo: r, c, a } = repo();
  const cli = await r.createCustomer({ name: 'Ana', email: 'a@example.test', phone: '300', passwordHash: 'h' });
  assert.equal(cli.role, 'CLIENTE');
  assert.equal(c.llamadas[0][1].data.activo, true);
  const adm = await r.createAdministrator({ name: 'Ana', email: 'a@example.test', passwordHash: 'h' });
  assert.equal(adm.role, 'ADMINISTRADOR');
  assert.equal(a.llamadas[0][1].data.hashContrasena, 'h');

  const { repo: dup } = repo({ create: async () => { throw p2002(); } }, { create: async () => { throw p2002(); } });
  await assert.rejects(() => dup.createCustomer({ name: 'a', email: 'e', phone: 'p', passwordHash: 'h' }), IdentityEmailConflictError);
  await assert.rejects(() => dup.createAdministrator({ name: 'a', email: 'e', passwordHash: 'h' }), IdentityEmailConflictError);
  const { repo: roto } = repo({ create: async () => { throw new Error('boom'); } }, { create: async () => { throw 'texto'; } });
  await assert.rejects(() => roto.createCustomer({ name: 'a', email: 'e', phone: 'p', passwordHash: 'h' }), (e) => e === 'texto');
  await assert.rejects(() => roto.createAdministrator({ name: 'a', email: 'e', passwordHash: 'h' }), /boom/);
});

test('actualizar perfiles cubre id inválido, inexistente, éxito y conflicto', async () => {
  const entrada = { name: 'N', email: 'n@example.test', phone: '1' };
  const { repo: r, a, c } = repo();
  assert.equal(await r.updateCustomerProfile('x', entrada), null);
  assert.equal(await r.updateAdministratorProfile('x', entrada), null);
  assert.equal((await r.updateCustomerProfile('7', entrada)).role, 'CLIENTE');
  assert.equal((await r.updateAdministratorProfile('7', { ...entrada, phone: null })).role, 'ADMINISTRADOR');
  assert.equal(c.llamadas.at(-1)[0], 'update');
  assert.equal(a.llamadas.at(-1)[1].data.telefono, null);

  const { repo: sin } = repo({ findUnique: async () => null }, { findUnique: async () => null });
  assert.equal(await sin.updateCustomerProfile('7', entrada), null);
  assert.equal(await sin.updateAdministratorProfile('7', entrada), null);

  const { repo: dup } = repo({ update: async () => { throw p2002(); } }, { update: async () => { throw p2002(); } });
  await assert.rejects(() => dup.updateCustomerProfile('7', entrada), IdentityEmailConflictError);
  await assert.rejects(() => dup.updateAdministratorProfile('7', entrada), IdentityEmailConflictError);
  const { repo: roto } = repo({ update: async () => { throw new Error('boom'); } }, { update: async () => { throw new Error('boom'); } });
  await assert.rejects(() => roto.updateCustomerProfile('7', entrada), /boom/);
  await assert.rejects(() => roto.updateAdministratorProfile('7', entrada), /boom/);
});

test('updateAdministratorPassword devuelve false con id inválido o sin filas', async () => {
  const { repo: r } = repo();
  assert.equal(await r.updateAdministratorPassword('x', 'h'), false);
  assert.equal(await r.updateAdministratorPassword('7', 'h'), true);
  const { repo: cero } = repo({ updateMany: async () => ({ count: 0 }) });
  assert.equal(await cero.updateAdministratorPassword('7', 'h'), false);
});

test('toAccount rechaza filas inválidas y normaliza nombre/teléfono ausentes', async () => {
  const mala = (v) => repo({ findUnique: async () => v }).repo.findAdministratorByEmail('e');
  await assert.rejects(() => mala('texto'), /inválida/);
  await assert.rejects(() => mala({ id: 1, correo: 'e', hashContrasena: 'h' }), /inválida/);
  await assert.rejects(() => mala({ id: {}, correo: 'e', hashContrasena: 'h', activo: true }), /inválida/);
  const c = await mala({ id: 'u1', correo: 'e', hashContrasena: 'h', activo: false });
  assert.equal(c.name, null);
  assert.equal(c.phone, null);
  assert.equal(c.id, 'u1');
});
