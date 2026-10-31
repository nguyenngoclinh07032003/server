import { asyncHandler } from '../utils/async-handler.js';
import { success } from '../utils/response.js';

export function createServiceRequestController(service) {
  return {
    // #1 Public Service List (Guest Access & Customer)
    listServices: asyncHandler(async (_req, res) =>
      success(res, {
        code: 'SERVICE_CATALOG',
        data: { items: await service.listServices() },
      })
    ),

    // #23 Customer Dashboard
    getDashboard: asyncHandler(async (req, res) =>
      success(res, {
        code: 'CUSTOMER_DASHBOARD',
        data: { dashboard: await service.getCustomerDashboard(req.auth.account.user_id) },
      })
    ),

    // #24 Submit Service Request
    createRequest: asyncHandler(async (req, res) =>
      success(res, {
        status: 201,
        code: 'REQUEST_CREATED',
        message: 'Tạo yêu cầu sửa chữa thành công.',
        data: { request: await service.createRequest(req.auth.account.user_id, req.validated.body) },
      })
    ),

    // #24 List My Requests
    listMyRequests: asyncHandler(async (req, res) =>
      success(res, {
        code: 'REQUEST_LIST',
        data: await service.listMyRequests(req.auth.account.user_id, req.validated.query),
      })
    ),

    // #24 Request Detail
    getMyRequestDetail: asyncHandler(async (req, res) =>
      success(res, {
        code: 'REQUEST_DETAIL',
        data: { request: await service.getMyRequestDetail(req.auth.account.user_id, req.params.id) },
      })
    ),

    // #24 Cancel Request
    cancelMyRequest: asyncHandler(async (req, res) =>
      success(res, {
        code: 'REQUEST_CANCELLED',
        message: 'Hủy yêu cầu sửa chữa thành công.',
        data: {
          request: await service.cancelMyRequest(
            req.auth.account.user_id,
            req.params.id,
            req.validated.body
          ),
        },
      })
    ),

    // #25 List Quotations
    listMyQuotations: asyncHandler(async (req, res) =>
      success(res, {
        code: 'QUOTATION_LIST',
        data: { items: await service.listMyQuotations(req.auth.account.user_id) },
      })
    ),

    // #25 Approve / Reject Quotation
    decideQuotation: asyncHandler(async (req, res) =>
      success(res, {
        code: 'QUOTATION_DECISION_RECORDED',
        message: 'Đã ghi nhận phản hồi báo giá của quý khách.',
        data: {
          quotation: await service.decideQuotation(
            req.auth.account.user_id,
            req.params.id,
            req.validated.body
          ),
        },
      })
    ),

    // #26 Service History
    listMyServiceHistory: asyncHandler(async (req, res) =>
      success(res, {
        code: 'SERVICE_HISTORY_LIST',
        data: await service.listMyServiceHistory(req.auth.account.user_id, req.validated.query),
      })
    ),
  };
}
