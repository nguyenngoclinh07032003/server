import test from 'node:test';
import assert from 'node:assert/strict';
import { createPeriodsViolationsService } from '../../../src/modules/attendance/periods-violations.service.js';
import { createAccountScope } from '../../../src/modules/roles/account-scope.js';
import { defaultPermissionsForRole } from '../../../src/shared/constants/permissions.js';
import { recordingNotifier } from '../../../src/modules/notifications/notifications.notifier.js';

// Ghi vi phạm -> báo nhân viên bị ghi (kèm ngày, mức phạt); ghi bị chặn thì không báo.
function setup() {
  const staff = {
    10: { user_id: '10', role_code: 'OFFICE_STAFF' },
    11: { user_id: '11', role_code: 'MANAGER' },
    12: { user_id: '12', role_code: 'CUSTOMER' },
  };
  const violations = [];
  const repo = {
    findStaff: async (id) => staff[id] ?? null,
    insertViolation: async (row) => { violations.push({ violation_id: String(violations.length + 1), ...row }); return violations.length; },
    listViolations: async () => [],
  };
  const notifier = recordingNotifier();
  const service = createPeriodsViolationsService({
    transaction: (work) => work({}),
    repository: () => repo,
    accountScope: createAccountScope({ permissionsForRole: async (code) => defaultPermissionsForRole(code) }),
    notifier,
  });
  const actor = { userId: '11', roleCode: 'MANAGER', permissions: new Set(defaultPermissionsForRole('MANAGER')) };
  return { service, actor, violations, notifications: notifier.sent };
}

test('ghi vi phạm: báo nhân viên bị ghi kèm ngày + mức phạt; người không chấm công -> 422 và không báo', async () => {
  const f = setup();
  await f.service.createViolation(f.actor, { userId: '10', violationDate: '2026-11-20', fineAmount: 50000, description: 'Đi muộn' });
  assert.equal(f.violations.length, 1);
  assert.deepEqual(f.notifications.map((n) => [n.type, n.userIds]), [['VIOLATION_RECORDED', ['10']]]);
  assert.match(f.notifications[0].body, /20\/11\/2026/);
  assert.match(f.notifications[0].body, /50\.000đ/);

  await assert.rejects(f.service.createViolation(f.actor, { userId: '12', violationDate: '2026-11-20', fineAmount: 0 }),
    { code: 'VIOLATION_NOT_APPLICABLE' });
  assert.equal(f.notifications.length, 1, 'ghi lỗi thì không gửi thông báo');
});
