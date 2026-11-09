import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// Điều phối đọc/gán chuyên môn thợ từ HTTP sang service; maintained_by lấy từ ADMIN đang đăng nhập.
export function createTechnicianSpecialtyController(service) {
  return {
    list: asyncHandler(async (req, res) => {
      const result = await service.getSpecialties(req.params.user_id);
      return success(res, { code: 'SPECIALTIES_RETRIEVED', message: 'Technician specialties retrieved.', data: result });
    }),

    listForService: asyncHandler(async (req, res) => {
      const result = await service.listTechniciansForService(req.params.id);
      return success(res, { code: 'SERVICE_TECHNICIANS_RETRIEVED', message: 'Technicians for the service retrieved.', data: result });
    }),

    replace: asyncHandler(async (req, res) => {
      const result = await service.replaceSpecialties(req.auth.account.user_id, req.params.user_id, req.body);
      return success(res, { code: 'SPECIALTIES_UPDATED', message: 'Technician specialties updated.', data: result });
    }),
  };
}
