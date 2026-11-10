import { logger } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { withTransaction } from '../../db/transaction.js';
import { sanitizeRichText, isSafeHttpUrl } from '../../shared/utils/security.js';
import { isStorageKey, toMediaUrl } from '../../shared/utils/media-url.js';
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
  updateAddressSchema,
  addressIdParamSchema,
  updatePendingRequestSchema,
} from './customer-requests.validator.js';

const log = logger.child('CustomerRequests');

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
  return {
      async createRequest(userId, input) {
        const data = parseOrThrow(
          createCustomerRequestSchema,
          input,
          'Invalid booking data.',
          'body'
        );

        const result = await transaction(async (client) => {
          const repo = repository(client);
          if (repo.isCustomerEmailVerified) {
            const verified = await repo.isCustomerEmailVerified(userId);
            if (!verified) {
              throw new AppError(
                403,
                'EMAIL_NOT_VERIFIED',
                'Your email address has not been verified. Please verify your email before booking a service.'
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
              throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Selected service address not found.');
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
            throw new AppError(400, 'VALIDATION_ERROR', `Each service allows at most ${MAX_SERVICE_QUANTITY} units.`, [
              { field: 'items', message: `service_id ${tooMany.service_id} exceeds ${MAX_SERVICE_QUANTITY}.` },
            ]);
          }

          // 3. Kiểm tra dịch vụ còn bán & chụp tên, giá hiện tại
          const activeServices = await repo.findActiveServicesByIds(lines.map((l) => l.service_id));
          if (activeServices.length !== lines.length) {
            throw new AppError(400, 'INVALID_SERVICE', 'One or more services do not exist or are currently unavailable.');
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
              throw new AppError(404, 'DEVICE_NOT_FOUND', 'Selected device not found.');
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
        log.operation('CREATE', 'service_request', { serviceRequestId: result.request?.request_id, status: result.request?.request_status });
        return result;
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
        const data = parseOrThrow(newAddressSchema, input, 'Invalid address.', 'body');
        const result = await transaction(async (client) => {
          const repo = repository(client);
          const customer = await repo.findOrCreateCustomer(userId, data.contact_phone || '');
          const created = await repo.createAddress(customer.customer_id, {
            ...data, address_text: sanitizeRichText(data.address_text),
          });
          return { address: toAddressDto(created) };
        });
        log.operation('CREATE', 'service_address', { addressId: result.address?.address_id });
        return result;
      },

      async listRequests(userId, query = {}) {
        const filters = parseOrThrow(
          customerRequestListQuerySchema,
          query,
          'Invalid search parameters.',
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
          'Invalid request ID.',
          'params'
        );

        const repo = repository();
        const customer = await repo.findOrCreateCustomer(userId);
        const request = await repo.findRequestById(requestId);

        if (!request) {
          throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
        }

        // Chặn đứng lỗ hổng BOLA / IDOR: Không cho xem đơn của khách hàng khác
        if (String(request.customer_id) !== String(customer.customer_id)) {
          throw new AppError(403, 'FORBIDDEN', 'You do not have permission to access this request.');
        }

        return { request: toCustomerRequestDetail(request) };
      },

      async cancelRequest(userId, rawRequestId, input) {
        const { id: requestId } = parseOrThrow(
          requestIdParamSchema,
          { id: rawRequestId },
          'Invalid request ID.',
          'params'
        );
        const { reason } = parseOrThrow(
          cancelCustomerRequestSchema,
          input,
          'Invalid cancellation reason.',
          'body'
        );

        const result = await transaction(async (client) => {
          const repo = repository(client);
          const customer = await repo.findOrCreateCustomer(userId);
          const request = await repo.findRequestById(requestId);

          if (!request) {
            throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
          }

          if (String(request.customer_id) !== String(customer.customer_id)) {
            throw new AppError(403, 'FORBIDDEN', 'You do not have permission to cancel this request.');
          }

          if (!['RECEIVED', 'ASSIGNED'].includes(request.request_status)) {
            throw new AppError(
              409,
              'CANNOT_CANCEL',
              'A request can only be cancelled while it is awaiting acceptance.'
            );
          }

          await repo.cancelRequest({
            requestId,
            customerId: customer.customer_id,
            changedBy: userId,
            reason: sanitizeRichText(reason),
            previousStatus: request.request_status,
          });

          const updated = await repo.findRequestById(requestId, { customerId: customer.customer_id });
          return { request: toCustomerRequestDetail(updated) };
        });
        log.operation('UPDATE', 'service_request', { action: 'cancel', serviceRequestId: requestId, status: result.request?.request_status });
        return result;
      },

      // Khách hàng duyệt hoặc từ chối báo giá trên App (bảng hrmss.quotation)
      async decideQuotation(userId, rawRequestId, input) {
        const { id: requestId } = parseOrThrow(
          requestIdParamSchema,
          { id: rawRequestId },
          'Invalid request ID.',
          'params'
        );
        const { decision, rejection_reason } = parseOrThrow(
          quotationDecisionSchema,
          input,
          'Invalid quotation decision.',
          'body'
        );

        const result = await transaction(async (client) => {
          const repo = repository(client);
          const customer = await repo.findOrCreateCustomer(userId);
          const request = await repo.findRequestById(requestId);

          if (!request) {
            throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
          }
          if (String(request.customer_id) !== String(customer.customer_id)) {
            throw new AppError(403, 'FORBIDDEN', 'You do not have permission to respond to the quotation for this request.');
          }

          const quotation = await repo.findLatestSentQuotation(requestId);
          if (!quotation) {
            throw new AppError(404, 'QUOTATION_NOT_FOUND', 'No quotation is pending approval for this request.');
          }

          const cleanReason = rejection_reason ? sanitizeRichText(rejection_reason) : null;
          const isApproved = decision === 'APPROVED';
          // Báo giá trước khi thợ xuất phát (đơn ASSIGNED): đồng ý -> thợ mới được đi; từ chối -> huỷ miễn phí.
          // Báo giá sau khi thợ đến kiểm tra (DIAGNOSED_PENDING_QUOTATION): từ chối -> huỷ và thu phí kiểm tra.
          const isPreVisit = request.request_status === 'ASSIGNED';
          const isOnSite = request.request_status === 'DIAGNOSED_PENDING_QUOTATION';
          if (!isPreVisit && !isOnSite) {
            throw new AppError(409, 'INVALID_REQUEST_STATE', 'The request is not awaiting quotation approval.');
          }

          // Yêu cầu báo giá lại: không đổi trạng thái đơn, thợ gửi báo giá mới.
          if (decision === 'REVISE') {
            await repo.requestQuotationRevision({
              quotationId: quotation.quotation_id,
              requestId,
              note: cleanReason || 'Khách yêu cầu điều chỉnh hạng mục / chi phí',
            });
            const updated = await repo.findRequestById(requestId, { customerId: customer.customer_id });
            return { request: toCustomerRequestDetail(updated), inspection_fee: '0.00' };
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
        log.operation('UPDATE', 'quotation', { action: decision.toLowerCase(), serviceRequestId: requestId, status: result.request?.request_status, inspectionFee: result.inspection_fee });
        return result;
      },

      // Khách hàng đánh giá chất lượng dịch vụ sau khi hoàn thành (bảng hrmss.customer_review)
      async submitReview(userId, rawRequestId, input) {
        const { id: requestId } = parseOrThrow(
          requestIdParamSchema,
          { id: rawRequestId },
          'Invalid request ID.',
          'params'
        );
        const data = parseOrThrow(
          customerReviewSchema,
          input,
          'Invalid review data.',
          'body'
        );

        const result = await transaction(async (client) => {
          const repo = repository(client);
          const customer = await repo.findOrCreateCustomer(userId);
          const request = await repo.findRequestById(requestId);

          if (!request) {
            throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
          }
          if (String(request.customer_id) !== String(customer.customer_id)) {
            throw new AppError(403, 'FORBIDDEN', 'You do not have permission to review this request.');
          }
          if (!['COMPLETED', 'PENDING_REVIEW', 'READY_FOR_ACCEPTANCE', 'PENDING_PAYMENT'].includes(request.request_status)) {
            throw new AppError(409, 'REQUEST_NOT_COMPLETED', 'A review can only be submitted after the request is completed.');
          }

          const existingReview = await repo.findReviewByRequestId(requestId);
          if (existingReview) {
            throw new AppError(409, 'REVIEW_ALREADY_EXISTS', 'This request has already been reviewed.');
          }

          await repo.insertReview({
            requestId,
            customerId: customer.customer_id,
            // Gắn đánh giá cho thợ đã làm đơn để tính điểm sao trung bình của thợ.
            technicianId: repo.findLatestTechnicianId ? await repo.findLatestTechnicianId(requestId) : null,
            rating: data.rating,
            reviewText: data.review_text ? sanitizeRichText(data.review_text) : null,
            punctualityRating: data.punctuality_rating ?? null,
            attitudeRating: data.attitude_rating ?? null,
            expertiseRating: data.expertise_rating ?? null,
          });

          const updated = await repo.findRequestById(requestId, { customerId: customer.customer_id });
          return { request: toCustomerRequestDetail(updated) };
        });
        log.operation('CREATE', 'customer_review', { serviceRequestId: requestId });
        return result;
      },

      // Theo dõi thợ của đơn: thông tin thợ, mốc hành trình, vị trí (chỉ khi đang đến), tiến độ, mã QR của khách.
      async getTracking(userId, rawRequestId) {
        const { id: requestId } = parseOrThrow(requestIdParamSchema, { id: rawRequestId }, 'Invalid request ID.', 'params');
        const repo = repository();
        const request = await ownRequest(repo, userId, requestId);
        const t = await repo.findTracking(requestId);
        const isOpen = !['COMPLETED', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_STAFF'].includes(request.request_status);
        const base = {
          request_id: safeIdOut(request.request_id),
          request_status: request.request_status,
          // Mã khách đưa thợ quét khi đến nhà (POST /technician/jobs/:id/verify-qr).
          customer_qr_code: isOpen ? `HRMSS:${String(request.contact_phone_snapshot || '').replace(/\D/g, '')}` : null,
        };
        if (!t) return { ...base, technician: null, journey: null, location: null, progress: [] };

        const a = t.assignment;
        const active = a.assignment_status === 'ACTIVE';
        const onTheWay = active && Boolean(a.travel_started_at) && !a.arrived_at;
        const loc = t.location;
        const locationFresh = loc?.location_sharing_enabled && loc.latitude != null
          && (!loc.location_session_expires_at || new Date(loc.location_session_expires_at) > new Date());
        // Avatar do server lưu (storage key) -> URL xem ảnh; link http(s) cũ giữ nguyên; giá trị khác bỏ.
        const avatarRef = t.profile?.ava_storage_reference;
        const avatar = isStorageKey(avatarRef) ? toMediaUrl(avatarRef) : isSafeHttpUrl(avatarRef) ? avatarRef : null;
        return {
          ...base,
          technician: {
            technician_id: safeIdOut(a.technician_id),
            full_name: t.profile?.full_name ?? null,
            // Chỉ lộ SĐT thợ khi thợ còn đang phục vụ đơn này.
            phone: active ? (t.profile?.phone ?? null) : null,
            avatar_url: avatar,
            reputation_score: t.reputation?.reputation_score ?? 100,
            rating_average: t.rating?.avg != null ? Math.round(Number(t.rating.avg) * 10) / 10 : null,
            rating_count: Number(t.rating?.count || 0),
          },
          journey: {
            assignment_status: a.assignment_status,
            assigned_at: toIsoOut(a.assigned_at),
            travel_started_at: toIsoOut(a.travel_started_at),
            arrived_at: toIsoOut(a.arrived_at),
            started_at: toIsoOut(a.started_at),
            completed_at: toIsoOut(a.completed_at),
            customer_qr_verified_at: toIsoOut(a.customer_qr_verified_at),
            on_the_way: onTheWay,
          },
          // Vị trí trực tiếp chỉ trả khi thợ đang trên đường tới nhà khách.
          location: onTheWay && locationFresh ? {
            latitude: Number(loc.latitude),
            longitude: Number(loc.longitude),
            accuracy: loc.location_accuracy == null ? null : Number(loc.location_accuracy),
            recorded_at: toIsoOut(loc.location_recorded_at),
          } : null,
          progress: (t.progress || []).map((p) => ({
            progress_percent: Number(p.progress_percent), note: p.note ?? null, recorded_at: toIsoOut(p.recorded_at),
          })),
        };
      },

      // Sửa đơn khi còn chờ tiếp nhận (chưa có thợ).
      async updatePendingRequest(userId, rawRequestId, input) {
        const { id: requestId } = parseOrThrow(requestIdParamSchema, { id: rawRequestId }, 'Invalid request ID.', 'params');
        const data = parseOrThrow(updatePendingRequestSchema, input, 'Invalid request update data.', 'body');
        const result = await transaction(async (client) => {
          const repo = repository(client);
          const request = await ownRequest(repo, userId, requestId);
          if (request.request_status !== 'RECEIVED') {
            throw new AppError(409, 'CANNOT_EDIT', 'A request can only be edited before a technician accepts it.');
          }
          const start = data.preferred_time !== undefined ? new Date(data.preferred_time) : (request.preferred_time ? new Date(request.preferred_time) : null);
          let end = data.preferred_time_end !== undefined
            ? (data.preferred_time_end ? new Date(data.preferred_time_end) : null)
            : (request.preferred_time_end ? new Date(request.preferred_time_end) : null);
          // Đổi giờ bắt đầu mà không gửi giờ kết thúc: giữ nguyên độ dài khung cũ.
          if (data.preferred_time !== undefined && data.preferred_time_end === undefined && end && request.preferred_time) {
            end = new Date(start.getTime() + (new Date(request.preferred_time_end) - new Date(request.preferred_time)));
          }
          if (end && (!start || end <= start || end - start > 12 * 3600 * 1000)) {
            throw new AppError(400, 'VALIDATION_ERROR', 'End time must be after start time (window of at most 12 hours).', [{ field: 'preferred_time_end', message: 'Invalid time window.' }]);
          }
          const fields = {};
          if (data.preferred_time !== undefined || data.preferred_time_end !== undefined) {
            fields.preferred_time = start;
            fields.preferred_time_end = end;
          }
          if (data.problem_description !== undefined) fields.problem_description = data.problem_description ? sanitizeRichText(data.problem_description) : null;
          if (data.site_condition !== undefined) fields.site_condition = data.site_condition;
          if (data.preferred_payment_method !== undefined) fields.preferred_payment_method = data.preferred_payment_method;
          if (data.preferred_technician_code !== undefined) fields.preferred_technician_code = data.preferred_technician_code || null;
          const visitFields = 'preferred_time' in fields ? { scheduled_start: start, scheduled_end: end } : null;
          const changed = await repo.updatePendingRequest(requestId, request.customer_id, fields, visitFields);
          if (!changed) throw new AppError(409, 'CANNOT_EDIT', 'A request can only be edited before a technician accepts it.');
          const updated = await repo.findRequestById(requestId, { customerId: request.customer_id });
          return { request: toCustomerRequestDetail(updated) };
        });
        log.operation('UPDATE', 'service_request', { action: 'edit_pending', serviceRequestId: requestId });
        return result;
      },

      async updateAddress(userId, rawAddressId, input) {
        const { id: addressId } = parseOrThrow(addressIdParamSchema, { id: rawAddressId }, 'Invalid address ID.', 'params');
        const data = parseOrThrow(updateAddressSchema, input, 'Invalid address.', 'body');
        const result = await transaction(async (client) => {
          const repo = repository(client);
          const customer = await repo.findCustomerByUserId(userId);
          const existing = customer && await repo.findAddressById(addressId, customer.customer_id);
          if (!existing) throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Address not found.');
          const fields = { ...data };
          if (fields.address_text) fields.address_text = sanitizeRichText(fields.address_text);
          const updated = await repo.updateAddress(addressId, customer.customer_id, fields);
          return { address: toAddressDto(updated) };
        });
        log.operation('UPDATE', 'service_address', { addressId });
        return result;
      },

      async deleteAddress(userId, rawAddressId) {
        const { id: addressId } = parseOrThrow(addressIdParamSchema, { id: rawAddressId }, 'Invalid address ID.', 'params');
        const result = await transaction(async (client) => {
          const repo = repository(client);
          const customer = await repo.findCustomerByUserId(userId);
          const deleted = customer ? await repo.deleteAddress(addressId, customer.customer_id) : 0;
          if (!deleted) throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Address not found.');
          return { address_id: safeIdOut(addressId), deleted: true };
        });
        log.operation('DELETE', 'service_address', { addressId });
        return result;
      },
    };

  // Đơn phải thuộc đúng khách đang đăng nhập (chống IDOR); trả 404 nếu không có, 403 nếu của người khác.
  async function ownRequest(repo, userId, requestId) {
    const customer = await repo.findCustomerByUserId(userId);
    const request = await repo.findRequestById(requestId);
    if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
    if (!customer || String(request.customer_id) !== String(customer.customer_id)) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to access this request.');
    }
    return request;
  }
}

const safeIdOut = (v) => (v == null ? null : (Number.isSafeInteger(Number(v)) ? Number(v) : String(v)));
const toIsoOut = (d) => (d ? new Date(d).toISOString() : null);
