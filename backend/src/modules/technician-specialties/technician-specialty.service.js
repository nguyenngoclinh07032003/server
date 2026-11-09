import { logger } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { withTransaction } from '../../db/transaction.js';
import { userIdSchema } from '../users/user-query.validator.js';
import { createTechnicianSpecialtyRepository } from './technician-specialty.repository.js';
import { toServiceTechnicians, toTechnicianSpecialties } from './technician-specialty.mapper.js';
import { technicianIdParamSchema, replaceSpecialtiesSchema } from './technician-specialty.validator.js';
import { serviceIdParamSchema } from '../service-catalog/service-catalog.validator.js';

const log = logger.child('TechnicianSpecialty');

function parseTechnicianId(userId) {
  const { user_id: id } = parseOrThrow(technicianIdParamSchema, { user_id: userId }, 'ID tài khoản không hợp lệ.', 'user_id');
  return id;
}

// Tài khoản phải tồn tại và có role TECHNICIAN; requireActive dùng khi gán chuyên môn.
function ensureTechnician(account, { requireActive = false } = {}) {
  if (!account) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy tài khoản.');
  if (account.role_code !== 'TECHNICIAN')
    throw new AppError(400, 'NOT_TECHNICIAN', 'Tài khoản không phải kỹ thuật viên.');
  if (requireActive && account.account_status !== 'ACTIVE')
    throw new AppError(400, 'TECHNICIAN_INACTIVE', 'Tài khoản kỹ thuật viên không hoạt động.');
}

// Đọc/gán chuyên môn thợ theo danh mục dịch vụ (ADMIN).
export function createTechnicianSpecialtyService({
  transaction = withTransaction,
  repository = createTechnicianSpecialtyRepository,
} = {}) {
  return {
      async getSpecialties(userId) {
        const technicianId = parseTechnicianId(userId);
        const specialties = repository();
        ensureTechnician(await specialties.findTechnicianAccount(technicianId));
        const rows = await specialties.listSpecialties(technicianId);
        return toTechnicianSpecialties(technicianId, rows);
      },

      // Thợ làm được dịch vụ: lấy category_id của dịch vụ rồi tìm thợ được nối với danh mục đó trong technician_specialty.
      // Dịch vụ hoặc danh mục đang tắt coi như không tồn tại (giống API dịch vụ công khai).
      async listTechniciansForService(serviceId) {
        const { id } = parseOrThrow(serviceIdParamSchema, { id: serviceId }, 'ID dịch vụ không hợp lệ.', 'id');
        const specialties = repository();
        const service = await specialties.findServiceWithCategory(id);
        if (!service?.is_active || !service.category.is_active)
          throw new AppError(404, 'SERVICE_NOT_FOUND', 'Không tìm thấy dịch vụ.');
        const rows = await specialties.listTechniciansByCategory(service.category_id);
        return toServiceTechnicians(service, rows);
      },

      // Thay thế toàn bộ danh sách trong một transaction: lỗi giữa chừng thì rollback, giữ danh sách cũ.
      // Chỉ danh mục mới gán phải đang bật; liên kết cũ thuộc danh mục đã tắt được giữ nếu vẫn có trong danh sách.
      // Liên kết giữ nguyên không bị ghi lại nên maintained_by/created_at cũ được bảo toàn.
      async replaceSpecialties(actorId, userId, input) {
        const maintainedBy = parseOrThrow(userIdSchema, actorId, 'Vui lòng đăng nhập.', 'actor');
        const technicianId = parseTechnicianId(userId);
        const { category_ids } = parseOrThrow(replaceSpecialtiesSchema, input, 'Dữ liệu chuyên môn không hợp lệ.', 'body');
        const requested = [...new Set(category_ids)];

        const result = await transaction(async (client) => {
          const specialties = repository(client);
          ensureTechnician(await specialties.findTechnicianAccount(technicianId, { forUpdate: true }), { requireActive: true });

          const currentIds = new Set((await specialties.listSpecialties(technicianId)).map((row) => String(row.category_id)));
          const toAdd = requested.filter((id) => !currentIds.has(id));
          const toRemove = [...currentIds].filter((id) => !requested.includes(id));

          if (toAdd.length > 0) {
            const categories = await specialties.findCategoriesForAssignment(toAdd);
            if (categories.length !== toAdd.length)
              throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Không tìm thấy danh mục dịch vụ.');
            if (categories.some((category) => !category.is_active))
              throw new AppError(400, 'CATEGORY_INACTIVE', 'Không thể gán chuyên môn thuộc danh mục đang tắt.');
          }

          await specialties.removeSpecialties(technicianId, toRemove);
          await specialties.addSpecialties(technicianId, toAdd, maintainedBy);
          const rows = await specialties.listSpecialties(technicianId);
          return toTechnicianSpecialties(technicianId, rows);
        });
        log.operation('UPDATE', 'technician_specialty', { technicianId, categoryIds: requested, actor: maintainedBy });
        return result;
      },
    };
}
