import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';
import { hasPermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { vnYmd } from '../../shared/utils/vn-date.js';

// Điều phối các thao tác dịch vụ từ HTTP sang service.
export function createServiceCatalogController(service) {
  // Danh sách dịch vụ công khai (chỉ dịch vụ đang bán).
  const publicList = asyncHandler(async (_req, res) => {
    const result = await service.listPublicServices();
    return success(res, {
      code: 'SERVICE_CATALOG',
      data: result,
    });
  });

  // Chi tiết dịch vụ công khai.
  const publicDetail = asyncHandler(async (req, res) => {
    const result = await service.getPublicServiceDetail(req.params.id);
    return success(res, {
      code: 'SERVICE_DETAIL_RETRIEVED',
      message: 'Đã lấy chi tiết dịch vụ.',
      data: result,
    });
  });

  // Quy trình mẫu của dịch vụ (khách xem trước khi đặt).
  const publicProcedure = asyncHandler(async (req, res) => {
    const result = await service.getPublicProcedure(req.params.id);
    return success(res, {
      code: 'SERVICE_PROCEDURE_RETRIEVED',
      message: 'Đã lấy quy trình dịch vụ.',
      data: result,
    });
  });

  // Người có service.read hoặc service.manage xem bản quản trị (gồm dịch vụ đã ẩn), còn lại xem bản công khai.
  const canViewAll = (req) => hasPermission(req, PERMISSIONS.SERVICE_READ, PERMISSIONS.SERVICE_MANAGE);

  return {
    publicList,
    publicDetail,
    publicProcedure,

    // GET /services — người có quyền xem bản quản trị, còn lại rơi về danh sách công khai.
    list: asyncHandler(async (req, res, next) => {
      if (!canViewAll(req)) return publicList(req, res, next);
      const result = await service.listServices(req.query);
      return success(res, {
        code: 'SERVICES_RETRIEVED',
        message: 'Đã lấy danh sách dịch vụ.',
        data: result,
      });
    }),

    // GET /services/:id — tương tự list: bản quản trị hoặc bản công khai.
    detail: asyncHandler(async (req, res, next) => {
      if (!canViewAll(req)) return publicDetail(req, res, next);
      const result = await service.getServiceDetail(req.params.id);
      return success(res, {
        code: 'SERVICE_DETAIL_RETRIEVED',
        message: 'Đã lấy chi tiết dịch vụ.',
        data: result,
      });
    }),

    // Tạo dịch vụ (có thể kèm ảnh).
    create: asyncHandler(async (req, res) => {
      const result = await service.createService(req.body, { files: req.files, account: req.auth.account });
      return success(res, {
        status: 201,
        code: 'SERVICE_CREATED',
        message: 'Đã tạo dịch vụ.',
        data: result,
      });
    }),

    // Sửa dịch vụ (có thể kèm ảnh mới).
    update: asyncHandler(async (req, res) => {
      const result = await service.updateService(req.params.id, req.body, { files: req.files, account: req.auth.account });
      return success(res, {
        code: 'SERVICE_UPDATED',
        message: 'Đã cập nhật dịch vụ.',
        data: result,
      });
    }),

    // Bật / tắt dịch vụ.
    updateStatus: asyncHandler(async (req, res) => {
      const result = await service.updateServiceStatus(req.params.id, req.body);
      return success(res, {
        code: 'SERVICE_STATUS_UPDATED',
        message: 'Đã cập nhật trạng thái dịch vụ.',
        data: result,
      });
    }),

    // Thêm ảnh vào gallery dịch vụ.
    addImages: asyncHandler(async (req, res) => {
      const result = await service.addServiceImages(req.params.id, req.files, req.auth.account);
      return success(res, { status: 201, code: 'SERVICE_IMAGES_UPLOADED', message: 'Đã tải lên ảnh dịch vụ.', data: result });
    }),

    // Đặt ảnh đại diện / đổi thứ tự ảnh.
    updateImage: asyncHandler(async (req, res) => {
      const result = await service.updateServiceImage(req.params.id, req.params.imageId, req.body);
      return success(res, { code: 'SERVICE_IMAGE_UPDATED', message: 'Đã cập nhật ảnh dịch vụ.', data: result });
    }),

    // Xóa một ảnh khỏi gallery.
    deleteImage: asyncHandler(async (req, res) => {
      const result = await service.deleteServiceImage(req.params.id, req.params.imageId);
      return success(res, { code: 'SERVICE_IMAGE_DELETED', message: 'Đã xóa ảnh dịch vụ.', data: result });
    }),

    // Trả file .xlsx; link ảnh trong file dùng đúng domain người dùng đang gọi API.
    exportExcel: asyncHandler(async (req, res) => {
      const buffer = await service.exportServices({ baseUrl: `${req.protocol}://${req.get('host')}` });
      const date = vnYmd().replaceAll('-', '');
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="services-${date}.xlsx"`);
      res.status(200).send(buffer);
    }),

    // Nhập dịch vụ từ file .xlsx (một file ở trường "file").
    importExcel: asyncHandler(async (req, res) => {
      const result = await service.importServices(req.files?.[0], req.auth.account);
      return success(res, { code: 'SERVICES_IMPORTED', message: 'Đã nhập dịch vụ từ Excel.', data: result });
    }),
  };
}
