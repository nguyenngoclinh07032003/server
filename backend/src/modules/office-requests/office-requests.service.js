import { withTransaction } from '../../db/transaction.js';
import { createBaseService } from '../../shared/base.service.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { toId } from '../../shared/utils/format.js';
import { phoneVariants } from '../../shared/utils/phone.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { defaultDispatch } from '../dispatch/dispatch.service.js';
import { INELIGIBLE } from '../dispatch/dispatch.policy.js';
import { createBookingOps } from '../customer-requests/customer-requests.service.js';
import { createCustomerRequestsRepository } from '../customer-requests/customer-requests.repository.js';
import { officeCreateRequestSchema } from '../customer-requests/customer-requests.validator.js';
import { toCustomerRequestDetail, STATUS_DISPLAY_MAP } from '../customer-requests/customer-requests.mapper.js';
import { warrantyInfo, warrantiedItems } from '../customer-requests/warranty-policy.js';
import { createOfficeRequestsRepository } from './office-requests.repository.js';
import { createRequestLifecycleOps, STAFF_CANCELLABLE_STATUSES } from './request-lifecycle.js';
import { createBillingOps } from '../billing/billing.service.js';
import { defaultWorkingDays, noopWorkingDays } from '../holidays/holidays.service.js';
import { createBillingRepository } from '../billing/billing.repository.js';
import { officeListQuerySchema, officeCancelSchema, reworkSchema, STATUS_GROUPS } from './office-requests.validator.js';
import { pageMeta } from '../../shared/utils/response.js';

const log = logger.child('OfficeRequests');

// Khách phản hồi lỗi trong 3 ngày sau khi đơn hoàn thành -> văn phòng tạo đơn khắc phục (miễn phí), cử lại thợ cũ.
export const REWORK_WINDOW_DAYS = 3;
// Chuyển một dòng đơn thành phần tử danh sách cho web văn phòng (kèm nhãn trạng thái tiếng Việt).
const toListItem = (r) => ({
  request_id: toId(r.request_id), request_code: r.request_code, request_type: r.request_type,
  request_source: r.request_source ?? 'APP', request_status: r.request_status,
  status_label: STATUS_DISPLAY_MAP[r.request_status] ?? r.request_status,
  original_request_id: toId(r.original_request_id),
  customer: r.customer ? { customer_id: toId(r.customer.customer_id), customer_name: r.customer.customer_name, has_account: r.customer.user_id != null } : null,
  contact_name: r.contact_name_snapshot, contact_phone: r.contact_phone_snapshot, address_text: r.service_address_snapshot,
  preferred_time: r.preferred_time, preferred_time_end: r.preferred_time_end,
  estimated_total: Number(r.estimated_total ?? 0), created_at: r.created_at, updated_at: r.updated_at,
});

// Thao tác của văn phòng trên đơn: tìm / xem mọi đơn, đặt hộ khách gọi hotline, hủy đơn, tạo đơn khắc phục.
export function createOfficeRequestsService({
  transaction = withTransaction,
  repository = createOfficeRequestsRepository,
  customerRepository = createCustomerRequestsRepository,
  // Tóm tắt thanh toán cho nhãn danh sách (billing.paymentSummaries). Không truyền: dùng DB thật khi repository cũng là
  // repository thật; test dùng repository giả thì bỏ qua (payment_summary = null).
  paymentSummaries = repository === createOfficeRequestsRepository
    ? (ids) => createBillingOps(createBillingRepository()).paymentSummaries(ids) : null,
  booking = createBookingOps(),
  lifecycle = (client) => createRequestLifecycleOps(client),
  dispatch = defaultDispatch,
  notifier = defaultNotifier,
  // Chặn đặt lịch Chủ nhật / ngày lễ (văn phòng được vượt bằng allow_non_working_day); repository giả (test) -> không chặn.
  workingDays = repository === createOfficeRequestsRepository ? defaultWorkingDays : noopWorkingDays,
} = {}) {
  const base = createBaseService({ transaction, repository });
  // Kiểm tra id đơn trên URL, trả về chuỗi id; sai thì ném 400.
  const parseId = (raw) => base.parseIds({ id: raw }, 'Invalid request ID.').id;
  // Đơn không có -> 404.
  const requestFound = (row) => base.orNotFound(row, 'REQUEST_NOT_FOUND', 'Request not found.');
  // Khách đã có (customer_id) hoặc theo SĐT; chưa có thì tạo hồ sơ khách không tài khoản.
  // Trả { customer, created } — created = true khi vừa tạo hồ sơ mới.
  async function resolveCustomer(repo, data) {
    if (data.customer_id) {
      const found = await repo.findCustomerById(data.customer_id);
      if (!found) throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found.');
      return { customer: found, created: false };
    }
    const phones = phoneVariants(data.customer.phone);
    const found = await repo.findCustomerByPhone(phones);
    if (found) return { customer: found, created: false };
    const customer = await repo.createCustomer({
      customer_name: sanitizeRichText(data.customer.name), phone: phones[0], email: data.customer.email || null,
      notes: 'Khách tạo qua hotline',
    });
    return { customer, created: true };
  }

  return {
    // GET /office/requests/all — mọi đơn, lọc theo nhóm / trạng thái, loại, nguồn, khách; tìm theo mã đơn, tên, SĐT.
    async listRequests(query) {
      const q = base.parseQuery(officeListQuerySchema, query);
      const statuses = q.status === 'ALL' ? null : (STATUS_GROUPS[q.status] ?? [q.status]);
      const repo = repository();
      const { rows, count } = await repo.listRequests({
        statuses, search: q.search || null, requestType: q.request_type, source: q.source, customerId: q.customer_id,
        customerUserId: q.customer_user_id,
        sort: q.sort, order: q.order,
        limit: q.limit, offset: (q.page - 1) * q.limit,
      });
      // Thợ đang làm / đã làm mỗi đơn (null = chưa phân công hoặc mọi phân công đã bị hủy).
      const technicians = await repo.latestTechnicians(rows.map((r) => r.request_id));
      // Nhãn thanh toán (payOS / tiền mặt / hỗn hợp, thợ đã nộp tiền chưa, tự động nghiệm thu). Lỗi -> không chặn danh sách.
      let payments = new Map();
      if (paymentSummaries && rows.length) {
        try {
          payments = await paymentSummaries(rows.map((r) => r.request_id));
        } catch (error) {
          log.warn('Payment summaries unavailable for office list', { err: error });
        }
      }
      return {
        items: rows.map((r) => {
          const t = technicians.get(String(r.request_id));
          const payment = payments.get(String(r.request_id)) ?? null;
          return {
            ...toListItem(r),
            // Tổng tiền hóa đơn hiện tại; estimated_total chỉ là tạm tính lúc đặt đơn.
            amount_due: payment?.amount_due ?? null,
            technician: t ? { technician_id: toId(t.technician_id), full_name: t.full_name, employee_code: t.employee_code,
              assignment_status: t.assignment_status } : null,
            payment_summary: payment,
          };
        }),
        pagination: pageMeta(q, count),
      };
    },

    // GET /office/requests/:id — chi tiết đầy đủ (SĐT không che) cho văn phòng.
    // warranty: thẻ bảo hành điện tử của đơn thường; đơn bảo hành / khắc phục kèm original_warranty của đơn gốc
    // để văn phòng đối soát hạn khi duyệt.
    async getRequest(rawId) {
      const row = requestFound(await customerRepository().findRequestById(parseId(rawId)));
      const original = row.original_request_id ? await repository().findWarrantyFields(row.original_request_id) : null;
      return {
        request: {
          ...toCustomerRequestDetail(row),
          warranty: warrantyInfo(row),
          original_warranty: original ? warrantyInfo(original) : null,
        },
      };
    },

    // POST /office/requests — văn phòng đặt hộ khách gọi hotline; cùng luật đặt đơn của app (giá, voucher, tự gán thợ).
    // Lưu ý: khách không có tài khoản app (user_id null) thì thông báo trong app bị bỏ qua lặng lẽ.
    async createForCustomer(staffId, input) {
      const data = parseOrThrow(officeCreateRequestSchema, input, 'Invalid booking data.', 'body');
      const result = await base.inTransaction(async (repo, client) => {
        const { customer, created } = await resolveCustomer(repo, data);
        const booked = await booking.book(client, {
          customer, actorId: staffId, data, source: 'HOTLINE', historyReason: 'Văn phòng tạo đơn hộ khách qua hotline',
        });
        await notifier(client).users([customer.user_id], {
          type: 'REQUEST_CREATED_BY_STAFF', icon: '📞', title: `Văn phòng đã tạo đơn ${booked.request.request_code} cho bạn`,
          body: 'Đơn được tạo theo cuộc gọi tới hotline HRMSS. Bạn có thể theo dõi đơn trên ứng dụng.',
        }, booked.request.request_id);
        return {
          ...booked,
          customer: { customer_id: toId(customer.customer_id), customer_name: customer.customer_name,
            has_account: customer.user_id != null, created },
        };
      });
      log.operation('CREATE', 'service_request', { action: 'hotline', serviceRequestId: result.request?.request_id, customerId: result.customer.customer_id });
      return result;
    },

    // POST /office/requests/:id/cancel — văn phòng hủy đơn (khách gọi hotline, không có thợ...). Đơn đang sửa / đã xong thì không hủy.
    // Chỉ hủy được khi trạng thái nằm trong STAFF_CANCELLABLE_STATUSES; voucher đã dùng được trả lại ví khách.
    async cancelRequest(staffId, rawId, input) {
      const requestId = parseId(rawId);
      const { reason } = parseOrThrow(officeCancelSchema, input, 'Invalid cancellation reason.', 'body');
      const result = await base.inTransaction(async (repo, client) => {
        const request = requestFound(await repo.findRequest(requestId, { forUpdate: true }));
        if (!STAFF_CANCELLABLE_STATUSES.includes(request.request_status)) {
          throw new AppError(409, 'CANNOT_CANCEL', 'Only requests that have not started repair can be cancelled.');
        }
        const clean = sanitizeRichText(reason);
        const { voucher_returned } = await lifecycle(client).cancelByStaff(request, { by: staffId, reason: clean });
        return { request_id: toId(requestId), request_status: 'CANCELLED_BY_STAFF', voucher_returned };
      });
      log.operation('UPDATE', 'service_request', { action: 'office_cancel', serviceRequestId: result.request_id });
      return result;
    },

    // POST /office/requests/:id/rework — khách báo lỗi trong 3 ngày sau khi xong, văn phòng đã gọi xác nhận:
    // tạo đơn khắc phục miễn phí (WARRANTY, nguồn REWORK) và cử lại thợ đã làm đơn gốc nếu thợ rảnh;
    // thợ bận / không nhận được -> đơn chờ văn phòng chọn thợ (GET :id/candidates, POST :id/assign).
    // Lưu ý: hạn 3 ngày tính từ lần chuyển COMPLETED gần nhất; mỗi đơn gốc chỉ có một đơn bảo hành / khắc phục đang mở.
    // Mã KP- sinh ngẫu nhiên từ thời gian + số ngẫu nhiên, không kiểm tra trùng trước khi chèn.
    async createRework(staffId, rawId, input) {
      const originalId = parseId(rawId);
      const data = parseOrThrow(reworkSchema, input, 'Invalid rework data.', 'body');
      const result = await base.inTransaction(async (repo, client) => {
        const customerRepo = customerRepository(client);
        const original = requestFound(await repo.findRequest(originalId, { forUpdate: true }));
        if (original.request_type !== 'STANDARD') {
          throw new AppError(409, 'NOT_REWORKABLE', 'Create the rework on the original (standard) request.');
        }
        if (original.request_status !== 'COMPLETED') throw new AppError(409, 'NOT_COMPLETED', 'The request is not completed yet.');
        const completedAt = await repo.completedAt(originalId);
        // Bảo hành 2 giai đoạn (tài liệu 26/11/2026, nút [Tạo Rework] của web): ngoài 3 ngày sau khi xong, văn phòng vẫn tạo
        // được khi đơn gốc còn giai đoạn 1 (bảo hành dịch vụ) hoặc giai đoạn 2 (hỗ trợ thành viên). Loại đơn theo giai đoạn:
        // trong 3 ngày / giai đoạn 1 -> REWORK_FREE (miễn phí); giai đoạn 2 -> FOLLOW_UP_INSPECTION (miễn phí kiểm tra, sửa có báo giá).
        const card = warrantyInfo(await repo.findWarrantyFields?.(originalId));
        const phase = card?.current_phase;
        const inReworkWindow = Boolean(completedAt)
          && Date.now() - new Date(completedAt).getTime() <= REWORK_WINDOW_DAYS * 86_400_000;
        if (!inReworkWindow && phase !== 'FREE_WARRANTY' && phase !== 'MEMBERSHIP_SUPPORT') {
          throw new AppError(409, 'REWORK_WINDOW_EXPIRED',
            `Rework is only available within ${REWORK_WINDOW_DAYS} days after completion or while the warranty / membership support is active.`);
        }
        const memberInspection = !inReworkWindow && phase === 'MEMBERSHIP_SUPPORT';
        const open = await customerRepo.findOpenWarrantyOf(originalId);
        if (open) {
          throw new AppError(409, 'WARRANTY_ALREADY_OPEN', `Request ${open.request_code} for this order is already in progress.`,
            [{ field: 'request_id', message: String(open.request_id) }]);
        }

        const full = await customerRepo.findRequestById(originalId);
        // Giai đoạn 1 (tái khám / khắc phục 3 ngày): giữ cả đơn như trước; Giai đoạn 2 (bảo hành dịch vụ): chỉ giữ dịch vụ có bảo hành.
        const reworkItems = !memberInspection ? (full.items || []) : warrantiedItems(full.items || [],
          (await customerRepo.findServiceWarrantyDays?.((full.items || []).map((it) => it.service_id))) ?? new Map());
        const code = `KP-${Date.now().toString().slice(-6)}${Math.floor(1000 + Math.random() * 9000)}`;
        const start = new Date(data.preferred_time);
        const end = data.preferred_time_end ? new Date(data.preferred_time_end) : null;
        await workingDays(client).assertSchedulable(start, {
          allowNonWorkingDay: data.allow_non_working_day === true, allowOutsideWindow: data.allow_outside_booking_window === true,
        });
        const note = sanitizeRichText(data.note);
        const requestId = await customerRepo.insertServiceRequest({
          request: {
            request_code: code, customer_id: full.customer_id, created_by: staffId,
            request_type: 'WARRANTY', request_source: 'REWORK', original_request_id: full.request_id,
            warranty_kind: memberInspection ? 'FOLLOW_UP_INSPECTION' : 'REWORK_FREE',
            // Kiểm tra hỗ trợ thành viên: linh kiện trong báo giá giảm theo hạng đã chụp lúc nghiệm thu đơn gốc.
            ...(memberInspection ? {
              customer_tier_code: card.phase_2?.tier_code ?? null,
              tier_part_discount_percent: card.phase_2?.part_discount_percent ?? 0,
            } : {}),
            problem_description: memberInspection
              ? `Kiểm tra hỗ trợ thành viên cho đơn ${full.request_code}: ${note}`
              : `Khắc phục đơn ${full.request_code}: ${note}`,
            service_address_snapshot: full.service_address_snapshot,
            service_latitude: full.service_latitude ?? null, service_longitude: full.service_longitude ?? null,
            contact_name_snapshot: full.contact_name_snapshot, contact_phone_snapshot: full.contact_phone_snapshot,
            site_condition: full.site_condition ?? null, preferred_time: start, preferred_time_end: end,
            request_status: 'RECEIVED',
          },
          // Khắc phục miễn phí: chỉ giữ tên dịch vụ để thợ biết làm gì.
          items: reworkItems.map((it) => ({
            service_id: it.service_id, service_name_snapshot: it.service_name_snapshot, selected_price: 0,
            quantity: it.quantity || 1, notes: memberInspection ? 'Kiểm tra hỗ trợ thành viên' : 'Khắc phục',
          })),
          visit: { visit_number: 1, scheduled_start: start, scheduled_end: end, visit_status: 'SCHEDULED' },
          history: { changed_by: staffId, previous_status: null, new_status: 'RECEIVED',
            reason: `Văn phòng tạo đơn khắc phục cho đơn ${full.request_code} sau khi gọi xác nhận với khách` },
        });

        // Cử lại thợ CHÍNH đã làm đơn gốc nếu thợ còn nhận được (không trùng lịch, chưa đủ việc, đang bật nhận việc).
        // partial: thợ chính cũ có thể chỉ phủ một phần danh mục; phần còn lại tự ghép thợ phụ như đơn thường.
        const ops = dispatch(client);
        const technicianId = await customerRepo.findLatestTechnicianId(originalId);
        const reasons = technicianId ? await ops.eligibility(requestId, technicianId, { ignore: [INELIGIBLE.DECLINED], partial: true }) : null;
        const assignmentId = reasons?.length === 0
          ? await ops.assign({ request_id: requestId, request_code: code }, technicianId, {
            staffId, note: 'Văn phòng cử lại thợ đã làm đơn gốc để khắc phục', reason: 'Cử lại thợ đã làm đơn gốc để khắc phục',
          })
          : null;
        if (assignmentId) await ops.refillMissing({ request_id: requestId, request_code: code });
        await notifier(client).requestCustomer(requestId, {
          type: 'REWORK_CREATED', icon: '🛠️', title: `Đã tạo đơn khắc phục ${code}`,
          body: memberInspection
            ? `HRMSS sẽ cử thợ tới kiểm tra đơn ${full.request_code} theo lịch đã hẹn, miễn phí tiền công kiểm tra (quyền lợi hạng `
              + `${card.phase_2?.tier_name ?? 'thành viên'}). Nếu phát sinh linh kiện, thợ sẽ báo giá ưu đãi trước khi làm.`
            : `HRMSS sẽ cử thợ tới khắc phục đơn ${full.request_code} theo lịch đã hẹn, miễn phí.`,
        });
        const created = await customerRepo.findRequestById(requestId);
        return {
          request: toCustomerRequestDetail(created),
          original_technician: {
            technician_id: toId(technicianId),
            assigned: Boolean(assignmentId),
            // Không cử được thì văn phòng chọn thợ khác: GET /office/requests/:id/candidates rồi POST /office/requests/:id/assign.
            reasons: assignmentId ? [] : (reasons ?? ['NOT_AVAILABLE']),
          },
        };
      });
      log.operation('CREATE', 'service_request', { action: 'rework', serviceRequestId: result.request?.request_id,
        originalRequestId: Number(originalId), technicianAssigned: result.original_technician.assigned });
      return result;
    },
  };
}
