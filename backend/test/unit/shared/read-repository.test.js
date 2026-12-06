import test from 'node:test';
import assert from 'node:assert/strict';
import createReadRepository from '../../../src/db/read.repository.js';
import { UserAccountModel, RolePermissionModel, UserLocationStateModel } from '../../../src/db/models/index.js';

function stub(table, observe) {
  return { options: {}, models: { [table]: {
    async findOne(options) { observe(options); return null; },
    async findAll(options) { observe(options); return []; },
  } } };
}
test('generic account read hides credentials and treats filters as values', async () => {
  let options;
  const repo = createReadRepository(UserAccountModel, stub('user_account', value => { options = value; }));
  assert.equal(await repo.findById('123'), null);
  assert.ok(!options.attributes.includes('password_hash'));
  assert.deepEqual(options.where, { user_id: '123' });
  await assert.rejects(repo.findAll({ where: { password_hash: 'x' } }), TypeError);
  await assert.rejects(repo.findAll({ where: { username: { '$ne': null } } }), TypeError);
  await assert.rejects(repo.findAll({ limit: 101 }), RangeError);
  await repo.findAll({ where: { username: "' OR 1=1 --" } });
  assert.equal(options.where.username, "' OR 1=1 --");
});
test('composite key requires both columns and location reads hide coordinates', async () => {
  let options;
  const repo = createReadRepository(RolePermissionModel, stub('role_permission', value => { options = value; }));
  await assert.rejects(repo.findById({ role_id: '1' }), TypeError);
  await repo.findById({ role_id: '1', permission_id: '2' });
  assert.deepEqual(options.where, { role_id: '1', permission_id: '2' });
  await createReadRepository(UserLocationStateModel, stub('user_location_state', value => { options = value; })).findById('1');
  assert.ok(!options.attributes.includes('latitude'));
});
