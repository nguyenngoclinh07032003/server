import { diffDaysYmd, vnYmd, ymdOf } from '../../shared/utils/vn-date.js';
import { toId, toIsoTimestamp } from '../../shared/utils/format.js';
import { EXPIRING_SOON_DAYS } from '../customer-requests/warranty-policy.js';

// Bảo hành linh kiện (nhóm chốt 23/11/2026, Cách 2 — bảng material_warranty). Chỉ để hiển thị cho khách / văn phòng:
// luật gửi yêu cầu bảo hành BH- vẫn theo dịch vụ (warranty-policy.js).

// Số ngày bảo hành chụp vào dòng báo giá: linh kiện mua ngoài lấy số thợ nhập (theo phiếu hãng);
// vật tư HRMSS lấy material.warranty_days. Không có / không hợp lệ -> null (không tạo dòng bảo hành).
export function materialWarrantyDays(item, material) {
  const days = Number(item.external_purchase ? item.warranty_days : material?.warranty_days);
  return days > 0 ? days : null;
}

// Mã bảo hành linh kiện thứ n của đơn (vật tư kho và linh kiện mua ngoài): BHLK-<mã đơn>, từ linh kiện thứ 2 thêm "-2", "-3"...
// Tiền tố BHLK- để không trùng mã đơn bảo hành dịch vụ (BH-<mã đơn>-2).
export const partWarrantyCode = (requestCode, n) => `BHLK-${requestCode}${n > 1 ? `-${n}` : ''}`;

// Linh kiện thay mới được bảo hành phần thời gian còn lại của linh kiện cũ: bắt đầu hôm nay (VN), hết hạn giữ nguyên.
// Chỉ đổi được khi linh kiện cũ đang ACTIVE và chưa hết hạn; còn lại trả null.
export function replacementWindow(old, now = new Date()) {
  const today = vnYmd(now);
  const end = ymdOf(old.warranty_end_date);
  if (old.warranty_status !== 'ACTIVE' || !end || today > end) return null;
  return { warranty_start_date: today, warranty_end_date: end };
}

// Trạng thái hiển thị: PENDING (chưa nghiệm thu PASSED) | VALID | EXPIRING_SOON (còn <= 7 ngày) | OUT_OF_WARRANTY
// | REPLACED (đã đổi linh kiện mới) | VOID (đã hủy).
export function materialWarrantyStatus(row, now = new Date()) {
  if (row.warranty_status !== 'ACTIVE') return row.warranty_status;
  // Đã kích hoạt nhưng chưa tới ngày hiệu lực (dữ liệu nghiệm thu trước 01/12/2026 bắt đầu từ hôm sau) -> vẫn hiện PENDING.
  if (vnYmd(now) < ymdOf(row.warranty_start_date)) return 'PENDING';
  const remaining = diffDaysYmd(vnYmd(now), ymdOf(row.warranty_end_date));
  return remaining < 0 ? 'OUT_OF_WARRANTY' : remaining <= EXPIRING_SOON_DAYS ? 'EXPIRING_SOON' : 'VALID';
}

// Dòng material_warranty -> dữ liệu trả về (khách + văn phòng). Không có người đổi trạng thái (nội bộ).
export function toMaterialWarranty(row, now = new Date()) {
  const end = ymdOf(row.warranty_end_date);
  return {
    material_warranty_id: toId(row.material_warranty_id),
    serial_number: row.serial_number ?? null,
    warranty_code: row.warranty_code ?? null,
    external_warranty_code: row.external_warranty_code ?? null,
    warranty_days: Number(row.warranty_days),
    starts_at: ymdOf(row.warranty_start_date),
    expires_at: end,
    remaining_days: row.warranty_status === 'ACTIVE' ? diffDaysYmd(vnYmd(now), end) : null,
    status: materialWarrantyStatus(row, now),
    replaces_id: row.replaces_id == null ? null : toId(row.replaces_id),
    status_reason: row.status_reason ?? null,
    status_changed_at: toIsoTimestamp(row.status_changed_at),
  };
}
