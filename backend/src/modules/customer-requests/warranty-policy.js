// Hàm xử lý ngày theo giờ Việt Nam: cộng ngày, trừ 2 ngày ra số ngày, lấy ngày VN của 1 thời điểm, đổi cột DATE sang YYYY-MM-DD.
import { addDaysYmd, diffDaysYmd, vnYmd, ymdOf } from '../../shared/utils/vn-date.js';

// Xuất lại 2 hàm ngày để nơi khác import chung từ file luật bảo hành này.
export { addDaysYmd, diffDaysYmd };

// Việt Nam nhanh hơn giờ UTC 7 tiếng; đổi ra mili-giây để cộng vào thời điểm.
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

// Thời hạn bảo hành (tài liệu E-Warranty 22/11/2026, nhóm chốt 22/11): số ngày theo dịch vụ; dịch vụ không đặt số ngày
// (vệ sinh, bơm ga...) thì không có bảo hành. Bắt đầu từ ngày biên bản nghiệm thu PASSED; còn <= 7 ngày là "sắp hết hạn".
export const EXPIRING_SOON_DAYS = 7;

// Khoảng bảo hành của một đơn — một nguồn cho thẻ bảo hành (warrantyInfo) và quyền gửi bảo hành (evaluateWarrantyEligibility).
// state: NO_WARRANTY (không dịch vụ nào có bảo hành) | NOT_STARTED (chưa có biên bản PASSED) | STARTED (có ngày bắt đầu / hết hạn).
function warrantyWindow(request) {
  // Đơn chưa có ngày bắt đầu hoặc ngày hết hạn bảo hành (chưa nghiệm thu đạt hoặc không có bảo hành).
  if (!request.warranty_start_date || !request.warranty_end_date) {
    // days = số ngày bảo hành chụp lúc đặt; 0 hoặc trống -> null (không bảo hành).
    const days = Number(request.warranty_days) > 0 ? Number(request.warranty_days) : null;
    // Có số ngày -> NOT_STARTED (chờ nghiệm thu); không có -> NO_WARRANTY.
    return { state: days ? 'NOT_STARTED' : 'NO_WARRANTY', days };
  }
  // startYmd, endYmd = ngày bắt đầu / hết hạn bảo hành dạng YYYY-MM-DD.
  const startYmd = ymdOf(request.warranty_start_date);
  const endYmd = ymdOf(request.warranty_end_date);
  // Đã bắt đầu bảo hành; days lấy từ cột warranty_days, thiếu thì tính bằng số ngày giữa bắt đầu và hết hạn.
  return { state: 'STARTED', startYmd, endYmd, days: Number(request.warranty_days ?? diffDaysYmd(startYmd, endYmd)) };
}

// Số ngày bảo hành của đơn = số lớn nhất trong các dịch vụ có bảo hành; không dịch vụ nào có -> null (đơn không bảo hành).
export function warrantyDaysForServices(services) {
  // days = số ngày bảo hành của từng dịch vụ, chỉ giữ số > 0.
  const days = services.map((s) => Number(s.warranty_days)).filter((d) => d > 0);
  // Có ít nhất 1 dịch vụ bảo hành -> lấy số lớn nhất; không có -> null.
  return days.length ? Math.max(...days) : null;
}

// Mã bảo hành điện tử = "BH-" + mã đơn gốc.
export const warrantyCodeOf = (requestCode) => `BH-${requestCode}`;

// Ngày bảo hành khi đơn được nghiệm thu đạt (PASSED). Dùng chung cho văn phòng lập biên bản (office-records) và
// nghiệm thu tự động khi khách trả đủ qua payOS (billing) để hai đường tính giống hệt nhau.
// Chỉ đơn thường có dịch vụ được bảo hành (warranty_days > 0) và chưa bắt đầu bảo hành; còn lại trả null.
// Bắt đầu = ngày nghiệm thu theo giờ VN; hết hạn = bắt đầu + số ngày chụp lúc đặt.
export function warrantyOnAcceptance(request, { outcome, acceptedAt = new Date() } = {}) {
  // days = số ngày bảo hành chụp lúc đặt đơn.
  const days = Number(request?.warranty_days);
  // Không tính bảo hành nếu: nghiệm thu không đạt, không phải đơn thường, đã có ngày bắt đầu, hoặc không có số ngày.
  if (outcome !== 'PASSED' || request?.request_type !== 'STANDARD' || request?.warranty_start_date || !(days > 0)) return null;
  // start = ngày nghiệm thu theo giờ Việt Nam (YYYY-MM-DD).
  const start = vnYmd(new Date(acceptedAt));
  // Trả 2 cột để lưu vào đơn: ngày bắt đầu và ngày hết hạn (= bắt đầu + days).
  return { warranty_start_date: start, warranty_end_date: addDaysYmd(start, days) };
}

// Thẻ bảo hành điện tử của một đơn thường (null nếu không phải đơn thường).
// status: NO_WARRANTY (dịch vụ trong đơn không có bảo hành) | NONE (có bảo hành, chưa nghiệm thu PASSED)
//       | VALID | EXPIRING_SOON | OUT_OF_WARRANTY; ngày tính theo giờ Việt Nam.
export function warrantyInfo(request, now = new Date()) {
  // Không có đơn hoặc là đơn bảo hành -> không có thẻ.
  if (!request || request.request_type !== 'STANDARD') return null;
  // code = mã bảo hành điện tử BH-<mã đơn>.
  const code = warrantyCodeOf(request.request_code);
  // window = khoảng bảo hành của đơn (trạng thái, ngày bắt đầu / hết hạn, số ngày).
  const window = warrantyWindow(request);
  // Chưa bắt đầu bảo hành (hoặc không có bảo hành): trả thẻ chưa có ngày.
  if (window.state !== 'STARTED') {
    // Có số ngày -> vẫn hiện mã + số ngày, status NONE; không có -> status NO_WARRANTY, mã null.
    return { warranty_code: window.days ? code : null, warranty_days: window.days, starts_at: null, expires_at: null,
      remaining_days: null, status: window.days ? 'NONE' : 'NO_WARRANTY', terms: null };
  }
  // Lấy ngày bắt đầu (startsAt), ngày hết hạn (expiresAt), số ngày bảo hành (days).
  const { startYmd: startsAt, endYmd: expiresAt, days } = window;
  // remaining = số ngày còn lại từ hôm nay (giờ VN) tới ngày hết hạn; âm = đã hết.
  const remaining = diffDaysYmd(vnYmd(now), expiresAt);
  // Trạng thái thẻ: hết hạn / sắp hết hạn (còn <= 7 ngày) / còn hiệu lực.
  const status = remaining < 0 ? 'OUT_OF_WARRANTY' : remaining <= EXPIRING_SOON_DAYS ? 'EXPIRING_SOON' : 'VALID';
  // Trả thẻ bảo hành đầy đủ cho app.
  return {
    // Mã, số ngày, ngày bắt đầu, ngày hết hạn, số ngày còn lại, trạng thái.
    warranty_code: code, warranty_days: days, starts_at: startsAt, expires_at: expiresAt, remaining_days: remaining, status,
    // Câu điều khoản hiện trên thẻ.
    terms: `Bảo hành kỹ thuật ${days} ngày cho các hạng mục có bảo hành theo biên bản nghiệm thu.`,
  };
}

// Các ca làm việc trong ngày (2 tiếng / ca, từ 8h đến 20h) để khách chọn khi đặt lịch bảo hành.
// Object.freeze: khóa danh sách, không ai sửa được lúc chạy.
export const WORKING_SLOTS = Object.freeze([
  // id = chữ hiện trên app và app gửi lên; startHour/endHour = giờ bắt đầu / kết thúc (giờ VN).
  { id: '08h00 - 10h00', startHour: 8, endHour: 10 },
  { id: '10h00 - 12h00', startHour: 10, endHour: 12 },
  { id: '12h00 - 14h00', startHour: 12, endHour: 14 },
  { id: '14h00 - 16h00', startHour: 14, endHour: 16 },
  { id: '16h00 - 18h00', startHour: 16, endHour: 18 },
  { id: '18h00 - 20h00', startHour: 18, endHour: 20 },
]);

// Danh sách chỉ gồm id các ca (vd. '08h00 - 10h00'), dùng kiểm tra time_slot app gửi có hợp lệ không.
export const WORKING_SLOT_IDS = WORKING_SLOTS.map((s) => s.id);
// Đặt ca trong hôm nay phải trước giờ bắt đầu ca ít nhất 30 phút (để thợ kịp chuẩn bị).
export const LEAD_TIME_MINUTES = 30;
// Ngày cuối bảo hành chỉ nhận ca bắt đầu trước 18h00.
export const FINAL_DAY_CUTOFF_HOUR = 18;
// Chỉ cho đặt lịch bảo hành trước tối đa 7 ngày.
export const MAX_BOOK_AHEAD_DAYS = 7;
// Số hotline hiện cho khách khi không tự đặt bảo hành được nữa.
export const WARRANTY_SUPPORT_HOTLINE = '1900 232 461';
// Trạng thái đơn được tính là "đã xong" để bắt đầu xét bảo hành.
export const DONE_WARRANTY_STATUSES = ['COMPLETED', 'READY_FOR_ACCEPTANCE'];

// Chuyển mốc UTC sang giờ Việt Nam (+07:00) để tách ngày YYYY-MM-DD và số phút trong ngày.
export function toVnClock(date = new Date()) {
  // vn = thời điểm đã cộng 7 tiếng (đọc bằng hàm UTC sẽ ra giờ VN).
  const vn = new Date(date.getTime() + VN_OFFSET_MS);
  // ymd = ngày VN dạng YYYY-MM-DD.
  const ymd = vn.toISOString().slice(0, 10);
  // minutes = số phút đã trôi qua trong ngày VN (vd. 8h30 -> 510).
  const minutes = vn.getUTCHours() * 60 + vn.getUTCMinutes();
  // Trả ngày, số phút, và giờ dạng số thập phân (vd. 8h30 -> 8.5).
  return { ymd, minutes, hour: vn.getUTCHours() + vn.getUTCMinutes() / 60 };
}

// Chuyển (YYYY-MM-DD, '16h00 - 18h00') theo giờ VN sang Date UTC để lưu service_request & repair_visit.
export function parseSlotRangeUtc(dateYmd, slotId) {
  // slot = ca có id trùng với ca app gửi.
  const slot = WORKING_SLOTS.find((s) => s.id === slotId);
  // Không có ca này -> null.
  if (!slot) return null;
  // pad: thêm số 0 phía trước cho đủ 2 chữ số (8 -> "08").
  const pad = (h) => String(h).padStart(2, '0');
  // Trả giờ bắt đầu / kết thúc ca, ghép ngày + giờ + múi giờ +07:00 để ra đúng thời điểm.
  return {
    scheduled_start: new Date(`${dateYmd}T${pad(slot.startHour)}:00:00+07:00`),
    scheduled_end: new Date(`${dateYmd}T${pad(slot.endHour)}:00:00+07:00`),
  };
}

// Các ca còn đặt được trong một ngày (dateYmd), tính theo giờ VN hiện tại (now).
export function availableSlotsForDate(dateYmd, now = new Date()) {
  // vn = ngày và số phút hiện tại theo giờ VN.
  const vn = toVnClock(now);
  // Ngày đã qua -> không còn ca nào.
  if (dateYmd < vn.ymd) return [];
  // Ngày tương lai -> đặt được mọi ca.
  if (dateYmd > vn.ymd) return WORKING_SLOTS.map((s) => s.id);
  // Hôm nay: chỉ giữ ca bắt đầu sau thời điểm hiện tại ít nhất 30 phút.
  return WORKING_SLOTS
    .filter((s) => s.startHour * 60 >= vn.minutes + LEAD_TIME_MINUTES)
    .map((s) => s.id);
}

// Ca đặt được cho một ngày khi đặt lịch BẢO HÀNH (khớp app: utils/warrantyPolicy.getSlotsForDate):
// như ngày thường (bỏ ca đã qua / sát giờ), không quá ngày hết hạn, và RIÊNG ngày hết hạn bảo hành
// (dù đặt trong ngày hay đặt trước) chỉ nhận ca BẮT ĐẦU trước 18h00 -> bỏ ca 18h00 - 20h00.
export function warrantySlotsForDate(dateYmd, endYmd, now = new Date()) {
  // Ngày chọn nằm sau ngày hết hạn bảo hành -> không có ca.
  if (endYmd && dateYmd > endYmd) return [];
  // slots = ca còn đặt được theo luật ngày thường.
  const slots = availableSlotsForDate(dateYmd, now);
  // Không phải ngày hết hạn -> trả nguyên danh sách.
  if (dateYmd !== endYmd) return slots;
  // Đúng ngày hết hạn -> chỉ giữ ca bắt đầu trước 18h00.
  return slots.filter((id) => WORKING_SLOTS.find((s) => s.id === id).startHour < FINAL_DAY_CUTOFF_HOUR);
}

// Tính ngày bắt đầu/hết hạn bảo hành, các ngày/ca hợp lệ và quy tắc biên ngày cuối (18h00 VN).
// original = đơn gốc khách muốn bảo hành; openWarranty = đơn bảo hành đang mở của đơn đó (nếu có); now = giờ hiện tại.
export function evaluateWarrantyEligibility(original, { openWarranty = null, now = new Date() } = {}) {
  // base = phần chung của mọi kết quả: id đơn gốc.
  const base = { request_id: Number(original.request_id) };
  // Đơn đang xét là đơn bảo hành -> không cho bảo hành tiếp (phải yêu cầu trên đơn gốc).
  if (original.request_type === 'WARRANTY') {
    return { ...base, eligible: false, reason_code: 'NOT_WARRANTABLE', message: 'This is a warranty request; request warranty on the original request.' };
  }
  // Đơn chưa xong (không ở COMPLETED / READY_FOR_ACCEPTANCE) -> bảo hành chưa bắt đầu.
  if (!DONE_WARRANTY_STATUSES.includes(original.request_status)) {
    return { ...base, eligible: false, reason_code: 'WARRANTY_NOT_STARTED', message: 'Warranty only starts once the request is completed.' };
  }
  // Đã có đơn bảo hành đang xử lý -> chặn gửi trùng, trả kèm id + mã đơn đang mở để app mở xem.
  if (openWarranty) {
    return {
      ...base,
      eligible: false,
      reason_code: 'WARRANTY_ALREADY_OPEN',
      message: `Warranty request ${openWarranty.request_code} is already in progress.`,
      open_request_id: String(openWarranty.request_id),
      open_request_code: openWarranty.request_code,
    };
  }

  // completedAt = lúc đơn chuyển sang trạng thái "xong" gần nhất (tìm từ cuối lịch sử trạng thái).
  const completedAt = [...(original.status_history || [])].reverse().find((h) => DONE_WARRANTY_STATUSES.includes(h.new_status))?.changed_at;
  // Bảo hành chỉ có khi đơn có dịch vụ được bảo hành và văn phòng đã lập biên bản nghiệm thu PASSED.
  const window = warrantyWindow(original);
  // Dịch vụ trong đơn không có bảo hành -> từ chối.
  if (window.state === 'NO_WARRANTY') {
    return { ...base, eligible: false, reason_code: 'NO_WARRANTY', message: 'The services of this request do not include a warranty.' };
  }
  // Có bảo hành nhưng chưa nghiệm thu đạt -> chưa bắt đầu.
  if (window.state === 'NOT_STARTED') {
    return { ...base, eligible: false, reason_code: 'WARRANTY_NOT_STARTED', message: 'Warranty starts once the acceptance record is passed.' };
  }

  // Lấy ngày bắt đầu, ngày hết hạn, số ngày bảo hành.
  const { startYmd, endYmd, days } = window;
  // startDate = 0h00 ngày bắt đầu bảo hành (giờ VN).
  const startDate = new Date(`${startYmd}T00:00:00+07:00`);
  // untilUtc = 23h59m59s ngày hết hạn (giờ VN) — mốc cuối cùng còn bảo hành.
  const untilUtc = new Date(`${endYmd}T23:59:59+07:00`);
  // vn = ngày + số phút hiện tại theo giờ VN.
  const vn = toVnClock(now);

  // Hôm nay đã qua ngày hết hạn -> hết bảo hành.
  if (vn.ymd > endYmd) {
    return {
      ...base,
      // Không đủ điều kiện, mã lý do + câu báo.
      eligible: false,
      reason_code: 'WARRANTY_EXPIRED',
      message: `The ${days}-day warranty of this request has expired.`,
      // Thông tin để app hiện: số ngày bảo hành, lúc xong đơn (không có thì lấy ngày bắt đầu), ngày hết hạn, hôm nay.
      warranty_days: days,
      completed_at: completedAt ? new Date(completedAt).toISOString() : startDate.toISOString(),
      warranty_end_date: endYmd,
      server_today: vn.ymd,
      // Còn 0 ngày; untilUtc chỉ dùng nội bộ (service bỏ đi trước khi trả app).
      days_remaining: 0,
      untilUtc,
    };
  }

  // isFinalDay = hôm nay có phải ngày hết hạn bảo hành không.
  const isFinalDay = vn.ymd === endYmd;
  // daysRemaining = số ngày còn lại tính cả hôm nay (ngày cuối = 1).
  const daysRemaining = isFinalDay ? 1 : diffDaysYmd(vn.ymd, endYmd) + 1;
  // Ca còn đặt được hôm nay (đã áp luật ngày cuối nếu hôm nay là ngày hết hạn).
  const slotsToday = warrantySlotsForDate(vn.ymd, endYmd, now);
  // pastCutoff = bây giờ đã từ 18h00 trở đi chưa.
  const pastCutoff = vn.minutes >= FINAL_DAY_CUTOFF_HOUR * 60;

  // Ngày cuối: sau 18h00, hoặc trước 18h00 nhưng không còn ca nào kịp bắt đầu trước 18h00 (cần báo trước 30 phút)
  // -> không đặt được nữa (app hiện màn hình hết hạn + hotline + voucher giữ chân, giống nhau ở cả 2 trường hợp).
  if (isFinalDay && (pastCutoff || slotsToday.length === 0)) {
    return {
      ...base,
      // Không đủ điều kiện vì quá giờ ngày cuối.
      eligible: false,
      reason_code: 'WARRANTY_FINAL_DAY_CUTOFF',
      // Câu báo khác nhau tùy đã qua 18h00 hay chỉ là hết ca kịp bắt đầu.
      message: pastCutoff
        ? 'Hôm nay là ngày cuối cùng của thời hạn bảo hành và đã quá giờ làm việc khả dụng của kỹ thuật viên (sau 18h00).'
        : 'Hôm nay là ngày cuối cùng của thời hạn bảo hành và không còn ca kiểm tra nào kịp bắt đầu trước 18h00.',
      // Thông tin ngày bảo hành + giờ máy chủ để app hiện.
      warranty_days: days,
      completed_at: completedAt ? new Date(completedAt).toISOString() : startDate.toISOString(),
      warranty_end_date: endYmd,
      server_today: vn.ymd,
      server_time: now.toISOString(),
      days_remaining: 1,
      is_final_day: true,
      // Hotline để khách gọi nhờ hỗ trợ.
      support_hotline: WARRANTY_SUPPORT_HOTLINE,
      // Voucher giữ chân khách: mã giảm 15% cho lần kiểm tra / sửa chữa sau.
      retention_voucher: {
        code: 'TRIAN15',
        discount_percent: 15,
        title: 'Ưu đãi 15% kiểm tra & sửa chữa thiết bị',
      },
      // Mốc cuối bảo hành (dùng nội bộ).
      untilUtc,
    };
  }

  // maxDate = ngày xa nhất được chọn: hôm nay + 7 ngày, nhưng không quá ngày hết hạn bảo hành.
  const maxDate = (() => {
    // plus7 = hôm nay cộng 7 ngày.
    const plus7 = addDaysYmd(vn.ymd, MAX_BOOK_AHEAD_DAYS);
    // Lấy ngày nhỏ hơn giữa plus7 và ngày hết hạn.
    return plus7 < endYmd ? plus7 : endYmd;
  })();
  // Chỉ liệt kê ngày còn ít nhất 1 ca đặt được (cùng hàm kiểm tra lúc POST /warranty).
  const availableDates = [];
  // Duyệt từng ngày từ hôm nay tới maxDate (ngày cuối bảo hành thì chỉ hôm nay).
  for (let cur = vn.ymd; cur <= (isFinalDay ? vn.ymd : maxDate); cur = addDaysYmd(cur, 1)) {
    // Ngày còn ca đặt được thì đưa vào danh sách.
    if (warrantySlotsForDate(cur, endYmd, now).length > 0) availableDates.push(cur);
  }

  // Đủ điều kiện bảo hành: trả thông tin để app vẽ lịch chọn ngày / ca.
  return {
    ...base,
    // Được gửi bảo hành.
    eligible: true,
    // Số ngày bảo hành, lúc xong đơn, ngày hết hạn, hôm nay (giờ máy chủ VN), số ngày còn lại.
    warranty_days: days,
    completed_at: completedAt ? new Date(completedAt).toISOString() : startDate.toISOString(),
    warranty_end_date: endYmd,
    server_today: vn.ymd,
    days_remaining: daysRemaining,
    // Có phải ngày cuối không; ngày cuối thì thêm câu nhắc chỉ đặt được trong hôm nay.
    is_final_day: isFinalDay,
    ...(isFinalDay ? { notice: 'Hôm nay là ngày cuối cùng của thời hạn bảo hành. Bạn chỉ có thể đặt lịch kiểm tra trong hôm nay.' } : {}),
    // Ngày xa nhất được chọn (ngày cuối thì là hôm nay).
    max_selectable_date: isFinalDay ? vn.ymd : maxDate,
    // Các ngày còn ca, các ca còn đặt được hôm nay, và toàn bộ ca làm việc.
    available_dates: availableDates,
    available_slots_today: slotsToday,
    all_slots: WORKING_SLOT_IDS,
    // Mốc cuối bảo hành (dùng nội bộ, service bỏ trước khi trả app ở API kiểm tra điều kiện).
    untilUtc,
  };
}
