import { asyncHandler } from '../utils/async-handler.js';
import { success } from '../utils/response.js';

export function createServiceRequestController(service) {
  return {
    // #1 Public Service List (Guest Access & Customer)
    listServices: asyncHandler(async (_req, res) => {
      const result = await service.listServices();
      return success(res, {
        code: 'SERVICE_CATALOG',
        data: { items: result },
      });
    }),

    // #23 Customer Dashboard
    getDashboard: asyncHandler(async (req, res) => {
      const result = await service.getCustomerDashboard(req.auth.account.user_id);
      return success(res, {
        code: 'CUSTOMER_DASHBOARD',
        data: { dashboard: result },
      });
    }),

    // #24 Submit Service Request
    createRequest: asyncHandler(async (req, res) => {
      const result = await service.createRequest(req.auth.account.user_id, req.body);
      return success(res, {
        status: 201,
        code: 'REQUEST_CREATED',
        message: 'Tạo yêu cầu sửa chữa thành công.',
        data: { request: result },
      });
    }),

    // #24 List My Requests
    listMyRequests: asyncHandler(async (req, res) => {
      const result = await service.listMyRequests(req.auth.account.user_id, req.query);
      return success(res, {
        code: 'REQUEST_LIST',
        data: result,
      });
    }),

    // #24 Request Detail
    getMyRequestDetail: asyncHandler(async (req, res) => {
      const result = await service.getMyRequestDetail(req.auth.account.user_id, req.params.id);
      return success(res, {
        code: 'REQUEST_DETAIL',
        data: { request: result },
      });
    }),

    // #24 Cancel Request
    cancelMyRequest: asyncHandler(async (req, res) => {
      const result = await service.cancelMyRequest(req.auth.account.user_id, req.params.id, req.body);
      return success(res, {
        code: 'REQUEST_CANCELLED',
        message: 'Hủy yêu cầu sửa chữa thành công.',
        data: {
          request: result,
        },
      });
    }),

    // #25 List Quotations
    listMyQuotations: asyncHandler(async (req, res) => {
      const result = await service.listMyQuotations(req.auth.account.user_id);
      return success(res, {
        code: 'QUOTATION_LIST',
        data: { items: result },
      });
    }),

    // #25 Approve / Reject Quotation
    decideQuotation: asyncHandler(async (req, res) => {
      const result = await service.decideQuotation(req.auth.account.user_id, req.params.id, req.body);
      return success(res, {
        code: 'QUOTATION_DECISION_RECORDED',
        message: 'Đã ghi nhận phản hồi báo giá của quý khách.',
        data: {
          quotation: result,
        },
      });
    }),

    // #26 Service History
    listMyServiceHistory: asyncHandler(async (req, res) => {
      const result = await service.listMyServiceHistory(req.auth.account.user_id, req.query);
      return success(res, {
        code: 'SERVICE_HISTORY_LIST',
        data: result,
      });
    }),
  };
}
