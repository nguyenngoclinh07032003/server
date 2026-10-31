import { randomBytes } from 'node:crypto';
import { AppError } from '../utils/app-error.js';
import { withTransaction } from '../repositories/transaction.js';
import { createServiceRequestRepository } from '../repositories/service-request.repository.js';
import { createCustomerRepository } from '../repositories/customer.repository.js';
import { createUserRepository } from '../repositories/user.repository.js';
import { REQUEST_STATUS, QUOTATION_STATUS } from '../constants/workflow.js';
import {
  createServiceRequestSchema,
  listServiceRequestQuerySchema,
  requestIdParamSchema,
} from '../validators/service-request.validator.js';
import {
  cancelRequestSchema,
  quotationDecisionSchema,
  pageQuerySchema,
  idParamSchema,
} from '../validators/customer.validator.js';

// Sinh mã yêu cầu ngẫu nhiên duy nhất (ví dụ: SR-202610-A1B2C3).
function generateRequestCode() {
  const date = new Date().toISOString().slice(0, 7).replace('-', '');
  const rand = randomBytes(3).toString('hex').toUpperCase();
  return `SR-${date}-${rand}`;
}

export function createServiceRequestService({
  transaction = withTransaction,
  serviceRequestRepository = createServiceRequestRepository,
  customerRepository = createCustomerRepository,
  userRepository = createUserRepository,
} = {}) {
  async function ensureCustomer(userId, client) {
    const users = userRepository(client);
    const user = await users.findAccountById(userId);
    if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
    const profile = typeof users.findProfileByUserId === 'function'
      ? await users.findProfileByUserId(userId)
      : null;
    const customers = customerRepository(client);

    if (typeof customers.ensureCustomerByUserId === 'function') {
      return customers.ensureCustomerByUserId(userId, {
        customer_name: profile?.full_name || user.username,
        phone: profile?.phone || '',
        email: user.email,
      });
    }

    let customer = await customers.findCustomerByUserId(userId);
    if (!customer) {
      await customers.insertCustomer({
        userId,
        customer_name: profile?.full_name || user.username,
        phone: profile?.phone || '',
        email: user.email,
      });
      customer = await customers.findCustomerByUserId(userId);
    }
    return customer;
  }

  return {
    // 1. Public Service List: Lấy danh mục dịch vụ công khai.
    async listServices() {
      const repo = serviceRequestRepository();
      return repo.listAvailableServices();
    },

    // 23. Customer Dashboard: Tổng hợp số lượng yêu cầu, báo giá chờ duyệt và yêu cầu gần đây.
    async getCustomerDashboard(userId) {
      const customers = customerRepository();
      const customer = await customers.findCustomerByUserId(userId);
      if (!customer) {
        return {
          counts: {
            total_requests: 0,
            pending_requests: 0,
            active_requests: 0,
            completed_requests: 0,
            pending_quotations: 0,
          },
          recent_requests: [],
        };
      }
      const repo = serviceRequestRepository();
      return repo.getCustomerDashboardSummary(customer.customer_id);
    },

    // 24. Request Creation (UC 17): Khách hàng tạo yêu cầu sửa chữa mới.
    async createRequest(userId, input) {
      const parsed = createServiceRequestSchema.safeParse(input);
      if (!parsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Dữ liệu yêu cầu sửa chữa không hợp lệ.',
          parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
        );
      }

      // Mỗi dịch vụ chỉ xuất hiện tối đa 1 lần trong cùng yêu cầu (uq_request_service).
      const uniqueServiceIds = [...new Set(parsed.data.service_ids)];
      if (uniqueServiceIds.length !== parsed.data.service_ids.length) {
        throw new AppError(400, 'DUPLICATE_SERVICES', 'Không được chọn trùng lặp cùng một dịch vụ.');
      }

      return transaction(async (client) => {
        const customer = await ensureCustomer(userId, client);
        const customers = customerRepository(client);
        const reqRepo = serviceRequestRepository(client);

        let addressSnapshot = parsed.data.service_address;
        let contactNameSnapshot = parsed.data.contact_name;
        let contactPhoneSnapshot = parsed.data.contact_phone;

        if (parsed.data.address_id) {
          const addr = await customers.findAddressById(parsed.data.address_id, customer.customer_id);
          if (!addr) throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Không tìm thấy địa chỉ đã chọn.');
          addressSnapshot = addr.address_text;
          contactNameSnapshot = addr.contact_name || customer.customer_name;
          contactPhoneSnapshot = addr.contact_phone || customer.phone || '';
        }

        const validServices = await reqRepo.findServicesByIds(uniqueServiceIds);
        if (validServices.length !== uniqueServiceIds.length) {
          throw new AppError(
            400,
            'INVALID_SERVICES',
            'Một hoặc nhiều dịch vụ được chọn không tồn tại hoặc đã ngừng hoạt động.',
          );
        }

        return reqRepo.insertRequest({
          created_by: userId,
          customer_id: customer.customer_id,
          request_code: generateRequestCode(),
          problem_description: parsed.data.problem_description,
          service_address_snapshot: addressSnapshot,
          contact_name_snapshot: contactNameSnapshot,
          contact_phone_snapshot: contactPhoneSnapshot,
          preferred_time: parsed.data.preferred_time,
          request_status: REQUEST_STATUS.PENDING,
          services: validServices,
        });
      });
    },

    // 24. My Requests (UC 27-30): Lấy danh sách yêu cầu của tôi.
    async listMyRequests(userId, query = {}) {
      const parsed = listServiceRequestQuerySchema.safeParse(query);
      if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'Tham số lọc không hợp lệ.');
      const customers = customerRepository();
      const customer = await customers.findCustomerByUserId(userId);
      if (!customer) return { items: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } };

      const repo = serviceRequestRepository();
      const result = await repo.listRequestsByCustomer(customer.customer_id, parsed.data);
      const total = Number(result.total || 0);
      return {
        items: result.items,
        pagination: {
          page: parsed.data.page,
          limit: parsed.data.limit,
          total,
          totalPages: Math.ceil(total / parsed.data.limit),
        },
      };
    },

    // 24. Request Detail (UC 28): Lấy chi tiết yêu cầu của tôi.
    async getMyRequestDetail(userId, requestId) {
      const idParsed = requestIdParamSchema.safeParse({ id: requestId });
      if (!idParsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'ID yêu cầu không hợp lệ.');
      const customers = customerRepository();
      const customer = await customers.findCustomerByUserId(userId);
      if (!customer) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy yêu cầu sửa chữa.');

      const repo = serviceRequestRepository();
      const detail = await repo.findRequestDetail(idParsed.data.id, customer.customer_id);
      if (!detail) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy yêu cầu sửa chữa.');
      return detail;
    },

    // 24. Cancel Request (UC 29): Khách hàng hủy yêu cầu khi còn ở trạng thái PENDING.
    async cancelMyRequest(userId, requestId, input) {
      const idParsed = requestIdParamSchema.safeParse({ id: requestId });
      if (!idParsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'ID yêu cầu không hợp lệ.');
      const bodyParsed = cancelRequestSchema.safeParse(input);
      if (!bodyParsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Vui lòng nhập lý do hủy yêu cầu.',
          bodyParsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
        );
      }

      return transaction(async (client) => {
        const customers = customerRepository(client);
        const customer = await customers.findCustomerByUserId(userId);
        if (!customer) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy yêu cầu sửa chữa.');

        const repo = serviceRequestRepository(client);
        const current = await repo.findRequestForUpdate(idParsed.data.id, customer.customer_id);
        if (!current) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy yêu cầu sửa chữa.');
        if (current.request_status !== REQUEST_STATUS.PENDING) {
          throw new AppError(
            409,
            'REQUEST_CANNOT_CANCEL',
            'Chỉ có thể hủy yêu cầu khi đang ở trạng thái chờ xử lý (PENDING).',
          );
        }

        return repo.cancelRequest({
          requestId: current.request_id,
          userId,
          previousStatus: current.request_status,
          reason: bodyParsed.data.reason,
        });
      });
    },

    // 25. Quotation Review (UC 53-55): Xem danh sách báo giá của khách hàng.
    async listMyQuotations(userId) {
      const customers = customerRepository();
      const customer = await customers.findCustomerByUserId(userId);
      if (!customer) return [];
      const repo = serviceRequestRepository();
      return repo.listQuotationsByCustomer(customer.customer_id);
    },

    // 25. Quotation Decision (UC 56-57): Khách hàng chấp nhận hoặc từ chối báo giá.
    async decideQuotation(userId, quotationId, input) {
      const idParsed = idParamSchema.safeParse({ id: quotationId });
      if (!idParsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'ID báo giá không hợp lệ.');
      const bodyParsed = quotationDecisionSchema.safeParse(input);
      if (!bodyParsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Dữ liệu quyết định báo giá không hợp lệ.',
          bodyParsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
        );
      }

      return transaction(async (client) => {
        const customers = customerRepository(client);
        const customer = await customers.findCustomerByUserId(userId);
        if (!customer) throw new AppError(404, 'QUOTATION_NOT_FOUND', 'Không tìm thấy báo giá.');

        const repo = serviceRequestRepository(client);
        const quotation = await repo.findQuotationForUpdate(idParsed.data.id, customer.customer_id);
        if (!quotation) throw new AppError(404, 'QUOTATION_NOT_FOUND', 'Không tìm thấy báo giá.');
        if (quotation.quotation_status !== QUOTATION_STATUS.SENT || quotation.customer_decision !== null) {
          throw new AppError(
            409,
            'QUOTATION_ALREADY_DECIDED',
            'Báo giá này không ở trạng thái chờ khách hàng phản hồi.',
          );
        }

        return repo.recordQuotationDecision({
          quotationId: quotation.quotation_id,
          userId,
          decision: bodyParsed.data.decision,
          rejection_reason: bodyParsed.data.rejection_reason,
        });
      });
    },

    // 26. Service History (UC 104-108): Xem lịch sử dịch vụ đã hoàn tất/đóng/hủy kèm hóa đơn & thanh toán.
    async listMyServiceHistory(userId, query = {}) {
      const parsed = pageQuerySchema.safeParse(query);
      if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'Tham số phân trang không hợp lệ.');
      const customers = customerRepository();
      const customer = await customers.findCustomerByUserId(userId);
      if (!customer) return { items: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } };

      const repo = serviceRequestRepository();
      const result = await repo.listServiceHistoryByCustomer(customer.customer_id, parsed.data);
      const total = Number(result.total || 0);
      return {
        items: result.items,
        pagination: {
          page: parsed.data.page,
          limit: parsed.data.limit,
          total,
          totalPages: Math.ceil(total / parsed.data.limit),
        },
      };
    },
  };
}
