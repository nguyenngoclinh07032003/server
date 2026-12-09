import { logger } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { withTransaction } from '../../db/transaction.js';
import { isArrivalConfirmationPending } from '../technician-jobs/arrival-confirmation.policy.js';
import { sanitizeRichText, isSafeHttpUrl } from '../../shared/utils/security.js';
import { isStorageKey, toMediaUrl } from '../../shared/utils/media-url.js';
import { env } from '../../config/env.js';
import { createCustomerRequestsRepository } from './customer-requests.repository.js';
import { tierByCode, tierForPoints, REVIEW_BONUS_POINTS } from '../../shared/constants/loyalty.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { createBillingOps } from '../billing/billing.service.js';
import { createBillingRepository } from '../billing/billing.repository.js';
import { normalizeServiceAddress, findHanoiWard } from '../locations/locations.service.js';
import { toGeoPoint } from '../../shared/utils/geo.js';
import { defaultDispatch } from '../dispatch/dispatch.service.js';
import { defaultWorkingDays, noopWorkingDays } from '../holidays/holidays.service.js';
import {
  evaluateWarrantyEligibility,
  warrantyDaysForServices,
  warrantyCodeOf,
  warrantySlotsForDate,
  parseSlotRangeUtc,
  WORKING_SLOT_IDS,
  WARRANTY_KINDS,
  warrantiedItems,
} from './warranty-policy.js';
import {
  toCustomerRequestSummary,
  toCustomerRequestDetail,
} from './customer-requests.mapper.js';
import {
  createCustomerRequestSchema,
  quotePreviewSchema,
  cancelCustomerRequestSchema,
  customerRequestListQuerySchema,
  requestIdParamSchema,
  newAddressSchema,
  quotationDecisionSchema,
  customerReviewSchema,
  warrantyRequestSchema,
  MAX_SERVICE_QUANTITY,
  updateAddressSchema,
  addressIdParamSchema,
  updatePendingRequestSchema,
} from './customer-requests.validator.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { isoOrNull, toId } from '../../shared/utils/format.js';
import { pageMeta } from '../../shared/utils/response.js';

// log = bộ ghi log riêng của module này (gắn nhãn "CustomerRequests" để dễ lọc).
const log = logger.child('CustomerRequests');

// Địa chỉ trong sổ -> DTO cho app (kèm tên phường/xã Hà Nội tra theo ward_code).
const toAddressDto = (a) => ({
  address_id: toId(a.address_id),
  address_text: a.address_text,
  contact_name: a.contact_name,
  contact_phone: a.contact_phone,
  is_default: Boolean(a.is_default),
  ward_code: a.ward_code == null ? null : Number(a.ward_code),
  ward_name: a.ward_code == null ? null : (findHanoiWard(a.ward_code)?.name ?? null),
  latitude: a.latitude == null ? null : Number(a.latitude),
  longitude: a.longitude == null ? null : Number(a.longitude),
});

// Chỉ phục vụ Hà Nội: ghép "<số nhà, đường>, <Phường/Xã>, Thành phố Hà Nội" và chặn địa chỉ ngoài vùng.
const prepareAddress = (data) => {
  const { address_text, ward_code } = normalizeServiceAddress(data);
  return { ...data, address_text: sanitizeRichText(address_text), ward_code };
};

// So tên người liên hệ với tên tài khoản: bỏ khoảng trắng thừa, không phân biệt hoa/thường (giữ dấu tiếng Việt).
const normalizeName = (s) => String(s ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

// SĐT tài khoản (màn "Thông tin cá nhân") / hồ sơ khách còn trống thì lấy SĐT liên hệ của địa chỉ khách nhập cho
// CHÍNH MÌNH (tên liên hệ trùng tên tài khoản). Không ghi đè số đã có; không lấy SĐT người nhà khi khách đặt hộ (tên khác).
// Chạy trong transaction của thao tác địa chỉ. Trả true nếu đã điền SĐT tài khoản.
async function fillMissingPhoneFromAddress(repo, userId, customer, { contact_name, contact_phone }) {
  if (!contact_phone) return false;
  const profile = await repo.findProfileContact(userId);
  const ownerName = profile?.full_name || customer?.customer_name || '';
  if (ownerName && normalizeName(ownerName) !== normalizeName(contact_name)) return false;
  if (customer && !customer.phone) await repo.setCustomerPhoneIfEmpty(customer.customer_id, contact_phone);
  if (!profile || profile.phone) return false;
  return (await repo.setProfilePhoneIfEmpty(userId, contact_phone)) > 0;
}

// Dòng dịch vụ lúc đặt (dùng cho đặt đơn và xem trước tiền):
//  - gộp dòng trùng dịch vụ (app cũ gửi lặp lại theo số lượng) -> 1 dòng có quantity,
//    vì service_request_service có UNIQUE (request_id, service_id);
//  - kiểm tra dịch vụ còn bán & chụp tên, giá hiện tại;
//  - số ngày bảo hành của đơn = số lớn nhất của các dịch vụ có bảo hành (không có -> null, đơn không bảo hành).
// repo = tầng DB đang dùng; items = các dòng dịch vụ app gửi (đã qua khuôn Zod).
async function snapshotBookingLines(repo, items) {
  const merged = new Map();
  for (const it of items) {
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
  const activeServices = await repo.findActiveServicesByIds(lines.map((l) => l.service_id));
  if (activeServices.length !== lines.length) {
    throw new AppError(400, 'INVALID_SERVICE', 'One or more services do not exist or are currently unavailable.');
  }
  const serviceMap = new Map(activeServices.map((s) => [String(s.service_id), s]));
  const warrantyDays = warrantyDaysForServices(activeServices);
  const snapshot = lines.map((l) => {
    const s = serviceMap.get(l.service_id);
    return {
      service_id: l.service_id,
      service_name_snapshot: s.service_name,
      selected_price: s.base_price,
      quantity: l.quantity,
      notes: l.notes ? sanitizeRichText(l.notes) : null,
    };
  });
  return { lines: snapshot, warrantyDays };
}

// Mã voucher đã áp: mã trong ví hoặc mã công khai; không có voucher -> null.
// picked.wallet = voucher trong ví của khách; picked.template = mẫu voucher (mã công khai).
const voucherCodeOf = (picked) => (picked ? (picked.wallet?.voucher_code ?? picked.template.voucher_code) : null);

// Khách không tự hủy / sửa đơn khi còn ≤ 1 giờ tới giờ hẹn (khớp app).
// 60 phút đổi ra mili-giây.
const CANCEL_CUTOFF_MS = 60 * 60 * 1000;
// Khách sửa / đổi lịch được khi chưa có thợ hoặc đã có thợ nhưng thợ chưa xuất phát.
// RECEIVED = chưa có thợ; ASSIGNED = đã gán thợ.
const EDITABLE_STATUSES = ['RECEIVED', 'ASSIGNED'];
// Giờ hẹn hiển thị trong thông báo, theo giờ Việt Nam (vd. 08:00 12/11/2026).
const formatVnTime = (d) => new Date(d).toLocaleString('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric',
});
// Đặt lại đúng đơn (cùng dịch vụ, giờ hẹn, địa chỉ) trong khoảng này = bấm "Đặt" 2 lần -> chặn.
// 2 phút đổi ra mili-giây.
const DUPLICATE_BOOKING_WINDOW_MS = 2 * 60 * 1000;

// Khóa dòng đơn trước khi đọc trạng thái (repo giả trong unit test có thể không có hàm này).
const lockRequestRow = async (repo, requestId) => {
  if (typeof repo.lockRequest === 'function') await repo.lockRequest(requestId);
};

// Cột preferred_time lưu tới giây (làm tròn phần mili-giây) nên so lệch < 1 giây, không so bằng tuyệt đối.
// Cả hai trống -> coi là trùng; một bên trống -> khác; còn lại so lệch dưới 1 giây.
const sameMoment = (a, b) => (!a || !b ? !a && !b : Math.abs(new Date(a).getTime() - new Date(b).getTime()) < 1000);
// Khóa so trùng tập dịch vụ: các service_id sắp xếp rồi nối bằng dấu phẩy.
const serviceKey = (ids) => ids.map(String).sort().join(',');

// Tạo đơn trong transaction của nơi gọi: dùng chung cho khách đặt trên app và văn phòng đặt hộ (hotline).
// Dòng dịch vụ + tiền lúc đặt (combo, voucher; công thức ở shared/pricing/formulas.js) tính chung với xem trước tiền để hai số luôn khớp.
export function createBookingOps({
  repository = createCustomerRequestsRepository,
  billing = (client) => createBillingOps(createBillingRepository(client)),
  dispatch = defaultDispatch,
  // Chặn đặt lịch Chủ nhật / ngày lễ; repository giả (test) -> không chặn.
  workingDays = repository === createCustomerRequestsRepository ? defaultWorkingDays : noopWorkingDays,
} = {}) {
  // Chụp dòng dịch vụ rồi nhờ billing tính tiền lúc đặt (combo, voucher); trả { lines, pricing, warrantyDays }.
  async function priceBooking(client, repo, items, voucherCode, customerId) {
    const { lines, warrantyDays } = await snapshotBookingLines(repo, items);
    const pricing = await billing(client).bookingPricing(
      lines.map((l) => ({ price: Number(l.selected_price), qty: l.quantity })), voucherCode, customerId,
    );
    return { lines, pricing, warrantyDays };
  }

  // Đặt đơn: xác định địa chỉ, tính tiền, chặn đặt trùng, lưu đơn + lượt đến + lịch sử, trừ voucher ví, thử tự gán thợ.
  // customer: hồ sơ khách đã có; actorId: người tạo đơn (khách hoặc nhân viên); source: APP | HOTLINE.
  // Lưu ý: phải gọi trong transaction (client) của nơi gọi; khóa hồ sơ khách trước để chặn bấm "Đặt" 2 lần.
  async function book(client, { customer, actorId, data, source = 'APP', historyReason }) {
    const repo = repository(client);
    // 0a. Khách đặt trên app: giờ hẹn phải ở tương lai. Trước đây app gửi giờ đã qua (lệch múi giờ máy) thì đơn
    // được tạo rồi bị scheduler tự hủy ngay; giờ báo lỗi luôn để app sửa.
    if (source === 'APP' && data.preferred_time && new Date(data.preferred_time).getTime() <= Date.now()) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Appointment time must be in the future.',
        [{ field: 'preferred_time', message: 'Appointment time has already passed.' }]);
    }
    // 0. Không đặt lịch vào Chủ nhật / ngày lễ (giờ VN), ngoài khung nhận lịch (≥ 45 phút, 08:00–20:00 VN, trong 7 ngày).
    // Chỉ văn phòng (HOTLINE) được vượt bằng allow_non_working_day / allow_outside_booking_window.
    const office = source !== 'APP';
    await workingDays(client).assertSchedulable(data.preferred_time, {
      allowNonWorkingDay: office && data.allow_non_working_day === true,
      allowOutsideWindow: office && data.allow_outside_booking_window === true,
    });
    // Hai lần bấm "Đặt" của cùng khách chạy lần lượt, lần sau thấy đơn lần trước (kiểm tra ở bước 3b).
    if (typeof repo.lockCustomer === 'function') await repo.lockCustomer(customer.customer_id);

    // 1. Xác định địa chỉ sửa chữa & Snapshot
    let addressText = '';
    let contactName = '';
    let contactPhone = '';
    let address = null; // dòng sổ địa chỉ, lấy tọa độ nhà khách để chụp vào đơn

    if (data.service_address_id) {
      address = await repo.findAddressById(data.service_address_id, customer.customer_id);
      if (!address) {
        throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Selected service address not found.');
      }
      addressText = address.address_text;
      contactName = address.contact_name || customer.customer_name;
      contactPhone = address.contact_phone || customer.phone;
    } else if (data.new_address) {
      address = await repo.createAddress(customer.customer_id, prepareAddress(data.new_address));
      addressText = address.address_text;
      contactName = address.contact_name;
      contactPhone = address.contact_phone;
    }

    // 2-3. Dòng dịch vụ + tiền lúc đặt + voucher.
    const { lines: snapshotItems, pricing, warrantyDays } = await priceBooking(client, repo, data.items, data.voucher_code, customer.customer_id);

    // 3b. Chặn đặt trùng: đơn y hệt (dịch vụ + giờ hẹn + địa chỉ) vừa tạo trong 2 phút, chưa bắt đầu (kể cả đã tự gán thợ).
    if (typeof repo.findRecentPendingRequests === 'function') {
      const key = serviceKey(snapshotItems.map((l) => l.service_id));
      const recent = await repo.findRecentPendingRequests(customer.customer_id, DUPLICATE_BOOKING_WINDOW_MS);
      const dup = recent.find((r) => r.service_address_snapshot === addressText
        && sameMoment(r.preferred_time, data.preferred_time)
        && serviceKey((r.items || []).map((it) => it.service_id)) === key);
      if (dup) {
        throw new AppError(409, 'DUPLICATE_REQUEST', `Request ${dup.request_code} with the same services and time was just created.`,
          [{ field: 'request_id', message: String(dup.request_id) }]);
      }
    }

    // 4. Chụp hạng thành viên lúc đặt: % giảm vật tư theo hạng (số ngày bảo hành theo dịch vụ, xem snapshotBookingLines).
    const tier = tierForPoints(customer.lifetime_points ?? 0);

    // DB (chk_request_booking): một nguồn voucher - voucher_id cho mã công khai, customer_voucher_id cho mã trong ví.
    const voucherFields = pricing.voucher ? {
      voucher_id: pricing.voucher.wallet ? null : pricing.voucher.template.voucher_id,
      customer_voucher_id: pricing.voucher.wallet?.customer_voucher_id ?? null,
      voucher_code_snapshot: voucherCodeOf(pricing.voucher),
    } : {};

    // 5. Sinh mã yêu cầu độc nhất
    const requestCode = `REQ-${Date.now().toString().slice(-6)}${Math.floor(1000 + Math.random() * 9000)}`;
    const preferredTime = data.preferred_time ? new Date(data.preferred_time) : null;
    const preferredTimeEnd = data.preferred_time_end ? new Date(data.preferred_time_end) : null;

    // 6. Lưu Service Request, Visit #1 và Lịch sử trạng thái (kèm tiền lúc đặt nếu đã có công thức).
    const requestId = await repo.insertServiceRequest({
      request: {
        request_code: requestCode,
        customer_id: customer.customer_id,
        created_by: actorId,
        request_type: 'STANDARD',
        ...(source !== 'APP' ? { request_source: source } : {}),
        problem_description: data.problem_description ? sanitizeRichText(data.problem_description) : null,
        service_address_snapshot: addressText,
        service_latitude: address?.latitude ?? null,
        service_longitude: address?.longitude ?? null,
        contact_name_snapshot: contactName,
        contact_phone_snapshot: contactPhone,
        preferred_time: preferredTime,
        preferred_time_end: preferredTimeEnd,
        site_condition: data.site_condition ?? null,
        preferred_payment_method: data.preferred_payment_method ?? null,
        preferred_technician_code: data.preferred_technician_code || null,
        customer_tier_code: tier?.tier_code ?? null,
        warranty_days: warrantyDays,
        tier_part_discount_percent: tier?.part_discount_percent ?? 0,
        request_status: 'RECEIVED',
        ...(pricing.amounts ?? {}),
        ...voucherFields,
      },
      items: snapshotItems,
      visit: {
        visit_number: 1,
        scheduled_start: preferredTime,
        scheduled_end: preferredTimeEnd,
        visit_status: 'SCHEDULED',
      },
      history: {
        changed_by: actorId,
        previous_status: null,
        new_status: 'RECEIVED',
        reason: historyReason,
      },
      procedure: true,
    });

    if (pricing.voucher?.wallet) await billing(client).consumeWalletVoucher(pricing.voucher.wallet, requestId);

    const assignment = await dispatch(client).autoAssign(requestId, { actorId });
    const created = typeof repo.findCreatedRequestById === 'function'
      ? await repo.findCreatedRequestById(requestId, { customerId: customer.customer_id })
      : await repo.findRequestById(requestId, { customerId: customer.customer_id });
    return {
      request: toCustomerRequestDetail(created), pricing_pending: pricing.pricing_pending,
      dispatch: { auto_assigned: assignment.assigned, opened_to_market: assignment.opened_to_market },
    };
  }

  return { priceBooking, book };
}

// Service app Khách: đặt / xem / hủy / sửa đơn, duyệt báo giá, đánh giá, bảo hành, sổ địa chỉ, theo dõi thợ.
export function createCustomerRequestsService({
  transaction = withTransaction,
  repository = createCustomerRequestsRepository,
  inspectionFee = env.INSPECTION_FEE_VND,
  notifier = defaultNotifier,
  // Voucher, tiền lúc đặt, trả voucher về ví (module billing, cùng transaction).
  billing = (client) => createBillingOps(createBillingRepository(client)),
  // Tự gán thợ ngay khi đặt đơn (module dispatch); không gán được thì mở cho thợ tự nhận.
  dispatch = defaultDispatch,
  // Chặn khách đặt / đổi giờ / hẹn bảo hành vào Chủ nhật / ngày lễ; repository giả (test) -> không chặn.
  workingDays = repository === createCustomerRequestsRepository ? defaultWorkingDays : noopWorkingDays,
} = {}) {
  const { priceBooking, book } = createBookingOps({ repository, billing, dispatch, workingDays });

  return {
      // Khách đặt đơn trên app: bắt buộc đã xác thực email; tự tạo hồ sơ khách nếu chưa có.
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
          return book(client, { customer, actorId: userId, data, historyReason: 'Khách hàng tạo đơn qua ứng dụng' });
        });
        log.operation('CREATE', 'service_request', { serviceRequestId: result.request?.request_id, status: result.request?.request_status });
        return result;
      },

      // Xem trước tiền ở màn đặt lịch: cùng cách tính với createRequest (combo, voucher), không tạo đơn.
      // Lưu ý: vẫn chạy trong transaction và có thể tạo hồ sơ khách (findOrCreateCustomer) nếu chưa có.
      // Voucher sai / hết hạn / không áp được trả cùng mã lỗi như lúc đặt để app báo ngay.
      async quotePreview(userId, input) {
        const data = parseOrThrow(quotePreviewSchema, input, 'Invalid quote preview data.', 'body');
        return transaction(async (client) => {
          const repo = repository(client);
          const customer = await repo.findOrCreateCustomer(userId);
          const { lines, pricing, warrantyDays } = await priceBooking(client, repo, data.items, data.voucher_code, customer.customer_id);
          const tier = tierForPoints(customer.lifetime_points ?? 0);
          const amounts = pricing.amounts ?? {};
          return {
            lines: lines.map((l) => ({
              service_id: toId(l.service_id),
              service_name: l.service_name_snapshot,
              unit_price: Number(l.selected_price),
              quantity: l.quantity,
              line_total: Number(l.selected_price) * l.quantity,
            })),
            goods_amount: amounts.goods_amount ?? 0,
            product_discount_amount: amounts.product_discount_amount ?? 0,
            combo_discount_amount: amounts.combo_discount_amount ?? 0,
            combo_label: amounts.combo_label ?? null,
            voucher_code: voucherCodeOf(pricing.voucher),
            voucher_discount_amount: amounts.voucher_discount_amount ?? 0,
            estimated_total: amounts.estimated_total ?? 0,
            pricing_pending: pricing.pricing_pending,
            // Số ngày bảo hành theo dịch vụ (null = đơn không có bảo hành); tier.warranty_days giữ cùng giá trị cho app cũ.
            warranty_days: warrantyDays,
            tier: {
              tier_code: tier.tier_code,
              warranty_days: warrantyDays,
              part_discount_percent: tier.part_discount_percent ?? 0,
            },
          };
        });
      },

      // Yêu cầu bảo hành (app: requestWarranty / warrantyInfo). Điều kiện (evaluateWarrantyEligibility):
      // đơn thường của chính khách, đã xong (COMPLETED / READY_FOR_ACCEPTANCE), bảo hành đã bắt đầu (biên bản PASSED)
      // và chưa hết hạn, chưa có đơn bảo hành đang mở.
      // Kiểm tra điều kiện bảo hành + trả về danh sách ngày/ca khả dụng theo giờ máy chủ (VN UTC+7); không ném lỗi khi không đủ điều kiện.
      async getWarrantyEligibility(userId, rawRequestId) {
        const { id: originalId } = parseOrThrow(requestIdParamSchema, { id: rawRequestId }, 'Invalid request ID.', 'params');
        const repo = repository();
        const customer = await repo.findOrCreateCustomer(userId);
        const original = await repo.findRequestById(originalId, { customerId: customer.customer_id });
        if (!original) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
        const open = await repo.findOpenWarrantyOf(original.request_id);
        const result = evaluateWarrantyEligibility(original, { openWarranty: open });
        const { untilUtc: _until, ...publicEligibility } = result;
        // Không gợi ý Chủ nhật / ngày lễ: POST /warranty chặn các ngày này (NON_WORKING_DAY), trước đây app vẫn cho chọn.
        const dates = publicEligibility.available_dates;
        if (Array.isArray(dates) && dates.length) {
          const today = publicEligibility.server_today;
          const closed = await workingDays().closedDays(today && today < dates[0] ? today : dates[0], dates.at(-1));
          publicEligibility.available_dates = dates.filter((day) => !closed.has(day));
          if (today && closed.has(today)) publicEligibility.available_slots_today = [];
        }
        return publicEligibility;
      },

      // Tạo đơn WARRANTY trỏ về đơn gốc, giữ địa chỉ và dịch vụ của đơn gốc, giá 0đ, trạng thái WARRANTY_PENDING.
      // Lưu ý: khóa đơn gốc trước khi đếm số lần bảo hành để sinh mã BH-... không trùng.
      async requestWarranty(userId, rawRequestId, input) {
        const { id: originalId } = parseOrThrow(requestIdParamSchema, { id: rawRequestId }, 'Invalid request ID.', 'params');
        const data = parseOrThrow(warrantyRequestSchema, input ?? {}, 'Invalid warranty data.', 'body');

        return transaction(async (client) => {
          const repo = repository(client);
          const customer = await repo.findOrCreateCustomer(userId);
          await lockRequestRow(repo, originalId);
          const original = await repo.findRequestById(originalId, { customerId: customer.customer_id });
          if (!original) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');

          const open = await repo.findOpenWarrantyOf(original.request_id);
          const now = new Date();
          const eligibility = evaluateWarrantyEligibility(original, { openWarranty: open, now });
          if (!eligibility.eligible) {
            if (eligibility.reason_code === 'WARRANTY_ALREADY_OPEN') {
              throw new AppError(409, 'WARRANTY_ALREADY_OPEN', eligibility.message,
                [{ field: 'request_id', message: eligibility.open_request_id }]);
            }
            if (eligibility.reason_code === 'WARRANTY_FINAL_DAY_CUTOFF') {
              throw new AppError(409, 'WARRANTY_FINAL_DAY_CUTOFF', eligibility.message);
            }
            throw new AppError(409, eligibility.reason_code, eligibility.message);
          }

          if (Boolean(data.scheduled_date) !== Boolean(data.time_slot)) {
            throw new AppError(400, 'VALIDATION_ERROR', 'Both scheduled_date and time_slot are required when scheduling a warranty visit.');
          }

          let scheduledStart = null;
          let scheduledEnd = null;
          if (data.scheduled_date && data.time_slot) {
            if (!WORKING_SLOT_IDS.includes(data.time_slot)) {
              throw new AppError(400, 'INVALID_TIME_SLOT', 'Invalid time slot.');
            }
            if (eligibility.is_final_day && data.scheduled_date !== eligibility.server_today) {
              throw new AppError(400, 'WARRANTY_MUST_BE_TODAY', 'On the final day of warranty, the visit must be scheduled for today.');
            }
            if (data.scheduled_date < eligibility.server_today || data.scheduled_date > eligibility.max_selectable_date) {
              throw new AppError(400, 'DATE_OUT_OF_RANGE', 'Selected date is outside the allowed warranty booking range.');
            }
            // Cùng luật với danh sách ca trả cho app: ngày hết hạn bảo hành chỉ nhận ca bắt đầu trước 18h00.
            const validSlots = warrantySlotsForDate(data.scheduled_date, eligibility.warranty_end_date, now);
            if (!validSlots.includes(data.time_slot)) {
              throw new AppError(400, 'INVALID_TIME_SLOT', 'The selected time slot is no longer available.');
            }
            ({ scheduled_start: scheduledStart, scheduled_end: scheduledEnd } = parseSlotRangeUtc(data.scheduled_date, data.time_slot));
            // Lịch bảo hành cũng không rơi vào Chủ nhật / ngày lễ.
            await workingDays(client).assertBookable(scheduledStart, { field: 'scheduled_date' });
          }

          // Mã bảo hành = "BH-" + mã đơn gốc; bảo hành lần 2 trở đi thêm "-2", "-3"... (request_code là UNIQUE).
          // Đơn gốc đã bị khóa ở trên nên hai yêu cầu cùng lúc không lấy trùng số.
          const previousClaims = await repo.countWarrantyClaims(original.request_id);
          const requestCode = warrantyCodeOf(original.request_code) + (previousClaims > 0 ? `-${previousClaims + 1}` : '');
          const rawDescription = data.issue_description ?? data.note ?? null;
          const sanitizedDesc = rawDescription ? sanitizeRichText(rawDescription) : null;
          // Bảo hành 2 giai đoạn: gửi trong giai đoạn 1 -> khắc phục miễn phí (0đ); giai đoạn 2 -> kiểm tra hỗ trợ thành viên:
          // miễn phí kiểm tra, sửa thì thợ báo giá, linh kiện giảm theo hạng đã chụp lúc nghiệm thu (membership_tier_code).
          const kind = eligibility.warranty_kind ?? WARRANTY_KINDS.REWORK_FREE;
          const memberInspection = kind === WARRANTY_KINDS.FOLLOW_UP_INSPECTION;
          const memberTier = memberInspection ? tierByCode(original.membership_tier_code) : null;
          // Giai đoạn 1 (tái khám 3 ngày): giữ mọi dịch vụ của đơn gốc; Giai đoạn 2 (bảo hành dịch vụ): chỉ giữ dịch vụ có bảo hành.
          let coveredItems = original.items || [];
          if (memberInspection) {
            const daysByService = (await repo.findServiceWarrantyDays?.(coveredItems.map((it) => it.service_id)))
              ?? new Map();
            coveredItems = warrantiedItems(coveredItems, daysByService);
          }
          const contactPhone = data.contact_phone ? sanitizeRichText(data.contact_phone) : original.contact_phone_snapshot;
          const contactAddress = data.contact_address ? sanitizeRichText(data.contact_address) : original.service_address_snapshot;

          const requestId = await repo.insertServiceRequest({
            request: {
              request_code: requestCode,
              customer_id: customer.customer_id,
              created_by: userId,
              request_type: 'WARRANTY',
              warranty_kind: kind,
              ...(memberInspection ? {
                customer_tier_code: original.membership_tier_code ?? null,
                tier_part_discount_percent: memberTier?.part_discount_percent ?? 0,
              } : {}),
              original_request_id: original.request_id,
              problem_description: sanitizedDesc || (memberInspection
                ? `Kiểm tra hỗ trợ thành viên cho đơn ${original.request_code}`
                : `Yêu cầu bảo hành cho đơn ${original.request_code}`),
              preferred_time: scheduledStart,
              preferred_time_end: scheduledEnd,
              service_address_snapshot: contactAddress,
              service_latitude: original.service_latitude ?? null,
              service_longitude: original.service_longitude ?? null,
              contact_name_snapshot: original.contact_name_snapshot,
              contact_phone_snapshot: contactPhone,
              site_condition: original.site_condition ?? null,
              // App WF4: văn phòng thẩm định hồ sơ trước, duyệt xong mới mở cho thợ (POST /office/requests/:id/warranty-decision).
              request_status: 'WARRANTY_PENDING',
            },
            // Bảo hành / kiểm tra miễn phí: chỉ giữ tên dịch vụ để thợ biết làm gì (phần sửa có phí đi qua báo giá).
            items: coveredItems.map((it) => ({
              service_id: it.service_id,
              service_name_snapshot: it.service_name_snapshot,
              selected_price: 0,
              quantity: it.quantity || 1,
              notes: memberInspection ? 'Kiểm tra hỗ trợ thành viên' : 'Bảo hành',
            })),
            visit: { visit_number: 1, scheduled_start: scheduledStart, scheduled_end: scheduledEnd, visit_status: 'SCHEDULED' },
            history: {
              changed_by: userId,
              previous_status: null,
              new_status: 'WARRANTY_PENDING',
              reason: `Khách yêu cầu bảo hành đơn ${original.request_code}`,
            },
          });
          await notifier(client).users([userId], {
            type: 'WARRANTY_REQUESTED', icon: '🛡️',
            title: memberInspection ? `Đã gửi yêu cầu kiểm tra ${requestCode}` : `Đã gửi yêu cầu bảo hành ${requestCode}`,
            body: memberInspection
              ? `Bạn đang dùng quyền lợi hạng ${memberTier?.tier_name ?? 'thành viên'}: miễn phí kiểm tra tại nhà. `
                + `Nếu phát sinh linh kiện, kỹ thuật viên sẽ báo giá ưu đãi trước khi làm.`
              : `Văn phòng HRMSS đang đối soát hồ sơ theo lịch sử đơn ${original.request_code}.`,
          }, requestId);

          const created = await repo.findRequestById(requestId, { customerId: customer.customer_id });
          return {
            request: toCustomerRequestDetail(created),
            warranty_until: eligibility.untilUtc.toISOString(),
            eligibility: {
              days_remaining: eligibility.days_remaining,
              is_final_day: eligibility.is_final_day,
              warranty_end_date: eligibility.warranty_end_date,
              warranty_kind: kind,
              current_phase: eligibility.current_phase,
            },
          };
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

      // Thêm địa chỉ vào sổ (chỉ nhận địa chỉ Hà Nội, xem prepareAddress).
      async addAddress(userId, input) {
        const data = parseOrThrow(newAddressSchema, input, 'Invalid address.', 'body');
        const { result, phoneFilled } = await transaction(async (client) => {
          const repo = repository(client);
          const customer = await repo.findOrCreateCustomer(userId, data.contact_phone || '');
          const created = await repo.createAddress(customer.customer_id, prepareAddress(data));
          const filled = await fillMissingPhoneFromAddress(repo, userId, customer, data);
          return { result: { address: toAddressDto(created) }, phoneFilled: filled };
        });
        log.operation('CREATE', 'service_address', { addressId: result.address?.address_id });
        if (phoneFilled) log.operation('UPDATE', 'user_information', { action: 'phone_from_address', userId });
        return result;
      },

      // Lịch sử đơn của khách có phân trang; chưa có hồ sơ khách thì trả danh sách rỗng.
      async listRequests(userId, query = {}) {
        const filters = parseOrThrow(
          customerRequestListQuerySchema,
          query,
          'Invalid search parameters.',
          'query'
        );

        const result = await repository().listCustomerRequests({
          userId,
          status: filters.status,
          search: filters.search || null,
          from: filters.from,
          to: filters.to,
          page: filters.page,
          limit: filters.limit,
        });

        const total = Number(result.total);
        return {
          items: result.items.map(toCustomerRequestSummary),
          pagination: pageMeta(filters, total),
        };
      },

      // Chi tiết một đơn của khách.
      async getRequestDetail(userId, rawRequestId) {
        const { id: requestId } = parseOrThrow(
          requestIdParamSchema,
          { id: rawRequestId },
          'Invalid request ID.',
          'params'
        );

        // Endpoint đọc: không tạo hồ sơ khách (findOrCreateCustomer) như trước, ownRequest chống IDOR.
        const request = await ownRequest(repository(), userId, requestId);
        return { request: toCustomerRequestDetail(request) };
      },

      // Khách tự hủy đơn khi đơn còn RECEIVED / ASSIGNED / WARRANTY_PENDING, còn hơn 1 giờ tới giờ hẹn và thợ chưa xuất phát;
      // báo thợ, hủy đơn, trả voucher trong ví về cho khách.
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
          await lockRequestRow(repo, requestId);
          const request = await repo.findRequestById(requestId);

          if (!request) {
            throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
          }

          if (String(request.customer_id) !== String(customer.customer_id)) {
            throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
          }

          if (!['RECEIVED', 'ASSIGNED', 'WARRANTY_PENDING'].includes(request.request_status)) {
            throw new AppError(
              409,
              'CANNOT_CANCEL',
              'A request can only be cancelled before the repair starts.'
            );
          }

          // Như app (techPolicy.getCancellationWindowStatus, app 17e42ab): đơn CHƯA có thợ (RECEIVED) khách hủy tự do,
          // kể cả sát giờ / đã qua giờ hẹn. Đơn đã có thợ: còn ≤ 1 giờ tới giờ hẹn (hoặc đã qua) thì phải gọi hotline.
          if (request.preferred_time && request.request_status !== 'RECEIVED') {
            const msLeft = new Date(request.preferred_time).getTime() - Date.now();
            if (msLeft <= CANCEL_CUTOFF_MS) {
              const minsLeft = Math.max(0, Math.floor(msLeft / 60000));
              throw new AppError(409, 'CANCEL_TOO_LATE', msLeft <= 0
                ? 'The appointment time has passed; you cannot cancel this request yourself. Please call the hotline.'
                : `Only ${minsLeft} minutes until the appointment. Requests cannot be cancelled within 1 hour of the appointment; please call the hotline.`);
            }
          }
          // Thợ đã xuất phát / bắt đầu làm thì khách không tự huỷ (như khi sửa đơn), kể cả đơn không có giờ hẹn.
          if (request.request_status === 'ASSIGNED') {
            const job = await dispatch(client).activeAssignment(requestId);
            if (job && (job.travel_started_at || job.visit?.visit_status !== 'SCHEDULED')) {
              throw new AppError(409, 'CANCEL_TOO_LATE', 'The technician has already departed; please call the hotline to cancel.');
            }
          }

          await notifier(client).requestTechnicians(requestId, {
            type: 'REQUEST_CANCELLED', icon: '✖️', title: `Khách đã hủy đơn ${request.request_code}`,
            body: sanitizeRichText(reason).slice(0, 200),
          });
          await repo.cancelRequest({
            requestId,
            customerId: customer.customer_id,
            changedBy: userId,
            reason: sanitizeRichText(reason),
            previousStatus: request.request_status,
          });
          // App: hủy đơn thì voucher trong ví được trả lại.
          const voucherReturned = await billing(client).releaseWalletVoucher(requestId);

          const updated = await repo.findRequestById(requestId, { customerId: customer.customer_id });
          return { request: toCustomerRequestDetail(updated), voucher_returned: voucherReturned };
        });
        log.operation('UPDATE', 'service_request', { action: 'cancel', serviceRequestId: requestId, status: result.request?.request_status });
        return result;
      },

      // Khách hàng duyệt, từ chối hoặc yêu cầu báo giá lại trên App (bảng hrmss.quotation).
      // Chỉ xử lý báo giá SENT mới nhất khi đơn đang ASSIGNED (báo giá trước khi đến) hoặc DIAGNOSED_PENDING_QUOTATION (báo giá tại nhà).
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
          await lockRequestRow(repo, requestId);
          const request = await repo.findRequestById(requestId);

          if (!request) {
            throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
          }
          if (String(request.customer_id) !== String(customer.customer_id)) {
            throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
          }

          const quotation = await repo.findLatestSentQuotation(requestId);
          if (!quotation) {
            throw new AppError(409, 'NO_PENDING_QUOTATION', 'No quotation is pending approval for this request.');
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

          // Báo thợ đang phụ trách (trước khi từ chối làm đóng phân công).
          await notifier(client).requestTechnicians(requestId, {
            type: decision === 'APPROVED' ? 'QUOTATION_APPROVED' : decision === 'REVISE' ? 'QUOTATION_REVISION' : 'QUOTATION_REJECTED',
            icon: decision === 'APPROVED' ? '✅' : decision === 'REVISE' ? '🔄' : '❌',
            title: decision === 'APPROVED'
              ? `Khách đã duyệt báo giá · ${request.request_code}`
              : decision === 'REVISE' ? `Khách yêu cầu báo giá lại · ${request.request_code}` : `Khách từ chối báo giá · ${request.request_code}`,
            body: decision === 'APPROVED'
              ? (isPreVisit ? 'Bạn có thể xuất phát đến nhà khách.' : 'Bắt đầu thực hiện sửa chữa.')
              : (cleanReason || (decision === 'REVISE' ? 'Vui lòng trao đổi với khách và gửi lại báo giá.' : 'The request has been cancelled.')),
          });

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
            // Thợ đã đến kiểm tra mà phí kiểm tra đang cấu hình 0đ thì không được ghi "thợ chưa đến nhà" (sai sự thật).
            const feeText = fee > 0
              ? ` Thu phí kiểm tra tại nhà ${fee.toLocaleString('vi-VN')}đ.`
              : (isOnSite ? ' Thợ đã đến kiểm tra, không thu phí kiểm tra.' : ' Thợ chưa đến nhà nên không thu phí.');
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
          // App: từ chối báo giá (đơn hủy) thì voucher trong ví được trả lại.
          const voucherReturned = isApproved ? false : await billing(client).releaseWalletVoucher(requestId);

          const updated = await repo.findRequestById(requestId, { customerId: customer.customer_id });
          return {
            request: toCustomerRequestDetail(updated),
            inspection_fee: fee.toFixed(2),
            voucher_returned: voucherReturned,
          };
        });
        log.operation('UPDATE', 'quotation', { action: decision.toLowerCase(), serviceRequestId: requestId, status: result.request?.request_status, inspectionFee: result.inspection_fee });
        return result;
      },

      // Khách hàng đánh giá chất lượng dịch vụ sau khi hoàn thành (bảng hrmss.customer_review).
      // Mỗi đơn 1 lần; được đánh giá từ khi thợ làm xong (PENDING_REVIEW...) chứ không đợi COMPLETED; cộng điểm thưởng.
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
          await lockRequestRow(repo, requestId);
          const request = await repo.findRequestById(requestId);

          if (!request) {
            throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
          }
          if (String(request.customer_id) !== String(customer.customer_id)) {
            throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
          }
          if (!['COMPLETED', 'PENDING_REVIEW', 'READY_FOR_ACCEPTANCE', 'PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE'].includes(request.request_status)) {
            throw new AppError(409, 'REQUEST_NOT_COMPLETED', 'A review can only be submitted after the request is completed.');
          }

          const existingReview = await repo.findReviewByRequestId(requestId);
          if (existingReview) {
            throw new AppError(409, 'REVIEW_ALREADY_EXISTS', 'This request has already been reviewed.');
          }

          // Gắn đánh giá cho thợ đã làm đơn để tính điểm sao trung bình của thợ.
          const technicianId = repo.findLatestTechnicianId ? await repo.findLatestTechnicianId(requestId) : null;
          if (technicianId) {
            await notifier(client).users([technicianId], {
              type: 'REVIEW_RECEIVED', icon: '⭐', title: `Khách đánh giá ${data.rating}★ · ${request.request_code}`,
              body: data.review_text ? sanitizeRichText(data.review_text).slice(0, 200) : 'Không có nhận xét.',
            }, requestId);
          }
          await repo.insertReview({
            requestId,
            customerId: customer.customer_id,
            technicianId,
            rating: data.rating,
            reviewText: data.review_text ? sanitizeRichText(data.review_text) : null,
            punctualityRating: data.punctuality_rating ?? null,
            attitudeRating: data.attitude_rating ?? null,
            expertiseRating: data.expertise_rating ?? null,
          });
          // +20 điểm như app; mỗi đơn chỉ 1 lần (đã chặn đánh giá trùng ở trên + unique index trong DB).
          if (repo.insertPointTransaction) {
            await repo.insertPointTransaction({
              customer_id: customer.customer_id,
              reason_type: 'REVIEW',
              points_delta: REVIEW_BONUS_POINTS,
              title: `Đánh giá đơn ${request.request_code}`,
              request_id: requestId,
              created_by: userId,
            });
          }

          const updated = await repo.findRequestById(requestId, { customerId: customer.customer_id });
          return { request: toCustomerRequestDetail(updated) };
        });
        log.operation('CREATE', 'customer_review', { serviceRequestId: requestId });
        return result;
      },

      // Theo dõi thợ của đơn: thông tin thợ, mốc hành trình, vị trí (chỉ khi đang đến), tiến độ.
      async getTracking(userId, rawRequestId) {
        const { id: requestId } = parseOrThrow(requestIdParamSchema, { id: rawRequestId }, 'Invalid request ID.', 'params');
        const repo = repository();
        const [customer, request] = await Promise.all([
          repo.findCustomerByUserId(userId),
          repo.findTrackingRequest(requestId),
        ]);
        if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
        if (!customer || String(request.customer_id) !== String(customer.customer_id)) {
          throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
        }
        const t = await repo.findTracking(requestId);
        const base = {
          request_id: toId(request.request_id),
          request_status: request.request_status,
          arrival_confirmation_requests: (t?.arrivalAssignments ?? [])
            .filter((a) => isArrivalConfirmationPending(a, a.visit_status, request.request_status))
            .map((a) => ({
              assignment_id: toId(a.assignment_id),
              technician_id: toId(a.technician_id),
              requested_at: isoOrNull(a.arrival_confirmation_requested_at),
            })),
          // Tọa độ nhà khách chụp lúc đặt (null = địa chỉ chưa có tọa độ), để app vẽ điểm đến / tính quãng đường.
          destination: toGeoPoint(request.service_latitude, request.service_longitude),
        };
        if (!t) return { ...base, technician: null, support_technicians: [], journey: null, location: null, progress: [] };

        const a = t.assignment;
        const active = a.assignment_status === 'ACTIVE';
        // Thợ vừa nộp biên bản (có completed_at) và đơn đang chờ thanh toán / nghiệm thu:
        // vẫn cho khách gọi thợ để trao đổi thanh toán & bàn giao; đơn đã đóng (COMPLETED/CANCELLED) hoặc thợ bị đổi (không có completed_at) thì ẩn SĐT.
        const awaitingSettlement = Boolean(a.completed_at)
          && ['PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE', 'READY_FOR_ACCEPTANCE'].includes(request.request_status);
        const onTheWay = active && Boolean(a.travel_started_at) && !a.arrived_at;
        const loc = t.location;
        const locationFresh = loc?.location_sharing_enabled && loc.latitude != null
          && (!loc.location_session_expires_at || new Date(loc.location_session_expires_at) > new Date());
        // Avatar do server lưu (storage key) -> URL xem ảnh; link http(s) cũ giữ nguyên; giá trị khác bỏ.
        const avatarRef = t.profile?.ava_storage_reference;
        const avatar = isStorageKey(avatarRef) ? toMediaUrl(avatarRef) : isSafeHttpUrl(avatarRef) ? avatarRef : null;
        const ratingCount = Number(t.rating?.count || 0);
        return {
          ...base,
          technician: {
            technician_id: toId(a.technician_id),
            full_name: t.profile?.full_name ?? null,
            // Chỉ lộ SĐT thợ khi thợ còn đang phục vụ đơn hoặc đơn đang chờ thanh toán / nghiệm thu sau khi thợ hoàn thành.
            phone: (active || awaitingSettlement) ? (t.profile?.phone ?? null) : null,
            avatar_url: avatar,
            rating_average: t.rating?.avg != null ? Math.round(Number(t.rating.avg) * 10) / 10 : null,
            rating_count: ratingCount,
            // "% Hài lòng" như app: số đánh giá 5 sao / tổng đánh giá; chưa có đánh giá = null.
            satisfaction_percent: ratingCount ? Math.round((Number(t.rating?.five_star || 0) / ratingCount) * 100) : null,
          },
          // Thợ phụ đang làm cùng (đơn nhiều loại dịch vụ): không trả SĐT, khách liên hệ qua thợ chính.
          support_technicians: (t.supports || []).map((s) => ({
            technician_id: toId(s.technician_id),
            full_name: s.full_name,
            rating_average: s.rating_avg != null ? Math.round(Number(s.rating_avg) * 10) / 10 : null,
            category_ids: s.category_ids.map(toId),
          })),
          journey: {
            assignment_status: a.assignment_status,
            assigned_at: isoOrNull(a.assigned_at),
            travel_started_at: isoOrNull(a.travel_started_at),
            arrived_at: isoOrNull(a.arrived_at),
            started_at: isoOrNull(a.started_at),
            completed_at: isoOrNull(a.completed_at),
            on_the_way: onTheWay,
          },
          // Vị trí trực tiếp chỉ trả khi thợ đang trên đường tới nhà khách.
          location: onTheWay && locationFresh ? {
            latitude: Number(loc.latitude),
            longitude: Number(loc.longitude),
            accuracy: loc.location_accuracy == null ? null : Number(loc.location_accuracy),
            recorded_at: isoOrNull(loc.location_recorded_at),
          } : null,
          progress: (t.progress || []).map((p) => ({
            progress_percent: Number(p.progress_percent), note: p.note ?? null, recorded_at: isoOrNull(p.recorded_at),
          })),
        };
      },

      // Sửa / đổi lịch đơn: khi chưa có thợ (RECEIVED) hoặc đã có thợ nhưng thợ chưa xuất phát (ASSIGNED).
      // Còn ≤ 1 giờ tới giờ hẹn thì không sửa được gì (như hủy đơn). Đã có thợ thì không đổi thợ chỉ định.
      async updatePendingRequest(userId, rawRequestId, input) {
        const { id: requestId } = parseOrThrow(requestIdParamSchema, { id: rawRequestId }, 'Invalid request ID.', 'params');
        const data = parseOrThrow(updatePendingRequestSchema, input, 'Invalid request update data.', 'body');
        const result = await transaction(async (client) => {
          const repo = repository(client);
          await lockRequestRow(repo, requestId);
          const request = await ownRequest(repo, userId, requestId);
          if (!EDITABLE_STATUSES.includes(request.request_status)) {
            throw new AppError(409, 'CANNOT_EDIT', 'A request can only be edited before the technician departs.');
          }
          if (request.preferred_time && new Date(request.preferred_time).getTime() - Date.now() <= CANCEL_CUTOFF_MS) {
            throw new AppError(409, 'EDIT_TOO_LATE', 'Requests cannot be changed within 1 hour of the appointment; please call the hotline.');
          }
          const assigned = request.request_status === 'ASSIGNED';
          if (assigned) {
            const job = await dispatch(client).activeAssignment(requestId);
            if (job && (job.travel_started_at || job.visit?.visit_status !== 'SCHEDULED')) {
              throw new AppError(409, 'CANNOT_EDIT', 'The technician has already departed; please call the hotline.');
            }
            // FE gửi lại cả form: chỉ chặn khi thật sự đổi thợ chỉ định.
            if (data.preferred_technician_code !== undefined
              && (data.preferred_technician_code || null) !== (request.preferred_technician_code || null)) {
              throw new AppError(409, 'CANNOT_EDIT', 'The technician cannot be changed after assignment.');
            }
          }
          if (data.preferred_time !== undefined && new Date(data.preferred_time).getTime() - Date.now() <= CANCEL_CUTOFF_MS) {
            throw new AppError(400, 'VALIDATION_ERROR', 'The new appointment must be more than 1 hour from now.',
              [{ field: 'preferred_time', message: 'Too soon.' }]);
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
          // Giờ hẹn mới không được rơi vào Chủ nhật / ngày lễ hay ngoài khung nhận lịch.
          if (data.preferred_time !== undefined) await workingDays(client).assertSchedulable(start);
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
          const previousTime = request.preferred_time;
          const changed = await repo.updatePendingRequest(requestId, request.customer_id, fields, visitFields, EDITABLE_STATUSES);
          if (!changed) throw new AppError(409, 'CANNOT_EDIT', 'A request can only be edited before the technician departs.');
          // Đã có thợ mà đổi giờ: thợ rảnh ở giờ mới thì giữ, trùng lịch thì phân lại thợ.
          const reschedule = assigned && visitFields && !sameMoment(start, previousTime)
            ? await dispatch(client).afterReschedule(requestId, { actorId: userId, timeText: formatVnTime(start) })
            : null;
          const updated = await repo.findRequestById(requestId, { customerId: request.customer_id });
          return {
            request: toCustomerRequestDetail(updated),
            ...(reschedule ? { technician_kept: reschedule.kept, reassigned: reschedule.reassigned } : {}),
          };
        });
        log.operation('UPDATE', 'service_request', { action: result.technician_kept === undefined ? 'edit_pending' : 'reschedule', serviceRequestId: requestId });
        return result;
      },

      // Sửa địa chỉ trong sổ của khách; sửa số nhà/đường thì ghép lại địa chỉ đầy đủ theo phường/xã.
      async updateAddress(userId, rawAddressId, input) {
        const { id: addressId } = parseOrThrow(addressIdParamSchema, { id: rawAddressId }, 'Invalid address ID.', 'params');
        const data = parseOrThrow(updateAddressSchema, input, 'Invalid address.', 'body');
        const { result, phoneFilled } = await transaction(async (client) => {
          const repo = repository(client);
          const customer = await repo.findCustomerByUserId(userId);
          const existing = customer && await repo.findAddressById(addressId, customer.customer_id);
          if (!existing) throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Address not found.');
          const fields = { ...data };
          if (fields.address_text !== undefined) {
            // Chỉ sửa số nhà/đường thì giữ phường/xã đang lưu.
            const wardCode = data.ward_code !== undefined ? data.ward_code : existing.ward_code;
            Object.assign(fields, prepareAddress({ address_text: fields.address_text, ward_code: wardCode ?? null }));
          }
          const updated = await repo.updateAddress(addressId, customer.customer_id, fields);
          // Tên / SĐT sau khi sửa (sửa một phần thì lấy giá trị đang lưu).
          const filled = await fillMissingPhoneFromAddress(repo, userId, customer, {
            contact_name: updated?.contact_name ?? existing.contact_name,
            contact_phone: updated?.contact_phone ?? existing.contact_phone,
          });
          return { result: { address: toAddressDto(updated) }, phoneFilled: filled };
        });
        log.operation('UPDATE', 'service_address', { addressId });
        if (phoneFilled) log.operation('UPDATE', 'user_information', { action: 'phone_from_address', userId });
        return result;
      },

      // Xóa địa chỉ trong sổ của khách (không thấy -> 404).
      async deleteAddress(userId, rawAddressId) {
        const { id: addressId } = parseOrThrow(addressIdParamSchema, { id: rawAddressId }, 'Invalid address ID.', 'params');
        const result = await transaction(async (client) => {
          const repo = repository(client);
          const customer = await repo.findCustomerByUserId(userId);
          const deleted = customer ? await repo.deleteAddress(addressId, customer.customer_id) : 0;
          if (!deleted) throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Address not found.');
          return { address_id: toId(addressId), deleted: true };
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
      throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
    }
    return request;
  }
}

