// Bộ ghi log dạng JSON: ghi lại thao tác quan trọng (tạo / sửa / hủy đơn) để tra soát sau này.
import { logger } from '../../shared/utils/logger.js';
// Lớp lỗi chuẩn của dự án: mang mã HTTP + mã lỗi (vd. REQUEST_NOT_FOUND) để app nhận lỗi thống nhất.
import { AppError } from '../../shared/utils/app-error.js';
// Chạy nhiều lệnh DB trong 1 giao dịch (transaction) = làm hết hoặc không làm gì (lỗi giữa chừng thì hoàn tác).
import { withTransaction } from '../../db/transaction.js';
// sanitizeRichText: lọc bỏ mã độc (<script>, javascript:...) trong chữ khách nhập; isSafeHttpUrl: chỉ nhận link http(s) an toàn.
import { sanitizeRichText, isSafeHttpUrl } from '../../shared/utils/security.js';
// isStorageKey: kiểm tra có phải khóa ảnh do server lưu; toMediaUrl: đổi khóa ảnh thành đường dẫn xem ảnh.
import { isStorageKey, toMediaUrl } from '../../shared/utils/media-url.js';
// Cấu hình môi trường (.env); ở đây dùng phí kiểm tra tại nhà INSPECTION_FEE_VND.
import { env } from '../../config/env.js';
// Tầng truy vấn DB của đơn khách: mọi câu truy vấn nằm ở repository, service không viết SQL.
import { createCustomerRequestsRepository } from './customer-requests.repository.js';
// tierForPoints: tìm hạng thành viên theo điểm tích lũy; REVIEW_BONUS_POINTS: điểm thưởng khi khách đánh giá (20).
import { tierForPoints, REVIEW_BONUS_POINTS } from '../../shared/constants/loyalty.js';
// Bộ gửi thông báo trong app (cho khách / thợ); đặt tên defaultNotifier để test thay bằng bản giả.
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
// Nghiệp vụ tiền của module billing: tính tiền lúc đặt, áp voucher, trả voucher về ví.
import { createBillingOps } from '../billing/billing.service.js';
// Tầng DB của billing, truyền vào createBillingOps.
import { createBillingRepository } from '../billing/billing.repository.js';
// normalizeServiceAddress: ghép địa chỉ Hà Nội theo phường/xã và chặn địa chỉ ngoài vùng; findHanoiWard: tra tên phường/xã theo mã.
import { normalizeServiceAddress, findHanoiWard } from '../locations/locations.service.js';
// Đổi vĩ độ / kinh độ từ DB thành { latitude, longitude } dạng số (thiếu 1 trong 2 -> null).
import { toGeoPoint } from '../../shared/utils/geo.js';
// Bộ phân việc mặc định: tự gán thợ, xem phân công đang chạy, xử lý khi khách đổi giờ hẹn.
import { defaultDispatch } from '../dispatch/dispatch.service.js';
// Các hàm luật bảo hành (file warranty-policy.js):
import {
  // xét đơn còn được bảo hành không + các ngày / ca đặt được.
  evaluateWarrantyEligibility,
  // số ngày bảo hành của đơn = số lớn nhất trong các dịch vụ có bảo hành.
  warrantyDaysForServices,
  // tạo mã bảo hành "BH-" + mã đơn gốc.
  warrantyCodeOf,
  // các ca còn đặt được trong 1 ngày khi đặt lịch bảo hành.
  warrantySlotsForDate,
  // đổi ngày + ca (vd. "08h00 - 10h00") sang giờ bắt đầu / kết thúc để lưu DB.
  parseSlotRangeUtc,
  // danh sách id các ca làm việc hợp lệ.
  WORKING_SLOT_IDS,
} from './warranty-policy.js';
// Mapper = chọn đúng các trường trả về app (không lộ cột nội bộ):
import {
  // dạng tóm tắt cho màn danh sách đơn.
  toCustomerRequestSummary,
  // dạng đầy đủ cho màn chi tiết đơn.
  toCustomerRequestDetail,
} from './customer-requests.mapper.js';
// Các khuôn kiểm tra dữ liệu app gửi lên (Zod), mỗi API một khuôn:
import {
  // đặt đơn mới.
  createCustomerRequestSchema,
  // xem trước tiền.
  quotePreviewSchema,
  // hủy đơn (lý do hủy).
  cancelCustomerRequestSchema,
  // bộ lọc danh sách đơn.
  customerRequestListQuerySchema,
  // id đơn trên URL.
  requestIdParamSchema,
  // thêm địa chỉ mới.
  newAddressSchema,
  // trả lời báo giá.
  quotationDecisionSchema,
  // đánh giá thợ.
  customerReviewSchema,
  // yêu cầu bảo hành.
  warrantyRequestSchema,
  // số lượng tối đa của 1 dịch vụ trong đơn (20).
  MAX_SERVICE_QUANTITY,
  // sửa địa chỉ.
  updateAddressSchema,
  // id địa chỉ trên URL.
  addressIdParamSchema,
  // sửa đơn còn chờ.
  updatePendingRequestSchema,
} from './customer-requests.validator.js';
// Kiểm tra dữ liệu bằng khuôn Zod; sai thì ném lỗi 400 VALIDATION_ERROR kèm danh sách trường sai.
import { parseOrThrow } from '../../shared/utils/validation.js';

// log = bộ ghi log riêng của module này (gắn nhãn "CustomerRequests" để dễ lọc).
const log = logger.child('CustomerRequests');

// Đổi 1 dòng sổ địa chỉ từ DB sang dạng trả app (chỉ các trường dưới đây).
const toAddressDto = (a) => ({
  // id địa chỉ: số nếu an toàn, quá lớn thì giữ chuỗi để không bị làm tròn sai.
  address_id: Number.isSafeInteger(Number(a.address_id)) ? Number(a.address_id) : String(a.address_id),
  // Địa chỉ chữ + tên, SĐT người liên hệ.
  address_text: a.address_text,
  contact_name: a.contact_name,
  contact_phone: a.contact_phone,
  // Có phải địa chỉ mặc định không (true / false).
  is_default: Boolean(a.is_default),
  // Mã phường/xã (số) + tên phường/xã tra từ mã (không có -> null).
  ward_code: a.ward_code == null ? null : Number(a.ward_code),
  ward_name: a.ward_code == null ? null : (findHanoiWard(a.ward_code)?.name ?? null),
  // Tọa độ nhà khách dạng số (không có -> null).
  latitude: a.latitude == null ? null : Number(a.latitude),
  longitude: a.longitude == null ? null : Number(a.longitude),
});

// Chỉ phục vụ Hà Nội: ghép "<số nhà, đường>, <Phường/Xã>, Thành phố Hà Nội" và chặn địa chỉ ngoài vùng.
const prepareAddress = (data) => {
  // Ghép địa chỉ đầy đủ theo phường/xã (ngoài Hà Nội thì ném lỗi); lấy lại address_text, ward_code đã chuẩn hóa.
  const { address_text, ward_code } = normalizeServiceAddress(data);
  // Trả dữ liệu địa chỉ cũ nhưng thay address_text (đã lọc mã độc) và ward_code đã chuẩn hóa.
  return { ...data, address_text: sanitizeRichText(address_text), ward_code };
};

// Dòng dịch vụ lúc đặt (dùng cho đặt đơn và xem trước tiền):
//  - gộp dòng trùng dịch vụ (app cũ gửi lặp lại theo số lượng) -> 1 dòng có quantity,
//    vì service_request_service có UNIQUE (request_id, service_id);
//  - kiểm tra dịch vụ còn bán & chụp tên, giá hiện tại;
//  - số ngày bảo hành của đơn = số lớn nhất của các dịch vụ có bảo hành (không có -> null, đơn không bảo hành).
// repo = tầng DB đang dùng; items = các dòng dịch vụ app gửi (đã qua khuôn Zod).
async function snapshotBookingLines(repo, items) {
  // merged = bảng gộp: khóa là service_id, giá trị là dòng đã cộng dồn số lượng.
  const merged = new Map();
  // Duyệt từng dòng dịch vụ app gửi.
  for (const it of items) {
    // key = service_id dạng chuỗi để so khớp.
    const key = String(it.service_id);
    // prev = dòng cùng dịch vụ đã gặp trước đó (nếu có).
    const prev = merged.get(key);
    // Đã có dòng cùng dịch vụ -> cộng thêm số lượng vào dòng cũ.
    if (prev) {
      prev.quantity += it.quantity;
      // Dòng cũ chưa có ghi chú mà dòng mới có thì lấy ghi chú của dòng mới.
      if (!prev.notes && it.notes) prev.notes = it.notes;
    } else {
      // Lần đầu gặp dịch vụ này -> tạo dòng mới (không có ghi chú thì null).
      merged.set(key, { service_id: key, quantity: it.quantity, notes: it.notes || null });
    }
  }
  // lines = danh sách dòng sau khi gộp.
  const lines = [...merged.values()];
  // tooMany = dòng đầu tiên có số lượng vượt giới hạn sau khi cộng dồn (nếu có).
  const tooMany = lines.find((l) => l.quantity > MAX_SERVICE_QUANTITY);
  // Có dòng vượt giới hạn -> báo lỗi 400 cho app (khớp ràng buộc số lượng trong DB).
  if (tooMany) {
    throw new AppError(400, 'VALIDATION_ERROR', `Each service allows at most ${MAX_SERVICE_QUANTITY} units.`, [
      { field: 'items', message: `service_id ${tooMany.service_id} exceeds ${MAX_SERVICE_QUANTITY}.` },
    ]);
  }
  // Lấy từ DB các dịch vụ còn đang bán theo danh sách id.
  const activeServices = await repo.findActiveServicesByIds(lines.map((l) => l.service_id));
  // Tìm được ít dịch vụ hơn số dòng -> có dịch vụ không tồn tại hoặc đã ngừng bán -> báo 400.
  if (activeServices.length !== lines.length) {
    throw new AppError(400, 'INVALID_SERVICE', 'One or more services do not exist or are currently unavailable.');
  }
  // serviceMap = bảng tra nhanh dịch vụ theo id.
  const serviceMap = new Map(activeServices.map((s) => [String(s.service_id), s]));
  // warrantyDays = số ngày bảo hành của đơn (lớn nhất trong các dịch vụ có bảo hành, không có -> null).
  const warrantyDays = warrantyDaysForServices(activeServices);
  // snapshot = "chụp" tên và giá hiện tại của từng dịch vụ vào đơn,
  // để sau này đổi giá dịch vụ cũng không làm thay đổi đơn cũ.
  const snapshot = lines.map((l) => {
    // s = thông tin dịch vụ trong DB của dòng này.
    const s = serviceMap.get(l.service_id);
    // Dòng dịch vụ sẽ lưu vào đơn:
    return {
      // id dịch vụ, tên lúc đặt, giá lúc đặt (giá niêm yết base_price).
      service_id: l.service_id,
      service_name_snapshot: s.service_name,
      selected_price: s.base_price,
      // Số lượng và ghi chú (ghi chú đã lọc mã độc).
      quantity: l.quantity,
      notes: l.notes ? sanitizeRichText(l.notes) : null,
    };
  });
  // Trả các dòng đã chụp + số ngày bảo hành.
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
  // Repo thật có lockRequest thì khóa dòng đơn (FOR UPDATE = khóa để người khác phải chờ tới khi giao dịch xong).
  if (typeof repo.lockRequest === 'function') await repo.lockRequest(requestId);
};

// Cột preferred_time lưu tới giây (làm tròn phần mili-giây) nên so lệch < 1 giây, không so bằng tuyệt đối.
// Cả hai trống -> coi là trùng; một bên trống -> khác; còn lại so lệch dưới 1 giây.
const sameMoment = (a, b) => (!a || !b ? !a && !b : Math.abs(new Date(a).getTime() - new Date(b).getTime()) < 1000);
// Biến danh sách id dịch vụ thành 1 chuỗi đã sắp xếp (vd. "1,5,9") để so 2 đơn có cùng bộ dịch vụ không.
const serviceKey = (ids) => ids.map(String).sort().join(',');

// Tạo đơn trong transaction của nơi gọi: dùng chung cho khách đặt trên app và văn phòng đặt hộ (hotline).
// Dòng dịch vụ + tiền lúc đặt (combo, voucher; công thức ở shared/pricing/formulas.js) tính chung với xem trước tiền để hai số luôn khớp.
export function createBookingOps({
  // repository: hàm tạo tầng DB đơn khách (test có thể thay bản giả).
  repository = createCustomerRequestsRepository,
  // billing: hàm tạo nghiệp vụ tiền (tính giá, voucher), dùng chung client của transaction.
  billing = (client) => createBillingOps(createBillingRepository(client)),
  // dispatch: hàm tạo bộ phân việc (tự gán thợ).
  dispatch = defaultDispatch,
} = {}) {
  // Tính tiền lúc đặt: chụp dòng dịch vụ rồi nhờ billing tính tiền hàng, combo, voucher.
  // client = kết nối của transaction đang chạy; customerId dùng để tìm voucher trong ví của khách.
  async function priceBooking(client, repo, items, voucherCode, customerId) {
    // lines = dòng dịch vụ đã chụp tên / giá; warrantyDays = số ngày bảo hành của đơn.
    const { lines, warrantyDays } = await snapshotBookingLines(repo, items);
    // pricing = kết quả tính tiền: amounts (các khoản tiền), voucher (voucher đã chọn), pricing_pending (chưa có công thức).
    const pricing = await billing(client).bookingPricing(
      lines.map((l) => ({ price: Number(l.selected_price), qty: l.quantity })), voucherCode, customerId,
    );
    // Trả dòng dịch vụ, tiền và số ngày bảo hành cho nơi gọi.
    return { lines, pricing, warrantyDays };
  }

  // customer: hồ sơ khách đã có; actorId: người tạo đơn (khách hoặc nhân viên); source: APP | HOTLINE.
  // client = kết nối transaction; data = dữ liệu đặt đơn đã kiểm tra; historyReason = lý do ghi vào lịch sử trạng thái.
  async function book(client, { customer, actorId, data, source = 'APP', historyReason }) {
    // repo = tầng truy vấn DB, dùng chung kết nối của transaction (client) này.
    const repo = repository(client);
    // Hai lần bấm "Đặt" của cùng khách chạy lần lượt, lần sau thấy đơn lần trước (kiểm tra ở bước 3b).
    // lockCustomer = khóa dòng hồ sơ khách (FOR UPDATE) tới khi transaction xong.
    if (typeof repo.lockCustomer === 'function') await repo.lockCustomer(customer.customer_id);

    // 1. Xác định địa chỉ sửa chữa & Snapshot
    // addressText, contactName, contactPhone = địa chỉ và người liên hệ sẽ chụp vào đơn.
    let addressText = '';
    let contactName = '';
    let contactPhone = '';
    let address = null; // dòng sổ địa chỉ, lấy tọa độ nhà khách để chụp vào đơn

    // Khách chọn địa chỉ đã lưu trong sổ địa chỉ.
    if (data.service_address_id) {
      // Tìm địa chỉ theo id VÀ đúng customer_id (không lấy được địa chỉ của người khác).
      address = await repo.findAddressById(data.service_address_id, customer.customer_id);
      // Không thấy (sai id hoặc của khách khác) -> báo 404.
      if (!address) {
        throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Selected service address not found.');
      }
      // Lấy địa chỉ chữ; tên / SĐT liên hệ trống thì dùng tên / SĐT trong hồ sơ khách.
      addressText = address.address_text;
      contactName = address.contact_name || customer.customer_name;
      contactPhone = address.contact_phone || customer.phone;
    } else if (data.new_address) {
      // Khách nhập địa chỉ mới: chuẩn hóa (Hà Nội), lọc mã độc rồi lưu luôn vào sổ địa chỉ.
      address = await repo.createAddress(customer.customer_id, prepareAddress(data.new_address));
      // Dùng địa chỉ + tên + SĐT vừa lưu.
      addressText = address.address_text;
      contactName = address.contact_name;
      contactPhone = address.contact_phone;
    }

    // 2-3. Dòng dịch vụ + tiền lúc đặt + voucher.
    // snapshotItems = dòng dịch vụ đã chụp; pricing = tiền lúc đặt; warrantyDays = số ngày bảo hành.
    const { lines: snapshotItems, pricing, warrantyDays } = await priceBooking(client, repo, data.items, data.voucher_code, customer.customer_id);

    // 3b. Chặn đặt trùng: đơn y hệt (dịch vụ + giờ hẹn + địa chỉ) vừa tạo trong 2 phút, chưa bắt đầu (kể cả đã tự gán thợ).
    // Chỉ chạy khi repo có hàm này (repo giả trong test có thể không có).
    if (typeof repo.findRecentPendingRequests === 'function') {
      // key = chuỗi bộ dịch vụ của đơn đang đặt.
      const key = serviceKey(snapshotItems.map((l) => l.service_id));
      // recent = các đơn của khách vừa tạo trong 2 phút gần đây, chưa bắt đầu.
      const recent = await repo.findRecentPendingRequests(customer.customer_id, DUPLICATE_BOOKING_WINDOW_MS);
      // dup = đơn gần đây trùng cả địa chỉ, giờ hẹn và bộ dịch vụ.
      const dup = recent.find((r) => r.service_address_snapshot === addressText
        && sameMoment(r.preferred_time, data.preferred_time)
        && serviceKey((r.items || []).map((it) => it.service_id)) === key);
      // Trùng -> báo 409 DUPLICATE_REQUEST, kèm id đơn đã có để app mở đơn đó.
      if (dup) {
        throw new AppError(409, 'DUPLICATE_REQUEST', `Request ${dup.request_code} with the same services and time was just created.`,
          [{ field: 'request_id', message: String(dup.request_id) }]);
      }
    }

    // 4. Chụp hạng thành viên lúc đặt: % giảm vật tư theo hạng (số ngày bảo hành theo dịch vụ, xem snapshotBookingLines).
    // tier = hạng thành viên theo tổng điểm tích lũy trọn đời của khách.
    const tier = tierForPoints(customer.lifetime_points ?? 0);

    // DB (chk_request_booking): một nguồn voucher - voucher_id cho mã công khai, customer_voucher_id cho mã trong ví.
    // Có voucher -> chuẩn bị các cột voucher để lưu vào đơn; không có -> object rỗng.
    const voucherFields = pricing.voucher ? {
      // Mã công khai: lưu voucher_id của mẫu; dùng voucher trong ví thì để null.
      voucher_id: pricing.voucher.wallet ? null : pricing.voucher.template.voucher_id,
      // Voucher trong ví: lưu id dòng ví của khách.
      customer_voucher_id: pricing.voucher.wallet?.customer_voucher_id ?? null,
      // Chụp mã voucher dạng chữ để hiện trên đơn.
      voucher_code_snapshot: voucherCodeOf(pricing.voucher),
    } : {};

    // 5. Sinh mã yêu cầu độc nhất
    // Mã đơn = "REQ-" + 6 số cuối của thời gian hiện tại + 4 số ngẫu nhiên.
    const requestCode = `REQ-${Date.now().toString().slice(-6)}${Math.floor(1000 + Math.random() * 9000)}`;
    // Đổi giờ hẹn bắt đầu / kết thúc từ chuỗi sang Date; không gửi -> null.
    const preferredTime = data.preferred_time ? new Date(data.preferred_time) : null;
    const preferredTimeEnd = data.preferred_time_end ? new Date(data.preferred_time_end) : null;

    // 6. Lưu Service Request, Visit #1 và Lịch sử trạng thái (kèm tiền lúc đặt nếu đã có công thức).
    // Lưu đơn + dòng dịch vụ + lượt đến đầu tiên + lịch sử trong cùng transaction; requestId = id đơn mới.
    const requestId = await repo.insertServiceRequest({
      // Dữ liệu dòng service_request (bảng đơn):
      request: {
        // Mã đơn, khách sở hữu, người tạo (khách hoặc nhân viên), loại đơn thường.
        request_code: requestCode,
        customer_id: customer.customer_id,
        created_by: actorId,
        request_type: 'STANDARD',
        // Chỉ ghi request_source khi khác APP (vd. HOTLINE); đơn đặt trên app không ghi trường này.
        ...(source !== 'APP' ? { request_source: source } : {}),
        // Mô tả lỗi đã lọc mã độc (không có -> null).
        problem_description: data.problem_description ? sanitizeRichText(data.problem_description) : null,
        // Chụp địa chỉ + tọa độ nhà khách vào đơn (sau này sửa sổ địa chỉ cũng không đổi đơn).
        service_address_snapshot: addressText,
        service_latitude: address?.latitude ?? null,
        service_longitude: address?.longitude ?? null,
        // Chụp tên + SĐT người liên hệ.
        contact_name_snapshot: contactName,
        contact_phone_snapshot: contactPhone,
        // Khung giờ hẹn.
        preferred_time: preferredTime,
        preferred_time_end: preferredTimeEnd,
        // Loại nhà, cách thanh toán, mã thợ muốn chỉ định (không gửi -> null).
        site_condition: data.site_condition ?? null,
        preferred_payment_method: data.preferred_payment_method ?? null,
        preferred_technician_code: data.preferred_technician_code || null,
        // Hạng thành viên lúc đặt + số ngày bảo hành + % giảm giá vật tư theo hạng.
        customer_tier_code: tier?.tier_code ?? null,
        warranty_days: warrantyDays,
        tier_part_discount_percent: tier?.part_discount_percent ?? 0,
        // Đơn mới luôn bắt đầu ở trạng thái RECEIVED (chờ tiếp nhận).
        request_status: 'RECEIVED',
        // Các cột tiền lúc đặt (nếu đã tính được) và các cột voucher.
        ...(pricing.amounts ?? {}),
        ...voucherFields,
      },
      // Các dòng dịch vụ đã chụp.
      items: snapshotItems,
      // Lượt đến số 1 của thợ, giờ hẹn theo khung khách chọn, trạng thái SCHEDULED (đã lên lịch).
      visit: {
        visit_number: 1,
        scheduled_start: preferredTime,
        scheduled_end: preferredTimeEnd,
        visit_status: 'SCHEDULED',
      },
      // Dòng lịch sử đầu tiên: từ không có -> RECEIVED, ai tạo, lý do.
      history: {
        changed_by: actorId,
        previous_status: null,
        new_status: 'RECEIVED',
        reason: historyReason,
      },
      // procedure: true = chép quy trình mẫu của từng dịch vụ vào đơn (các bước thợ phải làm).
      procedure: true,
    });

    // Dùng voucher trong ví -> đánh dấu voucher đã dùng (USED) cho đơn này.
    if (pricing.voucher?.wallet) await billing(client).consumeWalletVoucher(pricing.voucher.wallet, requestId);

    // Thử tự gán thợ ngay; không có thợ phù hợp thì mở đơn cho thợ tự nhận.
    const assignment = await dispatch(client).autoAssign(requestId, { actorId });
    // Đọc lại đơn vừa tạo (kèm dịch vụ, lượt đến, lịch sử) để trả app.
    const created = await repo.findRequestById(requestId, { customerId: customer.customer_id });
    // Trả chi tiết đơn, cờ "chưa có công thức tính tiền" và kết quả phân thợ (đã tự gán? đã mở cho thợ nhận?).
    return {
      request: toCustomerRequestDetail(created), pricing_pending: pricing.pricing_pending,
      dispatch: { auto_assigned: assignment.assigned, opened_to_market: assignment.opened_to_market },
    };
  }

  // Xuất 2 hàm để service của khách và của văn phòng (hotline) dùng chung.
  return { priceBooking, book };
}

// Tạo service đơn sửa chữa của khách (routes.js gọi); các tham số cho phép test thay bằng bản giả.
export function createCustomerRequestsService({
  // transaction: hàm chạy giao dịch DB (mặc định withTransaction).
  transaction = withTransaction,
  // repository: hàm tạo tầng DB đơn khách.
  repository = createCustomerRequestsRepository,
  // inspectionFee: phí kiểm tra tại nhà, thu khi khách từ chối báo giá sau khi thợ đã đến.
  inspectionFee = env.INSPECTION_FEE_VND,
  // notifier: bộ gửi thông báo trong app.
  notifier = defaultNotifier,
  // Voucher, tiền lúc đặt, trả voucher về ví (module billing, cùng transaction).
  billing = (client) => createBillingOps(createBillingRepository(client)),
  // Tự gán thợ ngay khi đặt đơn (module dispatch); không gán được thì mở cho thợ tự nhận.
  dispatch = defaultDispatch,
} = {}) {
  // Tạo 2 hàm dùng chung: priceBooking (tính tiền) và book (tạo đơn).
  const { priceBooking, book } = createBookingOps({ repository, billing, dispatch });

  // Các hàm nghiệp vụ mà routes / controller gọi.
  return {
      // Khách đặt đơn mới trên app (POST /customer/requests). userId lấy từ token; input = req.body.
      async createRequest(userId, input) {
        // Kiểm tra dữ liệu đặt đơn theo khuôn; sai thì báo 400.
        const data = parseOrThrow(
          createCustomerRequestSchema,
          input,
          'Invalid booking data.',
          'body'
        );

        // Chạy toàn bộ việc tạo đơn trong 1 transaction (lỗi giữa chừng thì hoàn tác hết).
        const result = await transaction(async (client) => {
          // repo = tầng truy vấn DB, dùng chung kết nối của transaction (client) này.
          const repo = repository(client);
          // Repo có hàm kiểm tra email thì bắt buộc khách đã xác thực email mới được đặt đơn.
          if (repo.isCustomerEmailVerified) {
            // verified = email của tài khoản đã xác thực chưa.
            const verified = await repo.isCustomerEmailVerified(userId);
            // Chưa xác thực -> báo 403 EMAIL_NOT_VERIFIED.
            if (!verified) {
              throw new AppError(
                403,
                'EMAIL_NOT_VERIFIED',
                'Your email address has not been verified. Please verify your email before booking a service.'
              );
            }
          }
          // Lấy hồ sơ khách; chưa có thì tạo mới (SĐT lấy từ thông tin tài khoản, thiếu thì lấy SĐT của địa chỉ mới).
          const customer = await repo.findOrCreateCustomer(userId, data.new_address?.contact_phone || '');
          // Gọi book để tạo đơn; người tạo là chính khách, lý do lịch sử ghi "tạo qua ứng dụng".
          return book(client, { customer, actorId: userId, data, historyReason: 'Khách hàng tạo đơn qua ứng dụng' });
        });
        // Ghi log thao tác (chỉ id + trạng thái, không ghi dữ liệu cá nhân) để tra soát sau này.
        log.operation('CREATE', 'service_request', { serviceRequestId: result.request?.request_id, status: result.request?.request_status });
        // Trả kết quả cho controller để gửi về app.
        return result;
      },

      // Xem trước tiền ở màn đặt lịch: cùng cách tính với createRequest (combo, voucher), không lưu gì.
      // Voucher sai / hết hạn / không áp được trả cùng mã lỗi như lúc đặt để app báo ngay.
      // Gọi từ POST /customer/requests/quote-preview; input = { items, voucher_code }.
      async quotePreview(userId, input) {
        // Kiểm tra dữ liệu theo khuôn xem trước tiền.
        const data = parseOrThrow(quotePreviewSchema, input, 'Invalid quote preview data.', 'body');
        // Chạy trong 1 transaction; chỉ tính tiền, không tạo đơn (có thể tạo hồ sơ khách nếu chưa có).
        return transaction(async (client) => {
          // repo = tầng truy vấn DB, dùng chung kết nối của transaction (client) này.
          const repo = repository(client);
          // Lấy (hoặc tạo) hồ sơ khách để biết điểm, hạng và voucher trong ví.
          const customer = await repo.findOrCreateCustomer(userId);
          // Tính tiền y như lúc đặt thật.
          const { lines, pricing, warrantyDays } = await priceBooking(client, repo, data.items, data.voucher_code, customer.customer_id);
          // tier = hạng thành viên hiện tại của khách.
          const tier = tierForPoints(customer.lifetime_points ?? 0);
          // amounts = các khoản tiền; chưa có công thức tính thì dùng object rỗng (các số = 0).
          const amounts = pricing.amounts ?? {};
          // Trả bảng tạm tính cho app.
          return {
            // Từng dòng: id, tên, đơn giá, số lượng, thành tiền (= đơn giá × số lượng).
            lines: lines.map((l) => ({
              service_id: safeIdOut(l.service_id),
              service_name: l.service_name_snapshot,
              unit_price: Number(l.selected_price),
              quantity: l.quantity,
              line_total: Number(l.selected_price) * l.quantity,
            })),
            // Tiền hàng, giảm giá sản phẩm, giảm giá combo + tên combo (thiếu -> 0 / null).
            goods_amount: amounts.goods_amount ?? 0,
            product_discount_amount: amounts.product_discount_amount ?? 0,
            combo_discount_amount: amounts.combo_discount_amount ?? 0,
            combo_label: amounts.combo_label ?? null,
            // Mã voucher đã áp + số tiền voucher giảm.
            voucher_code: voucherCodeOf(pricing.voucher),
            voucher_discount_amount: amounts.voucher_discount_amount ?? 0,
            // Tổng tạm tính sau giảm giá.
            estimated_total: amounts.estimated_total ?? 0,
            // true = hệ thống chưa có công thức tính tiền (các số đang là 0).
            pricing_pending: pricing.pricing_pending,
            // Số ngày bảo hành theo dịch vụ (null = đơn không có bảo hành); tier.warranty_days giữ cùng giá trị cho app cũ.
            warranty_days: warrantyDays,
            // Thông tin hạng: mã hạng, số ngày bảo hành, % giảm giá vật tư.
            tier: {
              tier_code: tier.tier_code,
              warranty_days: warrantyDays,
              part_discount_percent: tier.part_discount_percent ?? 0,
            },
          };
        });
      },

      // Yêu cầu bảo hành (app: requestWarranty / warrantyInfo). Điều kiện giống app:
      // đơn thường của chính khách, đã COMPLETED, còn trong số ngày bảo hành chụp lúc đặt, chưa có đơn bảo hành đang mở.
      // Kiểm tra điều kiện bảo hành + trả về danh sách ngày/ca khả dụng theo giờ máy chủ (VN UTC+7).
      // Gọi từ GET /customer/requests/:id/warranty-eligibility; rawRequestId = id đơn gốc trên URL (chưa kiểm tra).
      async getWarrantyEligibility(userId, rawRequestId) {
        // Kiểm tra id hợp lệ; originalId = id đơn gốc.
        const { id: originalId } = parseOrThrow(requestIdParamSchema, { id: rawRequestId }, 'Invalid request ID.', 'params');
        // repo không truyền client: chỉ đọc DB nên không cần transaction.
        const repo = repository();
        // Lấy hồ sơ khách (customer) của tài khoản đang đăng nhập; chưa có thì tự tạo.
        const customer = await repo.findOrCreateCustomer(userId);
        // Tìm đơn theo id VÀ đúng khách này (không xem được đơn người khác).
        const original = await repo.findRequestById(originalId, { customerId: customer.customer_id });
        // Không tìm thấy đơn -> báo 404 REQUEST_NOT_FOUND.
        if (!original) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
        // open = đơn bảo hành đang mở của đơn gốc (nếu có).
        const open = await repo.findOpenWarrantyOf(original.request_id);
        // Xét điều kiện bảo hành theo luật trong warranty-policy.js.
        const result = evaluateWarrantyEligibility(original, { openWarranty: open });
        // Bỏ trường nội bộ untilUtc; phần còn lại (publicEligibility) trả cho app.
        const { untilUtc: _until, ...publicEligibility } = result;
        // Trả kết quả: được bảo hành không, lý do, ngày / ca đặt được.
        return publicEligibility;
      },

      // Tạo đơn WARRANTY trỏ về đơn gốc, giữ địa chỉ và dịch vụ của đơn gốc, giá 0đ.
      // Gọi từ POST /customer/requests/:id/warranty; input = mô tả lỗi, ngày, ca, SĐT, địa chỉ...
      async requestWarranty(userId, rawRequestId, input) {
        // Kiểm tra id đơn gốc trên URL.
        const { id: originalId } = parseOrThrow(requestIdParamSchema, { id: rawRequestId }, 'Invalid request ID.', 'params');
        // Kiểm tra dữ liệu bảo hành; app không gửi body thì coi là object rỗng.
        const data = parseOrThrow(warrantyRequestSchema, input ?? {}, 'Invalid warranty data.', 'body');

        // Làm trong 1 transaction: tạo đơn bảo hành trọn vẹn hoặc không tạo gì.
        return transaction(async (client) => {
          // repo = tầng truy vấn DB, dùng chung kết nối của transaction (client) này.
          const repo = repository(client);
          // Lấy hồ sơ khách (customer) của tài khoản đang đăng nhập; chưa có thì tự tạo.
          const customer = await repo.findOrCreateCustomer(userId);
          // Khóa dòng đơn gốc (FOR UPDATE): 2 yêu cầu bảo hành cùng lúc phải chạy lần lượt.
          await lockRequestRow(repo, originalId);
          // Đơn gốc phải thuộc đúng khách này.
          const original = await repo.findRequestById(originalId, { customerId: customer.customer_id });
          // Không tìm thấy đơn -> báo 404 REQUEST_NOT_FOUND.
          if (!original) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');

          // Đơn bảo hành đang mở của đơn gốc (để chặn gửi trùng).
          const open = await repo.findOpenWarrantyOf(original.request_id);
          // now = thời điểm hiện tại, dùng chung cho mọi phép kiểm tra bên dưới cho khớp nhau.
          const now = new Date();
          // Xét điều kiện bảo hành tại thời điểm now.
          const eligibility = evaluateWarrantyEligibility(original, { openWarranty: open, now });
          // Không đủ điều kiện -> ném lỗi với mã lý do tương ứng.
          if (!eligibility.eligible) {
            // Đã có đơn bảo hành đang mở -> 409, kèm id đơn đang mở.
            if (eligibility.reason_code === 'WARRANTY_ALREADY_OPEN') {
              throw new AppError(409, 'WARRANTY_ALREADY_OPEN', eligibility.message,
                [{ field: 'request_id', message: eligibility.open_request_id }]);
            }
            // Ngày cuối bảo hành đã quá giờ nhận -> 400.
            if (eligibility.reason_code === 'WARRANTY_FINAL_DAY_CUTOFF') {
              throw new AppError(400, 'WARRANTY_FINAL_DAY_CUTOFF', eligibility.message);
            }
            // Các lý do khác (hết hạn, chưa bắt đầu, không có bảo hành...) -> 409.
            throw new AppError(409, eligibility.reason_code, eligibility.message);
          }

          // Ngày hẹn và ca hẹn phải đi cùng nhau: gửi một mà thiếu cái kia -> 400.
          if (Boolean(data.scheduled_date) !== Boolean(data.time_slot)) {
            throw new AppError(400, 'VALIDATION_ERROR', 'Both scheduled_date and time_slot are required when scheduling a warranty visit.');
          }

          // Giờ bắt đầu / kết thúc lượt bảo hành; khách không hẹn thì để null.
          let scheduledStart = null;
          let scheduledEnd = null;
          // Khách có chọn ngày + ca -> kiểm tra hợp lệ.
          if (data.scheduled_date && data.time_slot) {
            // Ca không nằm trong danh sách ca làm việc -> 400.
            if (!WORKING_SLOT_IDS.includes(data.time_slot)) {
              throw new AppError(400, 'INVALID_TIME_SLOT', 'Invalid time slot.');
            }
            // Ngày cuối bảo hành chỉ được hẹn đúng hôm nay; khác -> 400.
            if (eligibility.is_final_day && data.scheduled_date !== eligibility.server_today) {
              throw new AppError(400, 'WARRANTY_MUST_BE_TODAY', 'On the final day of warranty, the visit must be scheduled for today.');
            }
            // Ngày hẹn phải từ hôm nay tới ngày xa nhất được chọn; ngoài khoảng -> 400.
            if (data.scheduled_date < eligibility.server_today || data.scheduled_date > eligibility.max_selectable_date) {
              throw new AppError(400, 'DATE_OUT_OF_RANGE', 'Selected date is outside the allowed warranty booking range.');
            }
            // Cùng luật với danh sách ca trả cho app: ngày hết hạn bảo hành chỉ nhận ca bắt đầu trước 18h00.
            // validSlots = các ca còn đặt được ở ngày khách chọn.
            const validSlots = warrantySlotsForDate(data.scheduled_date, eligibility.warranty_end_date, now);
            // Ca khách chọn không còn (đã qua / sát giờ / quá 18h ngày cuối) -> 400.
            if (!validSlots.includes(data.time_slot)) {
              throw new AppError(400, 'INVALID_TIME_SLOT', 'The selected time slot is no longer available.');
            }
            // Đổi ngày + ca sang giờ bắt đầu / kết thúc thật để lưu đơn.
            ({ scheduled_start: scheduledStart, scheduled_end: scheduledEnd } = parseSlotRangeUtc(data.scheduled_date, data.time_slot));
          }

          // Mã bảo hành = "BH-" + mã đơn gốc; bảo hành lần 2 trở đi thêm "-2", "-3"... (request_code là UNIQUE).
          // Đơn gốc đã bị khóa ở trên nên hai yêu cầu cùng lúc không lấy trùng số.
          // previousClaims = số đơn bảo hành đã tạo cho đơn gốc.
          const previousClaims = await repo.countWarrantyClaims(original.request_id);
          // Lần đầu: BH-<mã đơn gốc>; từ lần 2: thêm -2, -3...
          const requestCode = warrantyCodeOf(original.request_code) + (previousClaims > 0 ? `-${previousClaims + 1}` : '');
          // Mô tả lỗi: ưu tiên issue_description (app mới), không có thì note (app cũ).
          const rawDescription = data.issue_description ?? data.note ?? null;
          // Lọc mã độc trong mô tả lỗi.
          const sanitizedDesc = rawDescription ? sanitizeRichText(rawDescription) : null;
          // SĐT liên hệ: khách gửi mới thì dùng (đã lọc), không thì lấy SĐT của đơn gốc.
          const contactPhone = data.contact_phone ? sanitizeRichText(data.contact_phone) : original.contact_phone_snapshot;
          // Địa chỉ: khách gửi mới thì dùng (đã lọc), không thì lấy địa chỉ của đơn gốc.
          const contactAddress = data.contact_address ? sanitizeRichText(data.contact_address) : original.service_address_snapshot;

          // Lưu đơn bảo hành mới; requestId = id đơn mới.
          const requestId = await repo.insertServiceRequest({
            // Dữ liệu đơn bảo hành:
            request: {
              // Mã BH, khách, người tạo, loại WARRANTY, trỏ về đơn gốc.
              request_code: requestCode,
              customer_id: customer.customer_id,
              created_by: userId,
              request_type: 'WARRANTY',
              original_request_id: original.request_id,
              // Mô tả lỗi; khách không ghi thì dùng câu mặc định có mã đơn gốc.
              problem_description: sanitizedDesc || `Yêu cầu bảo hành cho đơn ${original.request_code}`,
              // Khung giờ hẹn (null nếu khách chưa chọn).
              preferred_time: scheduledStart,
              preferred_time_end: scheduledEnd,
              // Địa chỉ + tọa độ nhà (tọa độ lấy từ đơn gốc).
              service_address_snapshot: contactAddress,
              service_latitude: original.service_latitude ?? null,
              service_longitude: original.service_longitude ?? null,
              // Tên liên hệ của đơn gốc, SĐT liên hệ, loại nhà.
              contact_name_snapshot: original.contact_name_snapshot,
              contact_phone_snapshot: contactPhone,
              site_condition: original.site_condition ?? null,
              // App WF4: văn phòng thẩm định hồ sơ trước, duyệt xong mới mở cho thợ (POST /office/requests/:id/warranty-decision).
              request_status: 'WARRANTY_PENDING',
            },
            // Bảo hành miễn phí: chỉ giữ tên dịch vụ để thợ biết làm gì.
            items: (original.items || []).map((it) => ({
              // Giữ id + tên dịch vụ, giá 0đ, số lượng như đơn gốc (thiếu -> 1), ghi chú "Bảo hành".
              service_id: it.service_id,
              service_name_snapshot: it.service_name_snapshot,
              selected_price: 0,
              quantity: it.quantity || 1,
              notes: 'Bảo hành',
            })),
            // Lượt đến số 1 theo giờ hẹn bảo hành.
            visit: { visit_number: 1, scheduled_start: scheduledStart, scheduled_end: scheduledEnd, visit_status: 'SCHEDULED' },
            // Lịch sử đầu tiên: -> WARRANTY_PENDING, lý do có mã đơn gốc.
            history: {
              changed_by: userId,
              previous_status: null,
              new_status: 'WARRANTY_PENDING',
              reason: `Khách yêu cầu bảo hành đơn ${original.request_code}`,
            },
          });
          // Gửi thông báo trong app cho chính khách: đã gửi yêu cầu bảo hành, văn phòng đang đối soát.
          await notifier(client).users([userId], {
            type: 'WARRANTY_REQUESTED', icon: '🛡️', title: `Đã gửi yêu cầu bảo hành ${requestCode}`,
            body: `Văn phòng HRMSS đang đối soát hồ sơ theo lịch sử đơn ${original.request_code}.`,
          }, requestId);

          // Đọc lại đơn bảo hành vừa tạo để trả app.
          const created = await repo.findRequestById(requestId, { customerId: customer.customer_id });
          // Trả đơn mới + hạn bảo hành + vài thông tin điều kiện.
          return {
            request: toCustomerRequestDetail(created),
            // warranty_until = mốc cuối bảo hành (23:59:59 giờ VN ngày hết hạn) dạng ISO.
            warranty_until: eligibility.untilUtc.toISOString(),
            // Số ngày còn lại, có phải ngày cuối không, ngày hết hạn.
            eligibility: {
              days_remaining: eligibility.days_remaining,
              is_final_day: eligibility.is_final_day,
              warranty_end_date: eligibility.warranty_end_date,
            },
          };
        });
      },

      // Sổ địa chỉ (SUC-010): khách chỉ thấy và thêm địa chỉ của chính mình.
      // Gọi từ GET /customer/addresses.
      async listAddresses(userId) {
        // repo không truyền client: chỉ đọc DB nên không cần transaction.
        const repo = repository();
        // Tìm hồ sơ khách (không tạo mới) nếu repo có hàm này; repo giả trong test thì dùng findOrCreateCustomer.
        const customer = repo.findCustomerByUserId
          ? await repo.findCustomerByUserId(userId)
          : await repo.findOrCreateCustomer(userId);
        // Chưa có hồ sơ khách -> sổ địa chỉ rỗng.
        if (!customer) return { items: [] };
        // Lấy các địa chỉ của khách (địa chỉ mặc định đứng đầu).
        const rows = await repo.listAddresses(customer.customer_id);
        // Đổi từng dòng sang dạng trả app.
        return { items: rows.map(toAddressDto) };
      },

      // Thêm địa chỉ mới vào sổ (POST /customer/addresses).
      async addAddress(userId, input) {
        // Kiểm tra dữ liệu địa chỉ.
        const data = parseOrThrow(newAddressSchema, input, 'Invalid address.', 'body');
        // Chạy trong transaction: bỏ mặc định cũ + thêm địa chỉ mới phải cùng thành công.
        const result = await transaction(async (client) => {
          // repo = tầng truy vấn DB, dùng chung kết nối của transaction (client) này.
          const repo = repository(client);
          // Lấy hồ sơ khách; chưa có thì tạo mới (SĐT lấy từ tài khoản, thiếu thì lấy SĐT liên hệ của địa chỉ).
          const customer = await repo.findOrCreateCustomer(userId, data.contact_phone || '');
          // Chuẩn hóa địa chỉ (Hà Nội, lọc mã độc) rồi lưu.
          const created = await repo.createAddress(customer.customer_id, prepareAddress(data));
          // Trả địa chỉ vừa thêm ở dạng trả app.
          return { address: toAddressDto(created) };
        });
        // Ghi log thao tác (chỉ id + trạng thái, không ghi dữ liệu cá nhân) để tra soát sau này.
        log.operation('CREATE', 'service_address', { addressId: result.address?.address_id });
        // Trả kết quả cho controller để gửi về app.
        return result;
      },

      // Danh sách đơn của khách (GET /customer/requests); query = bộ lọc trên URL.
      async listRequests(userId, query = {}) {
        // Kiểm tra bộ lọc (trạng thái, tìm kiếm, ngày, trang); thiếu thì dùng mặc định.
        const filters = parseOrThrow(
          customerRequestListQuerySchema,
          query,
          'Invalid search parameters.',
          'query'
        );

        // repo không truyền client: chỉ đọc DB nên không cần transaction.
        const repo = repository();
        // Tìm hồ sơ khách (không tạo mới) nếu repo có hàm này; repo giả trong test thì dùng findOrCreateCustomer.
        const customer = repo.findCustomerByUserId
          ? await repo.findCustomerByUserId(userId)
          : await repo.findOrCreateCustomer(userId);
        // Chưa có hồ sơ khách -> trả danh sách rỗng, 1 trang.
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
        // Lấy 1 trang đơn của khách theo bộ lọc + tổng số đơn.
        const result = await repo.listCustomerRequests({
          // Chỉ đơn của khách này; trạng thái / nhóm trạng thái; tìm theo mã đơn (rỗng -> null).
          customerId: customer.customer_id,
          status: filters.status,
          search: filters.search || null,
          // Khoảng ngày tạo đơn + số trang + số dòng mỗi trang.
          from: filters.from,
          to: filters.to,
          page: filters.page,
          limit: filters.limit,
        });

        // total = tổng số đơn khớp bộ lọc (đổi sang số).
        const total = Number(result.total);
        // Trả danh sách tóm tắt + thông tin phân trang.
        return {
          // Mỗi đơn đổi sang dạng tóm tắt (SĐT bị che bớt).
          items: result.items.map(toCustomerRequestSummary),
          // Trang hiện tại, số dòng / trang, tổng số đơn, tổng số trang (ít nhất 1).
          pagination: {
            page: filters.page,
            limit: filters.limit,
            total,
            totalPages: Math.ceil(total / filters.limit) || 1,
          },
        };
      },

      // Chi tiết 1 đơn (GET /customer/requests/:id).
      async getRequestDetail(userId, rawRequestId) {
        // Kiểm tra id đơn trên URL là số nguyên dương; sai thì báo 400, đúng thì requestId = id đơn.
        const { id: requestId } = parseOrThrow(
          requestIdParamSchema,
          { id: rawRequestId },
          'Invalid request ID.',
          'params'
        );

        // Endpoint đọc: không tạo hồ sơ khách (findOrCreateCustomer) như trước, ownRequest chống IDOR.
        const request = await ownRequest(repository(), userId, requestId);
        // Trả chi tiết đầy đủ (SĐT đủ, quy trình, chẩn đoán).
        return { request: toCustomerRequestDetail(request) };
      },

      // Khách hủy đơn (PATCH /customer/requests/:id/cancel); input = { reason }.
      async cancelRequest(userId, rawRequestId, input) {
        // Kiểm tra id đơn trên URL là số nguyên dương; sai thì báo 400, đúng thì requestId = id đơn.
        const { id: requestId } = parseOrThrow(
          requestIdParamSchema,
          { id: rawRequestId },
          'Invalid request ID.',
          'params'
        );
        // Kiểm tra lý do hủy (3..500 ký tự); reason = lý do.
        const { reason } = parseOrThrow(
          cancelCustomerRequestSchema,
          input,
          'Invalid cancellation reason.',
          'body'
        );

        // Hủy đơn trong 1 transaction: đổi trạng thái, hủy lượt đến, trả voucher... cùng thành công hoặc cùng hoàn tác.
        const result = await transaction(async (client) => {
          // repo = tầng truy vấn DB, dùng chung kết nối của transaction (client) này.
          const repo = repository(client);
          // Lấy hồ sơ khách (customer) của tài khoản đang đăng nhập; chưa có thì tự tạo.
          const customer = await repo.findOrCreateCustomer(userId);
          // Khóa dòng đơn (FOR UPDATE) để không đụng độ với thợ đang nhận đơn cùng lúc.
          await lockRequestRow(repo, requestId);
          // Đọc đơn sau khi đã khóa (trạng thái chắc chắn mới nhất).
          const request = await repo.findRequestById(requestId);

          // Không tìm thấy đơn -> báo 404 REQUEST_NOT_FOUND.
          if (!request) {
            throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
          }

          // Đơn không thuộc khách đang đăng nhập -> báo 403 FORBIDDEN (chống thao tác đơn của người khác).
          if (String(request.customer_id) !== String(customer.customer_id)) {
            throw new AppError(403, 'FORBIDDEN', 'You do not have permission to cancel this request.');
          }

          // Chỉ hủy được khi đơn còn chờ: RECEIVED, ASSIGNED hoặc WARRANTY_PENDING; khác -> 409.
          if (!['RECEIVED', 'ASSIGNED', 'WARRANTY_PENDING'].includes(request.request_status)) {
            throw new AppError(
              409,
              'CANNOT_CANCEL',
              'A request can only be cancelled while it is awaiting acceptance.'
            );
          }

          // Như app (techPolicy.getCancellationWindowStatus, app 17e42ab): đơn CHƯA có thợ (RECEIVED) khách hủy tự do,
          // kể cả sát giờ / đã qua giờ hẹn. Đơn đã có thợ: còn ≤ 1 giờ tới giờ hẹn (hoặc đã qua) thì phải gọi hotline.
          // Chỉ xét giờ hẹn khi đơn có giờ hẹn và đã có thợ (không phải RECEIVED).
          if (request.preferred_time && request.request_status !== 'RECEIVED') {
            // msLeft = còn bao nhiêu mili-giây tới giờ hẹn (âm = đã qua giờ).
            const msLeft = new Date(request.preferred_time).getTime() - Date.now();
            // Còn ≤ 1 giờ (hoặc đã qua) -> không cho tự hủy.
            if (msLeft <= CANCEL_CUTOFF_MS) {
              // minsLeft = số phút còn lại (không âm) để ghi vào câu báo.
              const minsLeft = Math.max(0, Math.floor(msLeft / 60000));
              // Báo 409 CANCEL_TOO_LATE; câu báo khác nhau tùy đã qua giờ hẹn hay chưa.
              throw new AppError(409, 'CANCEL_TOO_LATE', msLeft <= 0
                ? 'The appointment time has passed; you cannot cancel this request yourself. Please call the hotline.'
                : `Only ${minsLeft} minutes until the appointment. Requests cannot be cancelled within 1 hour of the appointment; please call the hotline.`);
            }
          }
          // Thợ đã xuất phát / bắt đầu làm thì khách không tự huỷ (như khi sửa đơn), kể cả đơn không có giờ hẹn.
          // Đơn đã có thợ -> kiểm tra thợ đã đi chưa.
          if (request.request_status === 'ASSIGNED') {
            // job = phân công đang chạy của đơn (có giờ xuất phát, trạng thái lượt đến).
            const job = await dispatch(client).activeAssignment(requestId);
            // Thợ đã bấm xuất phát hoặc lượt đến không còn SCHEDULED -> 409, phải gọi hotline.
            if (job && (job.travel_started_at || job.visit?.visit_status !== 'SCHEDULED')) {
              throw new AppError(409, 'CANCEL_TOO_LATE', 'The technician has already departed; please call the hotline to cancel.');
            }
          }

          // Báo cho thợ đang phụ trách: khách đã hủy, kèm lý do (lọc mã độc, tối đa 200 ký tự).
          // Gửi TRƯỚC khi hủy vì bước hủy sẽ đóng phân công (sau đó không còn thợ "đang phụ trách" để báo).
          await notifier(client).requestTechnicians(requestId, {
            type: 'REQUEST_CANCELLED', icon: '✖️', title: `Khách đã hủy đơn ${request.request_code}`,
            body: sanitizeRichText(reason).slice(0, 200),
          });
          // Ghi DB: đóng phân công của thợ, đổi đơn sang CANCELLED_BY_CUSTOMER, hủy lượt đến đã lên lịch, thêm lịch sử.
          await repo.cancelRequest({
            requestId,
            customerId: customer.customer_id,
            changedBy: userId,
            reason: sanitizeRichText(reason),
            previousStatus: request.request_status,
          });
          // App: hủy đơn thì voucher trong ví được trả lại.
          // voucherReturned = true nếu có voucher trong ví được trả lại.
          const voucherReturned = await billing(client).releaseWalletVoucher(requestId);

          // Đọc lại đơn sau khi ghi DB để trả về app trạng thái mới nhất.
          const updated = await repo.findRequestById(requestId, { customerId: customer.customer_id });
          // Trả chi tiết đơn + cờ đã trả voucher.
          return { request: toCustomerRequestDetail(updated), voucher_returned: voucherReturned };
        });
        // Ghi log thao tác (chỉ id + trạng thái, không ghi dữ liệu cá nhân) để tra soát sau này.
        log.operation('UPDATE', 'service_request', { action: 'cancel', serviceRequestId: requestId, status: result.request?.request_status });
        // Trả kết quả cho controller để gửi về app.
        return result;
      },

      // Khách hàng duyệt hoặc từ chối báo giá trên App (bảng hrmss.quotation)
      // Gọi từ POST /customer/requests/:id/quotation-decision; input = { decision, rejection_reason }.
      async decideQuotation(userId, rawRequestId, input) {
        // Kiểm tra id đơn trên URL là số nguyên dương; sai thì báo 400, đúng thì requestId = id đơn.
        const { id: requestId } = parseOrThrow(
          requestIdParamSchema,
          { id: rawRequestId },
          'Invalid request ID.',
          'params'
        );
        // Kiểm tra câu trả lời: decision = APPROVED / REJECTED / REVISE; rejection_reason = lý do (nếu có).
        const { decision, rejection_reason } = parseOrThrow(
          quotationDecisionSchema,
          input,
          'Invalid quotation decision.',
          'body'
        );

        // Làm trong 1 transaction: cập nhật báo giá, trạng thái đơn, lịch sử cùng lúc.
        const result = await transaction(async (client) => {
          // repo = tầng truy vấn DB, dùng chung kết nối của transaction (client) này.
          const repo = repository(client);
          // Lấy hồ sơ khách (customer) của tài khoản đang đăng nhập; chưa có thì tự tạo.
          const customer = await repo.findOrCreateCustomer(userId);
          // Khóa dòng đơn (FOR UPDATE) để chặn bấm duyệt 2 lần cùng lúc.
          await lockRequestRow(repo, requestId);
          // Đọc đơn sau khi đã khóa.
          const request = await repo.findRequestById(requestId);

          // Không tìm thấy đơn -> báo 404 REQUEST_NOT_FOUND.
          if (!request) {
            throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
          }
          // Đơn không thuộc khách đang đăng nhập -> báo 403 FORBIDDEN (chống thao tác đơn của người khác).
          if (String(request.customer_id) !== String(customer.customer_id)) {
            throw new AppError(403, 'FORBIDDEN', 'You do not have permission to respond to the quotation for this request.');
          }

          // quotation = báo giá mới nhất đang ở trạng thái SENT (thợ đã gửi, chờ khách trả lời).
          const quotation = await repo.findLatestSentQuotation(requestId);
          // Không có báo giá chờ duyệt -> 404.
          if (!quotation) {
            throw new AppError(404, 'QUOTATION_NOT_FOUND', 'No quotation is pending approval for this request.');
          }

          // Lý do đã lọc mã độc (không có -> null).
          const cleanReason = rejection_reason ? sanitizeRichText(rejection_reason) : null;
          // isApproved = khách đồng ý báo giá.
          const isApproved = decision === 'APPROVED';
          // Báo giá trước khi thợ xuất phát (đơn ASSIGNED): đồng ý -> thợ mới được đi; từ chối -> huỷ miễn phí.
          // Báo giá sau khi thợ đến kiểm tra (DIAGNOSED_PENDING_QUOTATION): từ chối -> huỷ và thu phí kiểm tra.
          // isPreVisit = báo giá trước khi thợ đi; isOnSite = báo giá sau khi thợ kiểm tra tại nhà.
          const isPreVisit = request.request_status === 'ASSIGNED';
          const isOnSite = request.request_status === 'DIAGNOSED_PENDING_QUOTATION';
          // Đơn không ở 2 trạng thái trên -> không có báo giá nào để trả lời -> 409.
          if (!isPreVisit && !isOnSite) {
            throw new AppError(409, 'INVALID_REQUEST_STATE', 'The request is not awaiting quotation approval.');
          }

          // Báo thợ đang phụ trách (trước khi từ chối làm đóng phân công).
          await notifier(client).requestTechnicians(requestId, {
            // Loại thông báo + biểu tượng theo quyết định (duyệt / báo lại / từ chối).
            type: decision === 'APPROVED' ? 'QUOTATION_APPROVED' : decision === 'REVISE' ? 'QUOTATION_REVISION' : 'QUOTATION_REJECTED',
            icon: decision === 'APPROVED' ? '✅' : decision === 'REVISE' ? '🔄' : '❌',
            // Tiêu đề thông báo, có kèm mã đơn.
            title: decision === 'APPROVED'
              ? `Khách đã duyệt báo giá · ${request.request_code}`
              : decision === 'REVISE' ? `Khách yêu cầu báo giá lại · ${request.request_code}` : `Khách từ chối báo giá · ${request.request_code}`,
            // Nội dung: duyệt -> nhắc thợ xuất phát hoặc bắt đầu sửa; khác -> lý do của khách hoặc câu mặc định.
            body: decision === 'APPROVED'
              ? (isPreVisit ? 'Bạn có thể xuất phát đến nhà khách.' : 'Bắt đầu thực hiện sửa chữa.')
              : (cleanReason || (decision === 'REVISE' ? 'Vui lòng trao đổi với khách và gửi lại báo giá.' : 'The request has been cancelled.')),
          });

          // Yêu cầu báo giá lại: không đổi trạng thái đơn, thợ gửi báo giá mới.
          if (decision === 'REVISE') {
            // Đổi báo giá sang REVISION_REQUESTED kèm ghi chú (lý do của khách hoặc câu mặc định).
            await repo.requestQuotationRevision({
              quotationId: quotation.quotation_id,
              requestId,
              note: cleanReason || 'Khách yêu cầu điều chỉnh hạng mục / chi phí',
            });
            // Đọc lại đơn sau khi ghi DB để trả về app trạng thái mới nhất.
            const updated = await repo.findRequestById(requestId, { customerId: customer.customer_id });
            // Báo giá lại thì không thu phí kiểm tra (0.00).
            return { request: toCustomerRequestDetail(updated), inspection_fee: '0.00' };
          }

          // fee = phí kiểm tra: chỉ thu khi khách TỪ CHỐI báo giá SAU khi thợ đã đến; còn lại 0.
          const fee = !isApproved && isOnSite ? Number(inspectionFee) || 0 : 0;
          // newStatus = trạng thái mới của đơn; historyReason = lý do ghi lịch sử.
          let newStatus;
          let historyReason;
          // Khách đồng ý báo giá:
          if (isApproved) {
            // Trước khi đi: giữ ASSIGNED (thợ được xuất phát); tại nhà: READY_FOR_REPAIR (bắt đầu sửa).
            newStatus = isPreVisit ? 'ASSIGNED' : 'READY_FOR_REPAIR';
            // Lý do lịch sử tương ứng 2 trường hợp.
            historyReason = isPreVisit
              ? 'Khách hàng đồng ý báo giá qua ứng dụng, thợ được phép xuất phát'
              : 'Khách hàng duyệt báo giá phát sinh qua ứng dụng';
          } else {
            // Khách từ chối: đơn bị hủy bởi khách.
            newStatus = 'CANCELLED_BY_CUSTOMER';
            // Câu ghi thêm về phí: có phí thì ghi số tiền, không thì ghi không thu phí.
            const feeText = fee > 0
              ? ` Thu phí kiểm tra tại nhà ${fee.toLocaleString('vi-VN')}đ.`
              : ' Thợ chưa đến nhà nên không thu phí.';
            // Lý do lịch sử = "từ chối báo giá" + lý do của khách (nếu có) + câu về phí.
            historyReason = `Khách hàng từ chối báo giá${cleanReason ? `: ${cleanReason}` : ''}.${feeText}`;
          }

          // Ghi DB: cập nhật báo giá theo quyết định, đổi trạng thái đơn (nếu khác),
          // từ chối thì đóng phân công + hủy lượt đến, rồi thêm lịch sử.
          await repo.decideQuotation({
            // Id báo giá, id đơn, quyết định, lý do từ chối, người quyết định.
            quotationId: quotation.quotation_id,
            requestId,
            decision,
            rejectionReason: cleanReason,
            userId,
            // Trạng thái cũ / mới + lý do lịch sử; cancelVisits = true khi khách từ chối.
            previousStatus: request.request_status,
            newStatus,
            historyReason,
            cancelVisits: !isApproved,
          });
          // App: từ chối báo giá (đơn hủy) thì voucher trong ví được trả lại.
          // Đồng ý -> không trả voucher (false); từ chối -> trả voucher trong ví về (nếu có).
          const voucherReturned = isApproved ? false : await billing(client).releaseWalletVoucher(requestId);

          // Đọc lại đơn sau khi ghi DB để trả về app trạng thái mới nhất.
          const updated = await repo.findRequestById(requestId, { customerId: customer.customer_id });
          // Trả đơn mới nhất, phí kiểm tra (chuỗi 2 số lẻ), cờ đã trả voucher.
          return {
            request: toCustomerRequestDetail(updated),
            inspection_fee: fee.toFixed(2),
            voucher_returned: voucherReturned,
          };
        });
        // Ghi log quyết định (approved / rejected / revise), trạng thái mới và phí kiểm tra.
        log.operation('UPDATE', 'quotation', { action: decision.toLowerCase(), serviceRequestId: requestId, status: result.request?.request_status, inspectionFee: result.inspection_fee });
        // Trả kết quả cho controller để gửi về app.
        return result;
      },

      // Khách hàng đánh giá chất lượng dịch vụ sau khi hoàn thành (bảng hrmss.customer_review)
      // Gọi từ POST /customer/requests/:id/review; input = số sao + nhận xét.
      async submitReview(userId, rawRequestId, input) {
        // Kiểm tra id đơn trên URL là số nguyên dương; sai thì báo 400, đúng thì requestId = id đơn.
        const { id: requestId } = parseOrThrow(
          requestIdParamSchema,
          { id: rawRequestId },
          'Invalid request ID.',
          'params'
        );
        // Kiểm tra dữ liệu đánh giá (1..5 sao, nhận xét tối đa 1000 ký tự).
        const data = parseOrThrow(
          customerReviewSchema,
          input,
          'Invalid review data.',
          'body'
        );

        // Làm trong 1 transaction: lưu đánh giá + cộng điểm cùng thành công hoặc cùng hoàn tác.
        const result = await transaction(async (client) => {
          // repo = tầng truy vấn DB, dùng chung kết nối của transaction (client) này.
          const repo = repository(client);
          // Lấy hồ sơ khách (customer) của tài khoản đang đăng nhập; chưa có thì tự tạo.
          const customer = await repo.findOrCreateCustomer(userId);
          // Khóa dòng đơn (FOR UPDATE) để 2 lần bấm gửi chạy lần lượt (không tạo 2 đánh giá).
          await lockRequestRow(repo, requestId);
          // Đọc đơn sau khi đã khóa.
          const request = await repo.findRequestById(requestId);

          // Không tìm thấy đơn -> báo 404 REQUEST_NOT_FOUND.
          if (!request) {
            throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
          }
          // Đơn không thuộc khách đang đăng nhập -> báo 403 FORBIDDEN (chống thao tác đơn của người khác).
          if (String(request.customer_id) !== String(customer.customer_id)) {
            throw new AppError(403, 'FORBIDDEN', 'You do not have permission to review this request.');
          }
          // Chỉ đánh giá khi thợ đã sửa xong (chờ nghiệm thu / thanh toán / đã hoàn thành); khác -> 409.
          if (!['COMPLETED', 'PENDING_REVIEW', 'READY_FOR_ACCEPTANCE', 'PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE'].includes(request.request_status)) {
            throw new AppError(409, 'REQUEST_NOT_COMPLETED', 'A review can only be submitted after the request is completed.');
          }

          // existingReview = đánh giá đã có của đơn (nếu có).
          const existingReview = await repo.findReviewByRequestId(requestId);
          // Đã đánh giá rồi -> 409 (mỗi đơn chỉ 1 lần).
          if (existingReview) {
            throw new AppError(409, 'REVIEW_ALREADY_EXISTS', 'This request has already been reviewed.');
          }

          // Gắn đánh giá cho thợ đã làm đơn để tính điểm sao trung bình của thợ.
          const technicianId = repo.findLatestTechnicianId ? await repo.findLatestTechnicianId(requestId) : null;
          // Có thợ -> gửi thông báo cho thợ: số sao + trích nhận xét (tối đa 200 ký tự).
          if (technicianId) {
            await notifier(client).users([technicianId], {
              type: 'REVIEW_RECEIVED', icon: '⭐', title: `Khách đánh giá ${data.rating}★ · ${request.request_code}`,
              body: data.review_text ? sanitizeRichText(data.review_text).slice(0, 200) : 'Không có nhận xét.',
            }, requestId);
          }
          // Lưu đánh giá vào bảng customer_review.
          await repo.insertReview({
            // Đơn, khách, thợ được đánh giá, số sao, nhận xét (đã lọc mã độc).
            requestId,
            customerId: customer.customer_id,
            technicianId,
            rating: data.rating,
            reviewText: data.review_text ? sanitizeRichText(data.review_text) : null,
            // Ba điểm phụ: đúng giờ, thái độ, chuyên môn (không gửi -> null).
            punctualityRating: data.punctuality_rating ?? null,
            attitudeRating: data.attitude_rating ?? null,
            expertiseRating: data.expertise_rating ?? null,
          });
          // +20 điểm như app; mỗi đơn chỉ 1 lần (đã chặn đánh giá trùng ở trên + unique index trong DB).
          // Chỉ chạy khi repo có hàm cộng điểm (repo giả trong test có thể không có).
          if (repo.insertPointTransaction) {
            // Thêm 1 dòng vào sổ điểm: lý do REVIEW, +20 điểm, tiêu đề có mã đơn (DB tự cộng vào điểm của khách).
            await repo.insertPointTransaction({
              customer_id: customer.customer_id,
              reason_type: 'REVIEW',
              points_delta: REVIEW_BONUS_POINTS,
              title: `Đánh giá đơn ${request.request_code}`,
              request_id: requestId,
              created_by: userId,
            });
          }

          // Đọc lại đơn sau khi ghi DB để trả về app trạng thái mới nhất.
          const updated = await repo.findRequestById(requestId, { customerId: customer.customer_id });
          // Trả đơn kèm đánh giá vừa lưu.
          return { request: toCustomerRequestDetail(updated) };
        });
        // Ghi log thao tác (chỉ id + trạng thái, không ghi dữ liệu cá nhân) để tra soát sau này.
        log.operation('CREATE', 'customer_review', { serviceRequestId: requestId });
        // Trả kết quả cho controller để gửi về app.
        return result;
      },

      // Theo dõi thợ của đơn: thông tin thợ, mốc hành trình, vị trí (chỉ khi đang đến), tiến độ.
      // Gọi từ GET /customer/requests/:id/tracking (app hiện bản đồ "thợ đang đến").
      async getTracking(userId, rawRequestId) {
        // Kiểm tra id đơn trên URL là số nguyên dương; sai thì báo 400, đúng thì requestId = id đơn.
        const { id: requestId } = parseOrThrow(requestIdParamSchema, { id: rawRequestId }, 'Invalid request ID.', 'params');
        // repo không truyền client: chỉ đọc DB nên không cần transaction.
        const repo = repository();
        // Đơn phải của chính khách (không có -> 404, của người khác -> 403).
        const request = await ownRequest(repo, userId, requestId);
        // t = dữ liệu theo dõi: phân công gần nhất, hồ sơ thợ, vị trí, tiến độ, điểm đánh giá.
        const t = await repo.findTracking(requestId);
        // base = phần luôn trả: id đơn, trạng thái, điểm đến.
        const base = {
          request_id: safeIdOut(request.request_id),
          request_status: request.request_status,
          // Tọa độ nhà khách chụp lúc đặt (null = địa chỉ chưa có tọa độ), để app vẽ điểm đến / tính quãng đường.
          destination: toGeoPoint(request.service_latitude, request.service_longitude),
        };
        // Chưa có phân công thợ -> trả base, phần thợ / hành trình / vị trí để trống.
        if (!t) return { ...base, technician: null, journey: null, location: null, progress: [] };

        // a = phân công (thợ nào làm, các mốc thời gian).
        const a = t.assignment;
        // active = phân công còn đang chạy.
        const active = a.assignment_status === 'ACTIVE';
        // onTheWay = thợ đã bấm xuất phát nhưng chưa tới nơi.
        const onTheWay = active && Boolean(a.travel_started_at) && !a.arrived_at;
        // loc = vị trí GPS gần nhất của thợ.
        const loc = t.location;
        // locationFresh = thợ đang bật chia sẻ vị trí, có tọa độ và phiên chia sẻ chưa hết hạn.
        const locationFresh = loc?.location_sharing_enabled && loc.latitude != null
          && (!loc.location_session_expires_at || new Date(loc.location_session_expires_at) > new Date());
        // Avatar do server lưu (storage key) -> URL xem ảnh; link http(s) cũ giữ nguyên; giá trị khác bỏ.
        // avatarRef = giá trị ảnh đại diện lưu trong hồ sơ thợ.
        const avatarRef = t.profile?.ava_storage_reference;
        const avatar = isStorageKey(avatarRef) ? toMediaUrl(avatarRef) : isSafeHttpUrl(avatarRef) ? avatarRef : null;
        // ratingCount = tổng số đánh giá của thợ.
        const ratingCount = Number(t.rating?.count || 0);
        // Trả thông tin theo dõi cho app.
        return {
          ...base,
          // Thông tin thợ cho khách xem.
          technician: {
            // Id thợ + họ tên.
            technician_id: safeIdOut(a.technician_id),
            full_name: t.profile?.full_name ?? null,
            // Chỉ lộ SĐT thợ khi thợ còn đang phục vụ đơn này.
            phone: active ? (t.profile?.phone ?? null) : null,
            // Link ảnh đại diện (đã kiểm tra an toàn).
            avatar_url: avatar,
            // Điểm sao trung bình, làm tròn 1 số lẻ (chưa có đánh giá -> null).
            rating_average: t.rating?.avg != null ? Math.round(Number(t.rating.avg) * 10) / 10 : null,
            // Tổng số lượt đánh giá.
            rating_count: ratingCount,
            // "% Hài lòng" như app: số đánh giá 5 sao / tổng đánh giá; chưa có đánh giá = null.
            satisfaction_percent: ratingCount ? Math.round((Number(t.rating?.five_star || 0) / ratingCount) * 100) : null,
          },
          // Hành trình: trạng thái phân công + các mốc (được giao, xuất phát, tới nơi, bắt đầu, xong) + đang trên đường không.
          journey: {
            assignment_status: a.assignment_status,
            assigned_at: toIsoOut(a.assigned_at),
            travel_started_at: toIsoOut(a.travel_started_at),
            arrived_at: toIsoOut(a.arrived_at),
            started_at: toIsoOut(a.started_at),
            completed_at: toIsoOut(a.completed_at),
            on_the_way: onTheWay,
          },
          // Vị trí trực tiếp chỉ trả khi thợ đang trên đường tới nhà khách.
          location: onTheWay && locationFresh ? {
            // Vĩ độ, kinh độ, độ chính xác (mét), lúc ghi vị trí.
            latitude: Number(loc.latitude),
            longitude: Number(loc.longitude),
            accuracy: loc.location_accuracy == null ? null : Number(loc.location_accuracy),
            recorded_at: toIsoOut(loc.location_recorded_at),
          } : null,
          // Tiến độ thợ cập nhật: % hoàn thành, ghi chú, lúc ghi.
          progress: (t.progress || []).map((p) => ({
            progress_percent: Number(p.progress_percent), note: p.note ?? null, recorded_at: toIsoOut(p.recorded_at),
          })),
        };
      },

      // Sửa / đổi lịch đơn: khi chưa có thợ (RECEIVED) hoặc đã có thợ nhưng thợ chưa xuất phát (ASSIGNED).
      // Còn ≤ 1 giờ tới giờ hẹn thì không sửa được gì (như hủy đơn). Đã có thợ thì không đổi thợ chỉ định.
      // Gọi từ PATCH /customer/requests/:id; input = các trường muốn sửa.
      async updatePendingRequest(userId, rawRequestId, input) {
        // Kiểm tra id đơn trên URL là số nguyên dương; sai thì báo 400, đúng thì requestId = id đơn.
        const { id: requestId } = parseOrThrow(requestIdParamSchema, { id: rawRequestId }, 'Invalid request ID.', 'params');
        // Kiểm tra dữ liệu sửa (phải có ít nhất 1 trường).
        const data = parseOrThrow(updatePendingRequestSchema, input, 'Invalid request update data.', 'body');
        // Làm trong 1 transaction: sửa đơn + dời lượt đến + phân lại thợ cùng thành công hoặc cùng hoàn tác.
        const result = await transaction(async (client) => {
          // repo = tầng truy vấn DB, dùng chung kết nối của transaction (client) này.
          const repo = repository(client);
          // Khóa dòng đơn (FOR UPDATE) để không đụng độ với thợ đang nhận / xuất phát cùng lúc.
          await lockRequestRow(repo, requestId);
          // Đơn phải của chính khách.
          const request = await ownRequest(repo, userId, requestId);
          // Chỉ sửa khi đơn RECEIVED hoặc ASSIGNED; khác -> 409.
          if (!EDITABLE_STATUSES.includes(request.request_status)) {
            throw new AppError(409, 'CANNOT_EDIT', 'A request can only be edited before the technician departs.');
          }
          // Còn ≤ 1 giờ tới giờ hẹn cũ -> không cho sửa, phải gọi hotline.
          if (request.preferred_time && new Date(request.preferred_time).getTime() - Date.now() <= CANCEL_CUTOFF_MS) {
            throw new AppError(409, 'EDIT_TOO_LATE', 'Requests cannot be changed within 1 hour of the appointment; please call the hotline.');
          }
          // assigned = đơn đã có thợ.
          const assigned = request.request_status === 'ASSIGNED';
          // Đã có thợ thì kiểm tra thêm:
          if (assigned) {
            // job = phân công đang chạy của đơn.
            const job = await dispatch(client).activeAssignment(requestId);
            // Thợ đã xuất phát / lượt đến không còn SCHEDULED -> 409.
            if (job && (job.travel_started_at || job.visit?.visit_status !== 'SCHEDULED')) {
              throw new AppError(409, 'CANNOT_EDIT', 'The technician has already departed; please call the hotline.');
            }
            // FE gửi lại cả form: chỉ chặn khi thật sự đổi thợ chỉ định.
            // Có gửi mã thợ và mã khác mã đang lưu -> 409 (không được đổi thợ khi đã gán).
            if (data.preferred_technician_code !== undefined
              && (data.preferred_technician_code || null) !== (request.preferred_technician_code || null)) {
              throw new AppError(409, 'CANNOT_EDIT', 'The technician cannot be changed after assignment.');
            }
          }
          // Giờ hẹn mới phải cách hiện tại hơn 1 giờ; không thì 400.
          if (data.preferred_time !== undefined && new Date(data.preferred_time).getTime() - Date.now() <= CANCEL_CUTOFF_MS) {
            throw new AppError(400, 'VALIDATION_ERROR', 'The new appointment must be more than 1 hour from now.',
              [{ field: 'preferred_time', message: 'Too soon.' }]);
          }
          // start = giờ bắt đầu mới: có gửi thì dùng giờ mới, không thì giữ giờ cũ (không có -> null).
          const start = data.preferred_time !== undefined ? new Date(data.preferred_time) : (request.preferred_time ? new Date(request.preferred_time) : null);
          // end = giờ kết thúc mới: gửi null thì xóa, không gửi thì giữ giờ cũ.
          let end = data.preferred_time_end !== undefined
            ? (data.preferred_time_end ? new Date(data.preferred_time_end) : null)
            : (request.preferred_time_end ? new Date(request.preferred_time_end) : null);
          // Đổi giờ bắt đầu mà không gửi giờ kết thúc: giữ nguyên độ dài khung cũ.
          if (data.preferred_time !== undefined && data.preferred_time_end === undefined && end && request.preferred_time) {
            // end = giờ bắt đầu mới + độ dài khung giờ cũ.
            end = new Date(start.getTime() + (new Date(request.preferred_time_end) - new Date(request.preferred_time)));
          }
          // Khung giờ sai (có giờ kết thúc mà thiếu giờ bắt đầu, kết thúc ≤ bắt đầu, hoặc dài quá 12 tiếng) -> 400.
          if (end && (!start || end <= start || end - start > 12 * 3600 * 1000)) {
            throw new AppError(400, 'VALIDATION_ERROR', 'End time must be after start time (window of at most 12 hours).', [{ field: 'preferred_time_end', message: 'Invalid time window.' }]);
          }
          // fields = các cột của đơn sẽ cập nhật (chỉ trường khách gửi).
          const fields = {};
          // Có đổi giờ thì ghi cả giờ bắt đầu và giờ kết thúc.
          if (data.preferred_time !== undefined || data.preferred_time_end !== undefined) {
            fields.preferred_time = start;
            fields.preferred_time_end = end;
          }
          // Mô tả lỗi mới (lọc mã độc; gửi rỗng -> null).
          if (data.problem_description !== undefined) fields.problem_description = data.problem_description ? sanitizeRichText(data.problem_description) : null;
          // Loại nhà, cách thanh toán, mã thợ chỉ định (rỗng -> null).
          if (data.site_condition !== undefined) fields.site_condition = data.site_condition;
          if (data.preferred_payment_method !== undefined) fields.preferred_payment_method = data.preferred_payment_method;
          if (data.preferred_technician_code !== undefined) fields.preferred_technician_code = data.preferred_technician_code || null;
          // Đổi giờ thì cũng dời giờ lượt đến đang SCHEDULED; không đổi giờ -> null.
          const visitFields = 'preferred_time' in fields ? { scheduled_start: start, scheduled_end: end } : null;
          // previousTime = giờ hẹn cũ, để so có thật sự đổi giờ không.
          const previousTime = request.preferred_time;
          // Cập nhật DB chỉ khi đơn vẫn ở trạng thái cho phép; changed = số đơn đã sửa (0 hoặc 1).
          const changed = await repo.updatePendingRequest(requestId, request.customer_id, fields, visitFields, EDITABLE_STATUSES);
          // Không sửa được dòng nào (trạng thái vừa đổi) -> 409.
          if (!changed) throw new AppError(409, 'CANNOT_EDIT', 'A request can only be edited before the technician departs.');
          // Đã có thợ mà đổi giờ: thợ rảnh ở giờ mới thì giữ, trùng lịch thì phân lại thợ.
          // Chỉ gọi khi đơn đã có thợ, có đổi giờ và giờ mới khác giờ cũ; còn lại reschedule = null.
          const reschedule = assigned && visitFields && !sameMoment(start, previousTime)
            ? await dispatch(client).afterReschedule(requestId, { actorId: userId, timeText: formatVnTime(start) })
            : null;
          // Đọc lại đơn sau khi ghi DB để trả về app trạng thái mới nhất.
          const updated = await repo.findRequestById(requestId, { customerId: request.customer_id });
          // Trả đơn mới; nếu có đổi lịch thì thêm technician_kept (giữ thợ cũ?) và reassigned (đã phân thợ khác?).
          return {
            request: toCustomerRequestDetail(updated),
            ...(reschedule ? { technician_kept: reschedule.kept, reassigned: reschedule.reassigned } : {}),
          };
        });
        // Ghi log: sửa đơn chờ (edit_pending) hay đổi lịch đơn đã có thợ (reschedule).
        log.operation('UPDATE', 'service_request', { action: result.technician_kept === undefined ? 'edit_pending' : 'reschedule', serviceRequestId: requestId });
        // Trả kết quả cho controller để gửi về app.
        return result;
      },

      // Sửa 1 địa chỉ (PATCH /customer/addresses/:id); rawAddressId = id trên URL.
      async updateAddress(userId, rawAddressId, input) {
        // Kiểm tra id địa chỉ là số nguyên dương.
        const { id: addressId } = parseOrThrow(addressIdParamSchema, { id: rawAddressId }, 'Invalid address ID.', 'params');
        // Kiểm tra dữ liệu sửa địa chỉ.
        const data = parseOrThrow(updateAddressSchema, input, 'Invalid address.', 'body');
        // Làm trong 1 transaction (bỏ mặc định cũ + sửa địa chỉ cùng thành công).
        const result = await transaction(async (client) => {
          // repo = tầng truy vấn DB, dùng chung kết nối của transaction (client) này.
          const repo = repository(client);
          // Hồ sơ khách (không tạo mới).
          const customer = await repo.findCustomerByUserId(userId);
          // existing = địa chỉ cần sửa, phải thuộc đúng khách này (chưa có hồ sơ khách -> null).
          const existing = customer && await repo.findAddressById(addressId, customer.customer_id);
          // Không có hoặc không phải của khách -> 404.
          if (!existing) throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Address not found.');
          // fields = bản sao các trường khách gửi để sửa.
          const fields = { ...data };
          // Có sửa địa chỉ chữ thì chuẩn hóa lại địa chỉ đầy đủ.
          if (fields.address_text !== undefined) {
            // Chỉ sửa số nhà/đường thì giữ phường/xã đang lưu.
            // wardCode = phường/xã mới nếu có gửi, không thì phường/xã đang lưu.
            const wardCode = data.ward_code !== undefined ? data.ward_code : existing.ward_code;
            // Ghép lại địa chỉ đầy đủ (Hà Nội), lọc mã độc rồi ghi đè vào fields.
            Object.assign(fields, prepareAddress({ address_text: fields.address_text, ward_code: wardCode ?? null }));
          }
          // Lưu thay đổi (đặt mặc định thì bỏ mặc định cũ) và đọc lại địa chỉ.
          const updated = await repo.updateAddress(addressId, customer.customer_id, fields);
          // Trả địa chỉ đã sửa ở dạng trả app.
          return { address: toAddressDto(updated) };
        });
        // Ghi log thao tác (chỉ id + trạng thái, không ghi dữ liệu cá nhân) để tra soát sau này.
        log.operation('UPDATE', 'service_address', { addressId });
        // Trả kết quả cho controller để gửi về app.
        return result;
      },

      // Xóa 1 địa chỉ (DELETE /customer/addresses/:id).
      async deleteAddress(userId, rawAddressId) {
        // Kiểm tra id địa chỉ là số nguyên dương.
        const { id: addressId } = parseOrThrow(addressIdParamSchema, { id: rawAddressId }, 'Invalid address ID.', 'params');
        // Làm trong 1 transaction.
        const result = await transaction(async (client) => {
          // repo = tầng truy vấn DB, dùng chung kết nối của transaction (client) này.
          const repo = repository(client);
          // Hồ sơ khách (không tạo mới).
          const customer = await repo.findCustomerByUserId(userId);
          // Chỉ xóa khi địa chỉ đúng của khách; deleted = số dòng đã xóa (chưa có hồ sơ -> 0).
          const deleted = customer ? await repo.deleteAddress(addressId, customer.customer_id) : 0;
          // Không xóa được dòng nào -> 404.
          if (!deleted) throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Address not found.');
          // Trả id đã xóa + cờ deleted.
          return { address_id: safeIdOut(addressId), deleted: true };
        });
        // Ghi log thao tác (chỉ id + trạng thái, không ghi dữ liệu cá nhân) để tra soát sau này.
        log.operation('DELETE', 'service_address', { addressId });
        // Trả kết quả cho controller để gửi về app.
        return result;
      },
    };

  // Đơn phải thuộc đúng khách đang đăng nhập (chống IDOR); trả 404 nếu không có, 403 nếu của người khác.
  async function ownRequest(repo, userId, requestId) {
    // Hồ sơ khách của tài khoản (không tạo mới).
    const customer = await repo.findCustomerByUserId(userId);
    // Đơn theo id (chưa lọc theo khách, để phân biệt được 404 và 403).
    const request = await repo.findRequestById(requestId);
    // Không tìm thấy đơn -> báo 404 REQUEST_NOT_FOUND.
    if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Repair request not found.');
    // Chưa có hồ sơ khách hoặc đơn của khách khác -> 403.
    if (!customer || String(request.customer_id) !== String(customer.customer_id)) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to access this request.');
    }
    // Đúng chủ đơn -> trả đơn cho hàm gọi.
    return request;
  }
}

// Đổi id sang số cho app; quá lớn thì giữ chuỗi; không có -> null.
const safeIdOut = (v) => (v == null ? null : (Number.isSafeInteger(Number(v)) ? Number(v) : String(v)));
// Đổi ngày giờ sang chuỗi ISO; không có -> null.
const toIsoOut = (d) => (d ? new Date(d).toISOString() : null);
