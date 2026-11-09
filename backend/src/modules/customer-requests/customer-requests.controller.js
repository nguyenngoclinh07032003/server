import { asyncHandler } from '../../shared/utils/async-handler.js';
import { success } from '../../shared/utils/response.js';

export function createCustomerRequestsController(service) {
  return {
    create: asyncHandler(async (req, res) => {
      const result = await service.createRequest(req.auth.account.user_id, req.body);
      return success(res, {
        status: 201,
        code: 'REQUEST_CREATED',
        message: 'Repair request created.',
        data: result,
      });
    }),

    list: asyncHandler(async (req, res) => {
      const result = await service.listRequests(req.auth.account.user_id, req.query);
      return success(res, {
        code: 'REQUESTS_RETRIEVED',
        message: 'Requests retrieved.',
        data: result,
      });
    }),

    detail: asyncHandler(async (req, res) => {
      const result = await service.getRequestDetail(req.auth.account.user_id, req.params.id);
      return success(res, {
        code: 'REQUEST_DETAIL_RETRIEVED',
        message: 'Request details retrieved.',
        data: result,
      });
    }),

    cancel: asyncHandler(async (req, res) => {
      const result = await service.cancelRequest(req.auth.account.user_id, req.params.id, req.body);
      return success(res, {
        code: 'REQUEST_CANCELLED',
        message: 'Repair request cancelled.',
        data: result,
      });
    }),

    decideQuotation: asyncHandler(async (req, res) => {
      const result = await service.decideQuotation(req.auth.account.user_id, req.params.id, req.body);
      return success(res, {
        code: 'QUOTATION_DECIDED',
        message: 'Quotation response recorded.',
        data: result,
      });
    }),

    submitReview: asyncHandler(async (req, res) => {
      const result = await service.submitReview(req.auth.account.user_id, req.params.id, req.body);
      return success(res, {
        status: 201,
        code: 'REVIEW_SUBMITTED',
        message: 'Service review submitted.',
        data: result,
      });
    }),
  };
}
