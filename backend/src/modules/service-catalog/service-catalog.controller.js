import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

// Điều phối các thao tác quản trị dịch vụ từ HTTP sang service.
export function createServiceCatalogController(service) {
  return {
    publicList: asyncHandler(async (_req, res) => {
      const result = await service.listPublicServices();
      return success(res, {
        code: 'SERVICE_CATALOG',
        data: result,
      });
    }),

    publicDetail: asyncHandler(async (req, res) => {
      const result = await service.getPublicServiceDetail(req.params.id);
      return success(res, {
        code: 'SERVICE_DETAIL_RETRIEVED',
        message: 'Đã tải thông tin dịch vụ.',
        data: result,
      });
    }),

    list: asyncHandler(async (req, res) => {
      const result = await service.listServices(req.query);
      return success(res, {
        code: 'SERVICES_RETRIEVED',
        message: 'Đã tải danh sách dịch vụ.',
        data: result,
      });
    }),

    detail: asyncHandler(async (req, res) => {
      const result = await service.getServiceDetail(req.params.id);
      return success(res, {
        code: 'SERVICE_DETAIL_RETRIEVED',
        message: 'Đã tải thông tin dịch vụ.',
        data: result,
      });
    }),

    create: asyncHandler(async (req, res) => {
      const result = await service.createService(req.body);
      return success(res, {
        status: 201,
        code: 'SERVICE_CREATED',
        message: 'Đã tạo dịch vụ.',
        data: result,
      });
    }),

    update: asyncHandler(async (req, res) => {
      const result = await service.updateService(req.params.id, req.body);
      return success(res, {
        code: 'SERVICE_UPDATED',
        message: 'Đã cập nhật dịch vụ.',
        data: result,
      });
    }),

    updateStatus: asyncHandler(async (req, res) => {
      const result = await service.updateServiceStatus(req.params.id, req.body);
      return success(res, {
        code: 'SERVICE_STATUS_UPDATED',
        message: 'Đã cập nhật trạng thái dịch vụ.',
        data: result,
      });
    }),
  };
}
