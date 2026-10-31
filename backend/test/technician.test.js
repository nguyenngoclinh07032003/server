import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createTechnicianService } from '../src/services/technician.service.js';

test('Technician: dashboard, shifts, location, assignment detail, status, diagnosis, materials, work-result & extension', async () => {
  const techToken = 'c'.repeat(64);
  const mockTech = {
    user_id: '50',
    username: 'tech01',
    email: 'tech01@example.com',
    account_status: 'ACTIVE',
    role: {
      role_id: '4',
      role_code: 'TECHNICIAN',
      role_name: 'Technician',
    },
  };

  let mockLocation = null;
  const mockAssignments = [
    {
      assignment_id: '1',
      technician_id: '50',
      visit_id: '10',
      assignment_status: 'ASSIGNED',
      visit_number: 1,
      request_code: 'SR-202610-TEST',
      service_address_snapshot: '123 Đường Cầu Giấy',
    },
  ];
  const mockDiagnoses = [];
  const mockMaterialUsages = [];

  const technicianRepo = {
    getDashboardSummary: async () => ({
      counts: {
        assigned_count: 1,
        in_progress_count: 0,
        completed_count: 5,
        today_jobs_count: 1,
      },
      location: mockLocation,
      today_shifts: [{ shift_id: '1', shift_start: '2026-10-31T08:00:00Z', shift_end: '2026-10-31T17:00:00Z' }],
      upcoming_jobs: mockAssignments,
    }),
    getLocation: async () => mockLocation,
    updateLocation: async (userId, data) => {
      mockLocation = { user_id: userId, ...data };
      return mockLocation;
    },
    listMyShifts: async () => [
      { shift_id: '1', technician_id: '50', shift_start: '2026-10-31T08:00:00Z', shift_end: '2026-10-31T17:00:00Z' },
    ],
    listMyAssignments: async (technicianId) =>
      mockAssignments.filter((a) => a.technician_id === technicianId),
    findAssignmentDetail: async (assignmentId, technicianId) => {
      const found = mockAssignments.find(
        (a) => a.assignment_id === String(assignmentId) && a.technician_id === technicianId
      );
      if (!found) return null;
      return {
        ...found,
        services: [],
        diagnoses: mockDiagnoses,
        materials_used: mockMaterialUsages,
        attachments: [],
      };
    },
    updateAssignmentStatus: async (assignmentId, technicianId, { status, note }) => {
      const item = mockAssignments.find(
        (a) => a.assignment_id === String(assignmentId) && a.technician_id === technicianId
      );
      if (!item) return null;
      item.assignment_status = status;
      item.completion_note = note || null;
      return item;
    },
    isAssignedToVisit: async (visitId, technicianId) =>
      mockAssignments.some((a) => a.visit_id === String(visitId) && a.technician_id === technicianId),
    insertDiagnosis: async (data) => {
      const diag = { diagnosis_id: String(mockDiagnoses.length + 1), ...data };
      mockDiagnoses.push(diag);
      return diag;
    },
    listMaterials: async () => [
      { material_id: '1', material_code: 'MAT-01', material_name: 'Tụ điều hòa 35uF', reference_unit_price: '150000.00' },
    ],
    findMaterialById: async (materialId) =>
      String(materialId) === '1'
        ? { material_id: '1', material_code: 'MAT-01', material_name: 'Tụ điều hòa 35uF', reference_unit_price: '150000.00' }
        : null,
    insertMaterialUsage: async (data) => {
      const usage = { usage_id: String(mockMaterialUsages.length + 1), ...data };
      mockMaterialUsages.push(usage);
      return usage;
    },
    updateVisitWorkResult: async (visitId, data) => ({
      visit_id: String(visitId),
      ...data,
    }),
    requestVisitExtension: async (visitId, technicianId, data) => ({
      visit_id: String(visitId),
      extension_status: 'PENDING',
      extension_requested_by: technicianId,
      ...data,
    }),
  };

  const sessionService = {
    authenticate: async (token) => {
      if (token === techToken) return mockTech;
      throw Object.assign(new Error('Unauthorized'), { status: 401, code: 'UNAUTHORIZED' });
    },
    getProfile: async () => null,
  };

  const technicianService = createTechnicianService({
    technicianRepository: () => technicianRepo,
  });

  const server = createApp({ sessionService, technicianService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const headers = { Authorization: `Bearer ${techToken}`, 'Content-Type': 'application/json' };

  try {
    // 1. #20 Technician Dashboard
    const dashRes = await fetch(`${base}/technician/dashboard`, { headers });
    assert.equal(dashRes.status, 200);
    const dashBody = await dashRes.json();
    assert.equal(dashBody.data.dashboard.counts.assigned_count, 1);

    // 2. #21 Cập nhật vị trí GPS & Xem ca trực
    const locRes = await fetch(`${base}/technician/location`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        latitude: 21.028511,
        longitude: 105.854444,
        accuracy: 10,
        location_sharing_enabled: true,
      }),
    });
    assert.equal(locRes.status, 200);

    const shiftsRes = await fetch(`${base}/technician/shifts`, { headers });
    assert.equal(shiftsRes.status, 200);

    // 3. #22 Xem chi tiết công việc sửa chữa
    const detailRes = await fetch(`${base}/technician/assignments/1`, { headers });
    assert.equal(detailRes.status, 200);
    const detailBody = await detailRes.json();
    assert.equal(detailBody.data.assignment.request_code, 'SR-202610-TEST');

    // 4. #22 Chuyển trạng thái phân công sang IN_PROGRESS
    const updateStatusRes = await fetch(`${base}/technician/assignments/1/status`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ status: 'IN_PROGRESS', note: 'Đang di chuyển tới nhà khách hàng' }),
    });
    assert.equal(updateStatusRes.status, 200);

    // 5. #22 Lập biên bản chẩn đoán kỹ thuật (diagnosis)
    const diagRes = await fetch(`${base}/technician/visits/10/diagnoses`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        symptoms: 'Máy không lên nguồn, đèn nhấp nháy đỏ',
        findings: 'Cháy cầu chì nguồn cấp do chập điện áp',
        repair_recommendation: 'Thay thế cầu chì và kiểm tra bo mạch nguồn',
      }),
    });
    assert.equal(diagRes.status, 201);

    // 6. #22 Xem danh mục vật tư & Ghi nhận vật tư sử dụng
    const matListRes = await fetch(`${base}/technician/materials`, { headers });
    assert.equal(matListRes.status, 200);

    const matUseRes = await fetch(`${base}/technician/visits/10/materials`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        material_id: 1,
        quantity: 2,
        note: 'Thay 2 tụ khởi động',
      }),
    });
    assert.equal(matUseRes.status, 201);

    // 7. #22 Ghi nhận kết quả sửa chữa / kiểm thử / bàn giao
    const workRes = await fetch(`${base}/technician/visits/10/work-result`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        work_performed: 'Đã thay tụ và vệ sinh dàn lạnh',
        testing_result: 'Máy chạy êm, nhiệt độ cửa gió đạt 16 độ C',
        handover_result: 'Khách hàng đã nghiệm thu tại chỗ',
      }),
    });
    assert.equal(workRes.status, 200);

    // 8. #22 Xin gia hạn lịch sửa chữa
    const extRes = await fetch(`${base}/technician/visits/10/extension`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        proposed_end: '2026-10-31T19:00:00Z',
        extension_reason: 'Cần thêm thời gian kiểm tra rò gas đường ống âm tường',
      }),
    });
    assert.equal(extRes.status, 200);
    const extBody = await extRes.json();
    assert.equal(extBody.data.visit.extension_status, 'PENDING');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
