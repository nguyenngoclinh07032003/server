import { loggedService } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { withTransaction } from '../../db/transaction.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { createCustomerRequestsRepository } from './customer-requests.repository.js';
import {
  toCustomerRequestSummary,
  toCustomerRequestDetail,
} from './customer-requests.mapper.js';
import {
  createCustomerRequestSchema,
  cancelCustomerRequestSchema,
  customerRequestListQuerySchema,
  requestIdParamSchema,
} from './customer-requests.validator.js';

function parseOrThrow(schema, input, message, fallbackField) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      message,
      parsed.error.issues.map((issue) => ({
        field: issue.path.join('.') || fallbackField,
        message: issue.message,
      }))
    );
  }
  return parsed.data;
}

export function createCustomerRequestsService({
  transaction = withTransaction,
  repository = createCustomerRequestsRepository,
} = {}) {
  return loggedService(
    {
      async createRequest(userId, input) {
        const data = parseOrThrow(
          createCustomerRequestSchema,
          input,
          'Dữ liệu đặt lịch không hợp lệ.',
          'body'
        );

        return transaction(async (client) => {
          const repo = repository(client);
          const customer = await repo.findOrCreateCustomer(userId);

          // 1. Xác định địa chỉ sửa chữa & Snapshot
          let addressText = '';
          let contactName = '';
          let contactPhone = '';

          if (data.service_address_id) {
            const existing = await repo.findAddressById(data.service_address_id, customer.customer_id);
            if (!existing) {
              throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Không tìm thấy địa chỉ dịch vụ đã chọn.');
            }
            addressText = existing.address_text;
            contactName = existing.contact_name || customer.customer_name;
            contactPhone = existing.contact_phone || customer.phone;
          } else if (data.new_address) {
            const createdAddr = await repo.createAddress(customer.customer_id, data.new_address);
            addressText = createdAddr.address_text;
            contactName = createdAddr.contact_name;
            contactPhone = createdAddr.contact_phone;
          }

          // 2. Kiểm tra danh sách dịch vụ & Snapshot giá hiện tại
          const serviceIds = [...new Set(data.items.map((it) => it.service_id))];
          const activeServices = await repo.findActiveServicesByIds(serviceIds);
          if (activeServices.length !== serviceIds.length) {
            throw new AppError(400, 'INVALID_SERVICE', 'Có dịch vụ không tồn tại hoặc đang tạm ngừng kinh doanh.');
          }

          const serviceMap = new Map(activeServices.map((s) => [String(s.service_id), s]));
          const snapshotItems = data.items.map((it) => {
            const s = serviceMap.get(String(it.service_id));
            return {
              service_id: it.service_id,
              service_name_snapshot: s.service_name,
              selected_price: s.base_price,
              notes: it.notes ? sanitizeRichText(it.notes) : null,
            };
          });

          // 3. Sinh mã yêu cầu độc nhất
          const requestCode = `REQ-${Date.now().toString().slice(-6)}${Math.floor(1000 + Math.random() * 9000)}`;
          const preferredTime = data.preferred_time ? new Date(data.preferred_time) : null;

          // 4. Lưu Service Request, Visit #1 và Lịch sử trạng thái
          const requestId = await repo.insertServiceRequest({
            request: {
              request_code: requestCode,
              customer_id: customer.customer_id,
              created_by: userId,
              request_type: 'STANDARD',
              problem_description: data.problem_description ? sanitizeRichText(data.problem_description) : null,
              service_address_snapshot: addressText,
              contact_name_snapshot: contactName,
              contact_phone_snapshot: contactPhone,
              preferred_time: preferredTime,
              request_status: 'RECEIVED',
            },
            items: snapshotItems,
            visit: {
              visit_number: 1,
              scheduled_start: preferredTime,
              visit_status: 'SCHEDULED',
            },
            history: {
              changed_by: userId,
              previous_status: null,
              new_status: 'RECEIVED',
              reason: 'Khách hàng tạo đơn qua ứng dụng',
            },
          });

          const created = await repo.findRequestById(requestId, { customerId: customer.customer_id });
          return { request: toCustomerRequestDetail(created) };
        });
      },

      async listRequests(userId, query = {}) {
        const filters = parseOrThrow(
          customerRequestListQuerySchema,
          query,
          'Tham số tìm kiếm không hợp lệ.',
          'query'
        );

        const repo = repository();
        const customer = await repo.findOrCreateCustomer(userId);
        const result = await repo.listCustomerRequests({
          customerId: customer.customer_id,
          status: filters.status,
          page: filters.page,
          limit: filters.limit,
        });

        const total = Number(result.total);
        return {
          items: result.items.map(toCustomerRequestSummary),
          pagination: {
            page: filters.page,
            limit: filters.limit,
            total,
            totalPages: Math.ceil(total / filters.limit) || 1,
          },
        };
      },

      async getRequestDetail(userId, rawRequestId) {
        const { id: requestId } = parseOrThrow(
          requestIdParamSchema,
          { id: rawRequestId },
          'ID yêu cầu không hợp lệ.',
          'params'
        );

        const repo = repository();
        const customer = await repo.findOrCreateCustomer(userId);
        const request = await repo.findRequestById(requestId);

        if (!request) {
          throw new AppError(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy yêu cầu sửa chữa.');
        }

        // Chặn đứng lỗ hổng BOLA / IDOR: Không cho xem đơn của khách hàng khác
        if (String(request.customer_id) !== String(customer.customer_id)) {
          throw new AppError(403, 'FORBIDDEN', 'Bạn không có quyền truy cập yêu cầu này.');
        }

        return { request: toCustomerRequestDetail(request) };
      },

      async cancelRequest(userId, rawRequestId, input) {
        const { id: requestId } = parseOrThrow(
          requestIdParamSchema,
          { id: rawRequestId },
          'ID yêu cầu không hợp lệ.',
          'params'
        );
        const { reason } = parseOrThrow(
          cancelCustomerRequestSchema,
          input,
          'Lý do hủy không hợp lệ.',
          'body'
        );

        return transaction(async (client) => {
          const repo = repository(client);
          const customer = await repo.findOrCreateCustomer(userId);
          const request = await repo.findRequestById(requestId);

          if (!request) {
            throw new AppError(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy yêu cầu sửa chữa.');
          }

          if (String(request.customer_id) !== String(customer.customer_id)) {
            throw new AppError(403, 'FORBIDDEN', 'Bạn không có quyền hủy yêu cầu này.');
          }

          if (request.request_status !== 'RECEIVED') {
            throw new AppError(
              409,
              'CANNOT_CANCEL',
              'Chỉ có thể hủy đơn khi đơn đang ở trạng thái chờ tiếp nhận.'
            );
          }

          await repo.cancelRequest({
            requestId,
            customerId: customer.customer_id,
            changedBy: userId,
            reason: sanitizeRichText(reason),
          });

          const updated = await repo.findRequestById(requestId, { customerId: customer.customer_id });
          return { request: toCustomerRequestDetail(updated) };
        });
      },
    },
    'customerRequests'
  );
}
