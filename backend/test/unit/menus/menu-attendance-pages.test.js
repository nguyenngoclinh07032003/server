import test from 'node:test';
import assert from 'node:assert/strict';
import { pagePermission } from '../../../src/modules/menus/menu.policy.js';
import { defaultPermissionsForRole } from '../../../src/shared/constants/permissions.js';

// Sidebar ẩn / hiện các trang chấm công / lương theo ĐÚNG quyền API của trang (menu.policy.js).
const visible = (path, role) => {
  const required = pagePermission(path);
  const granted = new Set(defaultPermissionsForRole(role));
  return Array.isArray(required) ? required.some((code) => granted.has(code)) : granted.has(required);
};

test('menu chấm công: nhân viên thấy bảng công + vi phạm của mình; chỉ quản lý thấy ca làm việc, cấu hình lương', () => {
  for (const role of ['OFFICE_STAFF', 'TECHNICIAN']) {
    assert.equal(visible('/attendance', role), true, `${role} /attendance`);
    assert.equal(visible('/violations', role), true, `${role} /violations`);
    assert.equal(visible('/attendance/shifts', role), false, `${role} /attendance/shifts`);
    assert.equal(visible('/salaries/config', role), false, `${role} /salaries/config`);
  }
  for (const role of ['ADMIN', 'MANAGER']) {
    for (const path of ['/attendance', '/violations', '/attendance/shifts', '/salaries/config'])
      assert.equal(visible(path, role), true, `${role} ${path}`);
  }
  // ADMIN không chấm công nhưng vẫn thấy "Bảng chấm công" (xem toàn công ty).
  assert.equal(defaultPermissionsForRole('ADMIN').includes('attendance.clock.own'), false);
  assert.equal(visible('/attendance?tab=company', 'ADMIN'), true);
});
