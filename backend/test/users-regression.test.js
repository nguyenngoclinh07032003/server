import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { Transaction } from 'sequelize';
import { createUsersRoutes } from '../src/routes/users.routes.js';
import { createUsersService } from '../src/services/users.service.js';
import { errorHandler, notFound } from '../src/middlewares/error-handler.js';
import { verifyPassword } from '../src/utils/password.js';

function fixture() {
  const roles = [{ role_id: '1', role_code: 'ADMIN' }, { role_id: '2', role_code: 'TECHNICIAN' }];
  let accounts = [{ user_id: '1', role_id: '1', account_status: 'ACTIVE', username: 'admin' },
    { user_id: '2', role_id: '2', account_status: 'ACTIVE', username: 'tech' }];
  let profiles = [{ user_id: '1', full_name: 'Admin' }, { user_id: '2', full_name: 'Tech', address: 'Before' }];
  let failProfile = false;
  let failRedis = false;
  const revocations = [];
  const lockCalls = [];
  let sequence = 2;
  const transaction = {};
  const row = source => source ? { ...source,
    role: roles.find(role => role.role_id === String(source.role_id)),
    profile: profiles.find(profile => profile.user_id === source.user_id),
    update: async (changes, options) => { assert.equal(options.transaction, transaction); Object.assign(source, changes); },
  } : null;
  const models = {
    position: {},
    role: {
      findOne: async options => {
        if (options.lock) lockCalls.push(options.lock);
        return roles.find(role => role.role_code === options.where.role_code);
      },
      findByPk: async id => roles.find(role => role.role_id === String(id)),
    },
    user_account: {
      findByPk: async id => row(accounts.find(account => account.user_id === String(id))),
      count: async () => accounts.filter(account => account.role_id === '1' && account.account_status === 'ACTIVE').length,
      create: async (data, options) => {
        assert.equal(options.transaction, transaction);
        const account = { ...data, user_id: String(++sequence) }; accounts.push(account); return row(account);
      },
    },
    user_information: {
      create: async (data, options) => {
        assert.equal(options.transaction, transaction);
        if (failProfile) throw Error('profile insert failed');
        profiles.push(data);
      },
      update: async (data, options) => {
        assert.equal(options.transaction, transaction);
        const profile = profiles.find(value => value.user_id === String(options.where.user_id));
        if (!profile) return [0]; Object.assign(profile, data); return [1];
      },
    },
  };
  const database = { transaction: async work => {
    const saved = structuredClone({ accounts, profiles });
    try { const result = await work(transaction); return result; }
    catch (error) { accounts = saved.accounts; profiles = saved.profiles; throw error; }
  } };
  const sessionService = {
    authenticate: async token => {
      const user = row(accounts.find(value => value.user_id === token[0]));
      if (!user || user.account_status !== 'ACTIVE') throw Object.assign(Error(), { status: 401, code: 'UNAUTHENTICATED' });
      return { user_id: user.user_id, role: { role_code: user.role.role_code } };
    },
    logoutAll: async id => { if (failRedis) throw Error('Redis unavailable'); revocations.push(id); return 2; },
  };
  const service = createUsersService({ models, database, sessionService });
  return { models, service, sessionService, lockCalls, revocations,
    accounts: () => accounts, profiles: () => profiles,
    failProfile: () => { failProfile = true; }, failRedis: () => { failRedis = true; },
    secondAdmin: () => { accounts.push({ user_id: '3', role_id: '1', username: 'admin2', account_status: 'ACTIVE' }); },
  };
}

test('password reset hashes password, revokes actual sessions and rolls back on Redis failure', async () => {
  const f = fixture();
  const result = await f.service.resetPassword('1', '2', { password: 'NewPassword123!' });
  assert.equal(result.revokedSessions, 2);
  assert.deepEqual(f.revocations, ['2']);
  const hash = f.accounts()[1].password_hash;
  assert.equal(await verifyPassword('NewPassword123!', hash), true);
  f.failRedis();
  await assert.rejects(f.service.resetPassword('1', '2', { password: 'AnotherPassword!' }));
  assert.equal(f.accounts()[1].password_hash, hash);
  await assert.rejects(f.service.resetPassword('1', '2', { password: 'short' }), { status: 400 });
});

test('last active ADMIN cannot be demoted, locked or deleted; a second ADMIN allows changes', async () => {
  for (const action of [f => f.service.assignRole('1', '1', { roleId: 2 }),
    f => f.service.updateStatus('1', '1', { isActive: false }), f => f.service.deactivate('1', '1')]) {
    const f = fixture();
    await assert.rejects(action(f), { status: 409, code: 'LAST_ADMIN_PROTECTED' });
    assert.ok(f.lockCalls.includes(Transaction.LOCK.NO_KEY_UPDATE));
    assert.equal(f.accounts()[0].account_status, 'ACTIVE');
    assert.equal(f.accounts()[0].role_id, '1');
    assert.deepEqual(f.revocations, []);
    f.secondAdmin();
    await action(f);
    assert.deepEqual(f.revocations, ['1']);
  }
});

test('account creation is rolled back if the profile insert fails', async () => {
  const f = fixture(); f.failProfile();
  await assert.rejects(f.service.create('1', { username: 'newperson', email: 'new@example.test', password: 'NewPassword123!' }));
  assert.equal(f.accounts().length, 2);
  assert.equal(f.profiles().length, 2);
});

test('self profile routes use authenticated ID, prevent privilege edits and require login', async () => {
  const f = fixture();
  const app = express(); app.use(express.json());
  app.use('/users', createUsersRoutes(f.sessionService, { models: f.models, service: f.service }));
  app.use(notFound); app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/users`;
  const headers = { Authorization: 'Bearer ' + '2'.repeat(64), 'Content-Type': 'application/json' };
  try {
    assert.equal((await fetch(base + '/me')).status, 401);
    const me = await fetch(base + '/me', { headers });
    assert.equal(me.status, 200); assert.equal((await me.json()).id, 2);
    const updated = await fetch(base + '/me', { method: 'PATCH', headers,
      body: JSON.stringify({ profile: { phone: '0900000001', avatarUrl: 'avatars/me.png', address: 'After' } }) });
    assert.equal(updated.status, 200);
    const body = await updated.json();
    assert.equal(body.profile.address, 'After'); assert.equal(body.profile.avatarUrl, 'avatars/me.png');
    assert.equal(f.profiles()[0].full_name, 'Admin');
    assert.equal((await fetch(base + '/me', { method: 'PATCH', headers,
      body: JSON.stringify({ roleId: 1, profile: { address: 'Bad' } }) })).status, 400);
    assert.equal((await fetch(base + '/1', { headers })).status, 403);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('employmentStatus filter requires matching profiles while unfiltered list retains optional profiles', async () => {
  const f = fixture(); let options;
  f.models.user_account.findAndCountAll = async input => { options = input; return { count: 0, rows: [] }; };
  const app = express();
  app.use('/users', createUsersRoutes(f.sessionService, { models: f.models, service: f.service }));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/users`;
  const headers = { Authorization: 'Bearer ' + '1'.repeat(64) };
  try {
    assert.equal((await fetch(base + '?employmentStatus=on_leave', { headers })).status, 200);
    assert.equal(options.include[1].required, true);
    assert.equal(options.include[1].where.employment_status, 'on_leave');
    assert.equal((await fetch(base, { headers })).status, 200);
    assert.equal(options.include[1].required, false);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
