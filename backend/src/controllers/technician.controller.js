import { asyncHandler } from '../utils/async-handler.js';
import { success } from '../utils/response.js';

export function createTechnicianController(service) {
  return {
    // #20 Technician Dashboard
    getDashboard: asyncHandler(async (req, res) =>
      success(res, {
        code: 'TECHNICIAN_DASHBOARD',
        data: { dashboard: await service.getDashboard(req.auth.account.user_id) },
      })
    ),

    // #21 Xem trạng thái vị trí GPS hiện tại
    getLocation: asyncHandler(async (req, res) =>
      success(res, {
        code: 'LOCATION_STATE',
        data: { location: await service.getLocation(req.auth.account.user_id) },
      })
    ),

    // #21 Cập nhật vị trí GPS
    updateLocation: asyncHandler(async (req, res) =>
      success(res, {
        code: 'LOCATION_UPDATED',
        message: 'Cập nhật tọa độ vị trí thành công.',
        data: { location: await service.updateLocation(req.auth.account.user_id, req.validated.body) },
      })
    ),

    // #21 Danh sách ca trực (Shifts)
    listMyShifts: asyncHandler(async (req, res) =>
      success(res, {
        code: 'SHIFT_LIST',
        data: { items: await service.listMyShifts(req.auth.account.user_id, req.validated.query) },
      })
    ),

    // #21 Danh sách công việc được phân công (Schedule & Job List)
    listMyAssignments: asyncHandler(async (req, res) =>
      success(res, {
        code: 'ASSIGNMENT_LIST',
        data: { items: await service.listMyAssignments(req.auth.account.user_id, req.validated.query) },
      })
    ),

    // #22 Chi tiết công việc sửa chữa (Repair Order Detail)
    getAssignmentDetail: asyncHandler(async (req, res) =>
      success(res, {
        code: 'ASSIGNMENT_DETAIL',
        data: { assignment: await service.getAssignmentDetail(req.auth.account.user_id, req.params.id) },
      })
    ),

    // #22 Cập nhật trạng thái nhận việc / bắt đầu / hoàn thành
    updateAssignmentStatus: asyncHandler(async (req, res) =>
      success(res, {
        code: 'ASSIGNMENT_STATUS_UPDATED',
        message: 'Cập nhật trạng thái phân công thành công.',
        data: {
          assignment: await service.updateAssignmentStatus(
            req.auth.account.user_id,
            req.params.id,
            req.validated.body
          ),
        },
      })
    ),

    // #22 Ghi nhận chẩn đoán kỹ thuật
    recordDiagnosis: asyncHandler(async (req, res) =>
      success(res, {
        status: 201,
        code: 'DIAGNOSIS_RECORDED',
        message: 'Lưu biên bản chẩn đoán thành công.',
        data: { diagnosis: await service.recordDiagnosis(req.auth.account.user_id, req.validated.body) },
      })
    ),

    recordVisitDiagnosis: asyncHandler(async (req, res) =>
      success(res, {
        status: 201,
        code: 'DIAGNOSIS_RECORDED',
        message: 'Lưu biên bản chẩn đoán thành công.',
        data: {
          diagnosis: await service.recordDiagnosis(req.auth.account.user_id, {
            ...req.validated.body,
            visit_id: String(req.params.id),
          }),
        },
      })
    ),

    // #22 Danh mục vật tư
    listMaterials: asyncHandler(async (_req, res) =>
      success(res, {
        code: 'MATERIAL_LIST',
        data: { items: await service.listMaterials() },
      })
    ),

    // #22 Ghi nhận vật tư đã sử dụng
    recordMaterialUsage: asyncHandler(async (req, res) =>
      success(res, {
        status: 201,
        code: 'MATERIAL_USAGE_RECORDED',
        message: 'Ghi nhận vật tư sử dụng thành công.',
        data: {
          material_usage: await service.recordMaterialUsage(
            req.auth.account.user_id,
            req.params.id,
            req.validated.body
          ),
        },
      })
    ),

    // #22 Cập nhật kết quả thực hiện công việc / kiểm thử / bàn giao
    updateVisitWorkResult: asyncHandler(async (req, res) =>
      success(res, {
        code: 'VISIT_WORK_RESULT_UPDATED',
        message: 'Cập nhật kết quả sửa chữa thành công.',
        data: {
          visit: await service.updateVisitWorkResult(
            req.auth.account.user_id,
            req.params.id,
            req.validated.body
          ),
        },
      })
    ),

    // #22 Yêu cầu gia hạn lịch sửa chữa
    requestVisitExtension: asyncHandler(async (req, res) =>
      success(res, {
        code: 'VISIT_EXTENSION_REQUESTED',
        message: 'Đã gửi yêu cầu gia hạn thời gian sửa chữa.',
        data: {
          visit: await service.requestVisitExtension(
            req.auth.account.user_id,
            req.params.id,
            req.validated.body
          ),
        },
      })
    ),
  };
}
