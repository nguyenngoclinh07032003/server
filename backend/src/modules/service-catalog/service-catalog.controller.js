// asyncHandler: bọc handler async tự bắt lỗi; success: trả JSON chuẩn; hasPermission: kiểm tra quyền xem dịch vụ ẩn.
import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';
import { hasPermission } from '../../shared/middlewares/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';

// Điều phối các thao tác dịch vụ từ HTTP sang service.
export function createServiceCatalogController(service) {
  // publicList: dùng cho GET /customer/services (app khách) và fallback khi GET /services không có quyền quản trị.
  const publicList = asyncHandler(async (_req, res) => {
    const result = await service.listPublicServices();
    return success(res, {
      code: 'SERVICE_CATALOG',
      data: result,
    });
  });

  // publicDetail: dùng cho GET /customer/services/:id -> lấy chi tiết dịch vụ đang bật kèm gallery ảnh + điểm đánh giá.
  const publicDetail = asyncHandler(async (req, res) => {
    const result = await service.getPublicServiceDetail(req.params.id);
    return success(res, {
      code: 'SERVICE_DETAIL_RETRIEVED',
      message: 'Service details retrieved.',
      data: result,
    });
  });

  // publicProcedure: dùng cho GET /customer/services/:id/procedure -> lấy các bước quy trình mẫu của dịch vụ.
  const publicProcedure = asyncHandler(async (req, res) => {
    const result = await service.getPublicProcedure(req.params.id);
    return success(res, {
      code: 'SERVICE_PROCEDURE_RETRIEVED',
      message: 'Service procedure retrieved.',
      data: result,
    });
  });

  // Người có service.read hoặc service.manage xem bản quản trị (gồm dịch vụ đã ẩn), còn lại xem bản công khai.
  const canViewAll = (req) => hasPermission(req, PERMISSIONS.SERVICE_READ, PERMISSIONS.SERVICE_MANAGE);

  return {
    publicList,
    publicDetail,
    publicProcedure,

    // list: tự phân nhánh theo canViewAll(req) -> quản trị phân trang theo req.query, khách xem bản công khai.
    list: asyncHandler(async (req, res, next) => {
      if (!canViewAll(req)) return publicList(req, res, next);
      const result = await service.listServices(req.query);
      return success(res, {
        code: 'SERVICES_RETRIEVED',
        message: 'Services retrieved.',
        data: result,
      });
    }),

    // detail: tự phân nhánh xem chi tiết quản trị hay chi tiết công khai theo quyền.
    detail: asyncHandler(async (req, res, next) => {
      if (!canViewAll(req)) return publicDetail(req, res, next);
      const result = await service.getServiceDetail(req.params.id);
      return success(res, {
        code: 'SERVICE_DETAIL_RETRIEVED',
        message: 'Service details retrieved.',
        data: result,
      });
    }),

    // create: tạo dịch vụ mới (kèm req.files nếu gửi multipart và req.auth.account để ghi uploaded_by).
    create: asyncHandler(async (req, res) => {
      const result = await service.createService(req.body, { files: req.files, account: req.auth.account });
      return success(res, {
        status: 201,
        code: 'SERVICE_CREATED',
        message: 'Service created.',
        data: result,
      });
    }),

    // update: cập nhật thông tin dịch vụ và/hoặc thêm ảnh mới vào gallery.
    update: asyncHandler(async (req, res) => {
      const result = await service.updateService(req.params.id, req.body, { files: req.files, account: req.auth.account });
      return success(res, {
        code: 'SERVICE_UPDATED',
        message: 'Service updated.',
        data: result,
      });
    }),

    // updateStatus: bật/tắt is_active của dịch vụ (xóa mềm).
    updateStatus: asyncHandler(async (req, res) => {
      const result = await service.updateServiceStatus(req.params.id, req.body);
      return success(res, {
        code: 'SERVICE_STATUS_UPDATED',
        message: 'Service status updated.',
        data: result,
      });
    }),

    // addImages / updateImage / deleteImage: thêm, sửa thứ tự/ảnh đại diện và xóa ảnh trong gallery dịch vụ.
    addImages: asyncHandler(async (req, res) => {
      const result = await service.addServiceImages(req.params.id, req.files, req.auth.account);
      return success(res, { status: 201, code: 'SERVICE_IMAGES_UPLOADED', message: 'Service images uploaded.', data: result });
    }),

    updateImage: asyncHandler(async (req, res) => {
      const result = await service.updateServiceImage(req.params.id, req.params.imageId, req.body);
      return success(res, { code: 'SERVICE_IMAGE_UPDATED', message: 'Service image updated.', data: result });
    }),

    deleteImage: asyncHandler(async (req, res) => {
      const result = await service.deleteServiceImage(req.params.id, req.params.imageId);
      return success(res, { code: 'SERVICE_IMAGE_DELETED', message: 'Service image deleted.', data: result });
    }),

    // Trả file .xlsx; link ảnh trong file dùng đúng domain người dùng đang gọi API.
    exportExcel: asyncHandler(async (req, res) => {
      const buffer = await service.exportServices({ baseUrl: `${req.protocol}://${req.get('host')}` });
      const date = new Date().toISOString().slice(0, 10).replaceAll('-', '');
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="services-${date}.xlsx"`);
      res.status(200).send(buffer);
    }),

    // importExcel: nhận 1 file .xlsx từ req.files[0], tạo/cập nhật hàng loạt dịch vụ trong 1 transaction.
    importExcel: asyncHandler(async (req, res) => {
      const result = await service.importServices(req.files?.[0], req.auth.account);
      return success(res, { code: 'SERVICES_IMPORTED', message: 'Services imported from Excel.', data: result });
    }),
  };
}
