import { loggedService } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { withTransaction } from '../../db/transaction.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { env } from '../../config/env.js';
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
  newAddressSchema,
  quotationDecisionSchema,
  customerReviewSchema,
  MAX_SERVICE_QUANTITY,
} from './customer-requests.validator.js';

const toAddressDto = (a) => ({
  address_id: Number.isSafeInteger(Number(a.address_id)) ? Number(a.address_id) : String(a.address_id),
  address_text: a.address_text,
  contact_name: a.contact_name,
  contact_phone: a.contact_phone,
  is_default: Boolean(a.is_default),
});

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
  inspectionFee = env.INSPECTION_FEE_VND,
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
          if (repo.isCustomerEmailVerified) {
            const verified = await repo.isCustomerEmailVerified(userId);
            if (!verified) {
              throw new AppError(
                403,
                'EMAIL_NOT_VERIFIED',
                'Tài khoản chưa xác thực địa chỉ Email. Vui lòng xác thực Email trước khi đặt dịch vụ.'
              );
            }
          }
          const customer = await repo.findOrCreateCustomer(userId, data.new_address?.contact_phone || '');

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

          // 2. Gộp dòng trùng dịch vụ (app cũ gửi lặp lại theo số lượng) -> 1 dòng có quantity,
          //    vì service_request_service có UNIQUE (request_id, service_id).
          const merged = new Map();
          for (const it of data.items) {
            const key = String(it.service_id);
            const prev = merged.get(key);
            if (prev) {
              prev.quantity += it.quantity;
              if (!prev.notes && it.notes) prev.notes = it.notes;
            } else {
              merged.set(key, { service_id: key, quantity: it.quantity, notes: it.notes || null });
            }
          }
          const lines = [...merged.values()];
          const tooMany = lines.find((l) => l.quantity > MAX_SERVICE_QUANTITY);
          if (tooMany) {
            throw new AppError(400, 'VALIDATION_ERROR', `Mỗi dịch vụ tối đa ${MAX_SERVICE_QUANTITY} cái.`, [
              { field: 'items', message: `service_id ${tooMany.service_id} vượt quá ${MAX_SERVICE_QUANTITY}.` },
            ]);
          }

          // 3. Kiểm tra dịch vụ còn bán & chụp tên, giá hiện tại
          const activeServices = await repo.findActiveServicesByIds(lines.map((l) => l.service_id));
          if (activeServices.length !== lines.length) {
            throw new AppError(400, 'INVALID_SERVICE', 'Có dịch vụ không tồn tại hoặc đang tạm ngừng kinh doanh.');
          }
          const serviceMap = new Map(activeServices.map((s) => [String(s.service_id), s]));
          const snapshotItems = lines.map((l) => {
            const s = serviceMap.get(l.service_id);
            return {
              service_id: l.service_id,
              service_name_snapshot: s.service_name,
              selected_price: s.base_price,
              quantity: l.quantity,
              notes: l.notes ? sanitizeRichText(l.notes) : null,
            };
          });

          // 4. Thiết bị phải thuộc chính khách này (chống IDOR).
          if (data.device_id) {
            const device = await repo.findDeviceById(data.device_id, customer.customer_id);
            if (!device) {
              throw new AppError(404, 'DEVICE_NOT_FOUND', 'Không tìm thấy thiết bị đã chọn.');
            }
          }

          // 5. Chụp hạng thành viên lúc đặt: số ngày bảo hành & % giảm vật tư theo hạng.
          const tier = await repo.findTierForPoints(customer.lifetime_points ?? 0);

          // 6. Sinh mã yêu cầu độc nhất
          const requestCode = `REQ-${Date.now().toString().slice(-6)}${Math.floor(1000 + Math.random() * 9000)}`;
          const preferredTime = data.preferred_time ? new Date(data.preferred_time) : null;
          const preferredTimeEnd = data.preferred_time_end ? new Date(data.preferred_time_end) : null;

          // 7. Lưu Service Request, Visit #1 và Lịch sử trạng thái.
          // Tiền giảm (giá cũ, combo, voucher) và estimated_total CHƯA ghi ở đây:
          // công thức tính tiền thuộc AIAS Mức 1 (AGENTS.md) — thành viên nhóm tự viết, DB để mặc định 0.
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
              preferred_time_end: preferredTimeEnd,
              site_condition: data.site_condition ?? null,
              device_id: data.device_id ?? null,
              preferred_payment_method: data.preferred_payment_method ?? null,
              preferred_technician_code: data.preferred_technician_code || null,
              customer_tier_code: tier?.tier_code ?? null,
              warranty_days: tier?.warranty_days ?? null,
              tier_part_discount_percent: tier?.part_discount_percent ?? 0,
              request_status: 'RECEIVED',
            },
            items: snapshotItems,
            visit: {
              visit_number: 1,
              scheduled_start: preferredTime,
              scheduled_end: preferredTimeEnd,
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

      // Sổ địa chỉ (SUC-010): khách chỉ thấy và thêm địa chỉ của chính mình.
      async listAddresses(userId) {
        const repo = repository();
        const customer = repo.findCustomerByUserId
          ? await repo.findCustomerByUserId(userId)
          : await repo.findOrCreateCustomer(userId);
        if (!customer) return { items: [] };
        const rows = await repo.listAddresses(customer.customer_id);
        return { items: rows.map(toAddressDto) };
      },

      async addAddress(userId, input) {
        const data = parseOrThrow(newAddressSchema, input, 'Địa chỉ không hợp lệ.', 'body');
        return transaction(async (client) => {
          const repo = repository(client);
          const customer = await repo.findOrCreateCustomer(userId, data.contact_phone || '');
          const created = await repo.createAddress(customer.customer_id, {
            ...data, address_text: sanitizeRichText(data.address_text),
          });
          return { address: toAddressDto(created) };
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
        const customer = repo.findCustomerByUserId
          ? await repo.findCustomerByUserId(userId)
          : await repo.findOrCreateCustomer(userId);
        if (!customer) {
          return {
            items: [],
            pagination: {
              page: filters.page,
              limit: filters.limit,
              total: 0,
              totalPages: 1,
            },
          };
        }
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

          if (!['RECEIVED', 'ASSIGNED'].includes(request.request_status)) {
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

      // Khách hàng duyệt hoặc từ chối báo giá trên App (bảng hrmss.quotation)
      async decideQuotation(userId, rawRequestId, input) {
        const { id: requestId } = parseOrThrow(
          requestIdParamSchema,
          { id: rawRequestId },
          'ID yêu cầu không hợp lệ.',
          'params'
        );
        const { decision, rejection_reason } = parseOrThrow(
          quotationDecisionSchema,
          input,
          'Quyết định báo giá không hợp lệ.',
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
            throw new AppError(403, 'FORBIDDEN', 'Bạn không có quyền phản hồi báo giá cho yêu cầu này.');
          }

          const quotation = await repo.findLatestSentQuotation(requestId);
          if (!quotation) {
            throw new AppError(404, 'QUOTATION_NOT_FOUND', 'Không có báo giá đang chờ duyệt cho yêu cầu này.');
          }

          const cleanReason = rejection_reason ? sanitizeRichText(rejection_reason) : null;
          const isApproved = decision === 'APPROVED';
          // Báo giá trước khi thợ xuất phát (đơn ASSIGNED): đồng ý -> thợ mới được đi; từ chối -> huỷ miễn phí.
          // Báo giá sau khi thợ đến kiểm tra (DIAGNOSED_PENDING_QUOTATION): từ chối -> huỷ và thu phí kiểm tra.
          const isPreVisit = request.request_status === 'ASSIGNED';
          const isOnSite = request.request_status === 'DIAGNOSED_PENDING_QUOTATION';
          if (!isPreVisit && !isOnSite) {
            throw new AppError(409, 'INVALID_REQUEST_STATE', 'Đơn hàng không ở trạng thái chờ duyệt báo giá.');
          }

          const fee = !isApproved && isOnSite ? Number(inspectionFee) || 0 : 0;
          let newStatus;
          let historyReason;
          if (isApproved) {
            newStatus = isPreVisit ? 'ASSIGNED' : 'READY_FOR_REPAIR';
            historyReason = isPreVisit
              ? 'Khách hàng đồng ý báo giá qua ứng dụng, thợ được phép xuất phát'
              : 'Khách hàng duyệt báo giá phát sinh qua ứng dụng';
          } else {
            newStatus = 'CANCELLED_BY_CUSTOMER';
            const feeText = fee > 0
              ? ` Thu phí kiểm tra tại nhà ${fee.toLocaleString('vi-VN')}đ.`
              : ' Thợ chưa đến nhà nên không thu phí.';
            historyReason = `Khách hàng từ chối báo giá${cleanReason ? `: ${cleanReason}` : ''}.${feeText}`;
          }

          await repo.decideQuotation({
            quotationId: quotation.quotation_id,
            requestId,
            decision,
            rejectionReason: cleanReason,
            userId,
            previousStatus: request.request_status,
            newStatus,
            historyReason,
            cancelVisits: !isApproved,
          });

          const updated = await repo.findRequestById(requestId, { customerId: customer.customer_id });
          return {
            request: toCustomerRequestDetail(updated),
            inspection_fee: fee.toFixed(2),
          };
        });
      },

      // Khách hàng đánh giá chất lượng dịch vụ sau khi hoàn thành (bảng hrmss.customer_review)
      async submitReview(userId, rawRequestId, input) {
        const { id: requestId } = parseOrThrow(
          requestIdParamSchema,
          { id: rawRequestId },
          'ID yêu cầu không hợp lệ.',
          'params'
        );
        const data = parseOrThrow(
          customerReviewSchema,
          input,
          'Dữ liệu đánh giá không hợp lệ.',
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
            throw new AppError(403, 'FORBIDDEN', 'Bạn không có quyền đánh giá yêu cầu này.');
          }
          if (!['COMPLETED', 'PENDING_REVIEW', 'READY_FOR_ACCEPTANCE', 'PENDING_PAYMENT'].includes(request.request_status)) {
            throw new AppError(409, 'REQUEST_NOT_COMPLETED', 'Chỉ có thể đánh giá sau khi đơn hàng đã hoàn thành.');
          }

          const existingReview = await repo.findReviewByRequestId(requestId);
          if (existingReview) {
            throw new AppError(409, 'REVIEW_ALREADY_EXISTS', 'Đơn hàng này đã được đánh giá trước đó.');
          }

          await repo.insertReview({
            requestId,
            customerId: customer.customer_id,
            rating: data.rating,
            reviewText: data.review_text ? sanitizeRichText(data.review_text) : null,
            punctualityRating: data.punctuality_rating ?? null,
            attitudeRating: data.attitude_rating ?? null,
            expertiseRating: data.expertise_rating ?? null,
          });

          const updated = await repo.findRequestById(requestId, { customerId: customer.customer_id });
          return { request: toCustomerRequestDetail(updated) };
        });
      },
    },
    'customerRequests'
  );
}
