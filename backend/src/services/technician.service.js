import { AppError } from '../utils/app-error.js';
import { createTechnicianRepository } from '../repositories/technician.repository.js';
import {
  updateTechnicianLocationSchema,
  timeRangeQuerySchema,
  listAssignmentQuerySchema,
  updateAssignmentStatusSchema,
  workResultSchema,
  createDiagnosisSchema,
  materialUsageSchema,
  extensionRequestSchema,
  assignmentIdParamSchema,
} from '../validators/technician.validator.js';

export function createTechnicianService({
  technicianRepository = createTechnicianRepository,
} = {}) {
  return {
    // #20 Technician Dashboard
    async getDashboard(technicianId) {
      const repo = technicianRepository();
      return repo.getDashboardSummary(technicianId);
    },

    // Xem trạng thái vị trí hiện tại
    async getLocation(userId) {
      const repo = technicianRepository();
      return repo.getLocation(userId);
    },

    // Cập nhật vị trí GPS (#21)
    async updateLocation(userId, input) {
      const parsed = updateTechnicianLocationSchema.safeParse(input);
      if (!parsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Tọa độ vị trí không hợp lệ.',
          parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }))
        );
      }
      const repo = technicianRepository();
      return repo.updateLocation(userId, parsed.data);
    },

    // #21 Danh sách ca làm việc (Shifts)
    async listMyShifts(technicianId, query = {}) {
      const parsed = timeRangeQuerySchema.safeParse(query);
      if (!parsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Tham số khoảng thời gian không hợp lệ.',
          parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }))
        );
      }
      const repo = technicianRepository();
      return repo.listMyShifts(technicianId, parsed.data);
    },

    // #21 Lấy danh sách nhiệm vụ phân công của KTV (Schedule & Job List)
    async listMyAssignments(technicianId, query = {}) {
      const parsed = listAssignmentQuerySchema.safeParse(query);
      if (!parsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Tham số lọc danh sách công việc không hợp lệ.',
          parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }))
        );
      }
      const repo = technicianRepository();
      return repo.listMyAssignments(technicianId, parsed.data);
    },

    // #22 Chi tiết công việc sửa chữa (Repair Order Detail)
    async getAssignmentDetail(technicianId, assignmentId) {
      const idParsed = assignmentIdParamSchema.safeParse({ id: assignmentId });
      if (!idParsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'ID phân công không hợp lệ.');
      }

      const repo = technicianRepository();
      const detail = await repo.findAssignmentDetail(idParsed.data.id, technicianId);
      if (!detail) {
        throw new AppError(404, 'ASSIGNMENT_NOT_FOUND', 'Không tìm thấy công việc được phân công.');
      }
      return detail;
    },

    // #22 KTV cập nhật tiến độ công việc (Nhận việc / Bắt đầu làm / Hoàn thành)
    async updateAssignmentStatus(technicianId, assignmentId, input) {
      const idParsed = assignmentIdParamSchema.safeParse({ id: assignmentId });
      if (!idParsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'ID phân công không hợp lệ.');

      const bodyParsed = updateAssignmentStatusSchema.safeParse(input);
      if (!bodyParsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Trạng thái phân công không hợp lệ.',
          bodyParsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }))
        );
      }

      const repo = technicianRepository();
      const updated = await repo.updateAssignmentStatus(idParsed.data.id, technicianId, bodyParsed.data);
      if (!updated) {
        throw new AppError(404, 'ASSIGNMENT_NOT_FOUND', 'Không tìm thấy phân công công việc hoặc bạn không có quyền.');
      }
      return updated;
    },

    // #22 KTV lập biên bản chẩn đoán kỹ thuật (UC 42-46)
    async recordDiagnosis(technicianId, input) {
      const parsed = createDiagnosisSchema.safeParse(input);
      if (!parsed.success || !parsed.data.visit_id) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Dữ liệu chẩn đoán không hợp lệ.',
          parsed.success ? [{ field: 'visit_id', message: 'Thiếu visit_id.' }] : parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }))
        );
      }

      const repo = technicianRepository();
      const isAssigned = await repo.isAssignedToVisit(parsed.data.visit_id, technicianId);
      if (!isAssigned) {
        throw new AppError(403, 'FORBIDDEN', 'Bạn không được phân công lượt kiểm tra này.');
      }

      return repo.insertDiagnosis({
        recorded_by: technicianId,
        visit_id: parsed.data.visit_id,
        symptoms: parsed.data.symptoms,
        findings: parsed.data.findings,
        repair_recommendation: parsed.data.repair_recommendation,
      });
    },

    // #22 Danh mục vật tư (Materials) để KTV chọn khi ghi nhận sử dụng
    async listMaterials() {
      const repo = technicianRepository();
      return repo.listMaterials();
    },

    // #22 Ghi nhận vật tư đã sử dụng cho visit (UC 58-65)
    async recordMaterialUsage(technicianId, visitId, input) {
      const idParsed = assignmentIdParamSchema.safeParse({ id: visitId });
      if (!idParsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'ID lượt sửa chữa không hợp lệ.');
      }

      const bodyParsed = materialUsageSchema.safeParse(input);
      if (!bodyParsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Dữ liệu sử dụng vật tư không hợp lệ.',
          bodyParsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }))
        );
      }

      const repo = technicianRepository();
      const isAssigned = await repo.isAssignedToVisit(idParsed.data.id, technicianId);
      if (!isAssigned) {
        throw new AppError(403, 'FORBIDDEN', 'Bạn không được phân công lượt sửa chữa này.');
      }

      if (typeof repo.findMaterialById === 'function') {
        const material = await repo.findMaterialById(bodyParsed.data.material_id);
        if (!material) {
          throw new AppError(404, 'MATERIAL_NOT_FOUND', 'Không tìm thấy vật tư hoặc vật tư đã ngừng sử dụng.');
        }
      }

      return repo.insertMaterialUsage({
        recorded_by: technicianId,
        visit_id: idParsed.data.id,
        material_id: bodyParsed.data.material_id,
        used_quantity: bodyParsed.data.used_quantity,
        notes: bodyParsed.data.notes ?? null,
      });
    },

    // #22 Cập nhật kết quả công việc, kiểm thử, bàn giao (UC 66-75)
    async updateVisitWorkResult(technicianId, visitId, input) {
      const idParsed = assignmentIdParamSchema.safeParse({ id: visitId });
      if (!idParsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'ID lượt sửa chữa không hợp lệ.');
      }

      const bodyParsed = workResultSchema.safeParse(input);
      if (!bodyParsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Dữ liệu kết quả sửa chữa không hợp lệ.',
          bodyParsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }))
        );
      }

      const repo = technicianRepository();
      const isAssigned = await repo.isAssignedToVisit(idParsed.data.id, technicianId);
      if (!isAssigned) {
        throw new AppError(403, 'FORBIDDEN', 'Bạn không được phân công lượt sửa chữa này.');
      }

      const updated = await repo.updateVisitWorkResult(idParsed.data.id, bodyParsed.data);
      if (!updated) {
        throw new AppError(404, 'VISIT_NOT_FOUND', 'Không tìm thấy lượt sửa chữa.');
      }
      return updated;
    },

    // #22 Yêu cầu gia hạn thời gian sửa chữa
    async requestVisitExtension(technicianId, visitId, input) {
      const idParsed = assignmentIdParamSchema.safeParse({ id: visitId });
      if (!idParsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'ID lượt sửa chữa không hợp lệ.');
      }

      const bodyParsed = extensionRequestSchema.safeParse(input);
      if (!bodyParsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Dữ liệu xin gia hạn không hợp lệ.',
          bodyParsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }))
        );
      }

      const repo = technicianRepository();
      const isAssigned = await repo.isAssignedToVisit(idParsed.data.id, technicianId);
      if (!isAssigned) {
        throw new AppError(403, 'FORBIDDEN', 'Bạn không được phân công lượt sửa chữa này.');
      }

      const updated = await repo.requestVisitExtension(idParsed.data.id, technicianId, bodyParsed.data);
      if (!updated) {
        throw new AppError(404, 'VISIT_NOT_FOUND', 'Không tìm thấy lượt sửa chữa.');
      }
      return updated;
    },
  };
}
