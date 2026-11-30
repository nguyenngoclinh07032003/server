import { Router } from 'express';
import { authenticate } from '../../shared/middlewares/authenticate.js';
import { requireAnyPermission } from '../../shared/middlewares/authorize.js';
import { OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// /office/warranties — sổ thẻ bảo hành điện tử (bảo hành 2 giai đoạn). Cùng quyền với việc văn phòng ở /office/requests.
// GET /?phase=ALL|PENDING|FREE_WARRANTY|MEMBERSHIP_SUPPORT|EXPIRED&search=&page=&limit=
// Tạo đơn khắc phục / kiểm tra từ một thẻ: POST /office/requests/:id/rework (loại đơn tự theo giai đoạn).
export function createOfficeWarrantiesRoutes(service, sessionService) {
  const router = Router();
  router.use(authenticate(sessionService));
  const canWork = requireAnyPermission(...OFFICE_WORK_PERMISSIONS);
  router.get('/', canWork, asyncHandler(async (req, res) =>
    success(res, { code: 'WARRANTIES_RETRIEVED', message: 'Đã lấy danh sách thẻ bảo hành.', data: await service.list(req.query) })));
  return router;
}
