import { createTechnicianSpecialtyRepository } from '../repositories/technician-specialty.repository.js';
import { withTransaction } from '../repositories/transaction.js';
import {
  ResourceNotFoundException,
  BusinessRuleException,
  BadRequestException,
} from '../common/exceptions/index.js';

export function formatSpecialty(s) {
  const cat = s.category || {};
  return {
    category_id: String(s.category_id),
    category_name: cat.category_name || s.category_name || '',
    description: cat.description !== undefined ? cat.description : (s.description || null),
    is_active: cat.is_active !== undefined ? Boolean(cat.is_active) : Boolean(s.is_active),
    maintained_by: String(s.maintained_by),
    created_at: s.created_at instanceof Date ? s.created_at.toISOString() : String(s.created_at),
    updated_at: s.updated_at instanceof Date ? s.updated_at.toISOString() : String(s.updated_at),
  };
}

export function createTechnicianSpecialtyService(
  repository = createTechnicianSpecialtyRepository(),
  transactionRunner = withTransaction,
) {
  return {
    /**
     * Lấy danh sách chuyên môn hiện tại của kỹ thuật viên.
     */
    async getSpecialties(technicianId) {
      if (!technicianId || isNaN(Number(technicianId))) {
        throw new BadRequestException('ID kỹ thuật viên không hợp lệ.');
      }

      const account = await repository.findTechnicianAccount(Number(technicianId));
      if (!account) {
        throw new ResourceNotFoundException('Kỹ thuật viên', technicianId);
      }

      const roleCode = account.role?.role_code;
      if (roleCode !== 'TECHNICIAN') {
        throw new BusinessRuleException(
          `Tài khoản ID '${technicianId}' mang vai trò '${roleCode}', không phải là thợ kỹ thuật (TECHNICIAN).`,
          'INVALID_TECHNICIAN_ROLE',
        );
      }

      const specialties = await repository.findSpecialtiesByTechnicianId(Number(technicianId));

      return {
        technician_id: String(technicianId),
        specialties: specialties.map(formatSpecialty),
      };
    },

    /**
     * Thay thế toàn bộ danh sách chuyên môn của thợ trong Database Transaction.
     * Quy tắc:
     * - Thợ phải có role TECHNICIAN, tài khoản ACTIVE.
     * - Danh mục gán mới phải tồn tại và đang bật (is_active === true).
     * - category_ids: [] nghĩa là gỡ bỏ toàn bộ chuyên môn.
     * - maintained_by lấy từ ADMIN đang đăng nhập.
     * - Lỗi giữa chừng tự động ROLLBACK toàn bộ.
     */
    async setSpecialties(technicianId, categoryIds, maintainedBy) {
      if (!technicianId || isNaN(Number(technicianId))) {
        throw new BadRequestException('ID kỹ thuật viên không hợp lệ.');
      }
      if (!Array.isArray(categoryIds)) {
        throw new BadRequestException('Trường category_ids phải là một danh sách mảng (Array).');
      }
      if (!maintainedBy) {
        throw new BadRequestException('Thông tin người quản trị cập nhật (maintained_by) không hợp lệ.');
      }

      // 1. Kiểm tra tài khoản thợ
      const account = await repository.findTechnicianAccount(Number(technicianId));
      if (!account) {
        throw new ResourceNotFoundException('Kỹ thuật viên', technicianId);
      }

      const roleCode = account.role?.role_code;
      if (roleCode !== 'TECHNICIAN') {
        throw new BusinessRuleException(
          `Tài khoản ID '${technicianId}' mang vai trò '${roleCode}', không phải là thợ kỹ thuật (TECHNICIAN).`,
          'INVALID_TECHNICIAN_ROLE',
        );
      }

      if (account.account_status !== 'ACTIVE') {
        throw new BusinessRuleException(
          `Tài khoản kỹ thuật viên đang ở trạng thái '${account.account_status}', chỉ tài khoản ACTIVE mới được gán chuyên môn.`,
          'TECHNICIAN_NOT_ACTIVE',
        );
      }

      // Chuẩn hóa và loại bỏ trùng lặp trong mảng categoryIds
      const uniqueCategoryIds = [...new Set(categoryIds.map((id) => Number(id)).filter((id) => !isNaN(id)))];

      // 2. Kiểm tra danh mục gán mới nếu có
      if (uniqueCategoryIds.length > 0) {
        const foundCategories = await repository.findCategoriesByIds(uniqueCategoryIds);

        // Kiểm tra xem có ID nào không tồn tại không
        const foundMap = new Map(foundCategories.map((c) => [Number(c.category_id), c]));
        const missingIds = uniqueCategoryIds.filter((cid) => !foundMap.has(cid));
        if (missingIds.length > 0) {
          throw new ResourceNotFoundException('Danh mục dịch vụ', missingIds.join(', '));
        }

        // Kiểm tra quy tắc: Danh mục gán mới phải đang bật (is_active = true)
        const inactiveCategories = foundCategories.filter((c) => !c.is_active);
        if (inactiveCategories.length > 0) {
          const names = inactiveCategories.map((c) => `'${c.category_name}'`).join(', ');
          throw new BusinessRuleException(
            `Không thể gán chuyên môn thuộc danh mục đang bị vô hiệu hóa (${names}). Vui lòng kích hoạt danh mục trước.`,
            'CATEGORY_INACTIVE',
          );
        }
      }

      // 3. Thực thi thay thế trong Database Transaction (ACID)
      const updatedSpecialties = await transactionRunner(async (tx) => {
        return repository.replaceSpecialties(
          Number(technicianId),
          uniqueCategoryIds,
          Number(maintainedBy),
          tx,
        );
      });

      return {
        technician_id: String(technicianId),
        specialties: updatedSpecialties.map(formatSpecialty),
      };
    },
  };
}

