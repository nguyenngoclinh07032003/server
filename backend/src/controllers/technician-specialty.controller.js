import { asyncHandler } from '../utils/async-handler.js';
import { success } from '../utils/response.js';

export function createTechnicianSpecialtyController(service) {
  return {
    getSpecialties: asyncHandler(async (req, res) => {
      const result = await service.getSpecialties(req.params.user_id);
      return success(res, {
        code: 'SPECIALTIES_RETRIEVED',
        message: 'Thành công.',
        data: result,
      });
    }),

    updateSpecialties: asyncHandler(async (req, res) => {
      const maintainedBy = req.auth?.account?.user_id || req.auth?.userId;
      const result = await service.setSpecialties(
        req.params.user_id,
        req.body?.category_ids,
        maintainedBy,
      );
      return success(res, {
        code: 'SPECIALTIES_UPDATED',
        message: 'Cập nhật chuyên môn kỹ thuật viên thành công.',
        data: result,
      });
    }),
  };
}

