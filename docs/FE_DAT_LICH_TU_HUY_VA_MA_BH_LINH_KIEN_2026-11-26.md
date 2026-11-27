# Đặt lịch, tự hủy đơn chưa có thợ, mã bảo hành linh kiện (26/11/2026)

Áp dụng cho: app khách, app thợ, web văn phòng. Có 3 thay đổi ở BE, trong đó **app khách bắt buộc phải sửa** (mục 1).

## 1. App khách — đặt lịch với giờ hẹn đã qua bị chặn

### Lỗi cũ
Đơn vừa đặt tự biến mất sau khoảng 30 giây. Nguyên nhân là app gửi `preferred_time` đã ở quá khứ, rồi scheduler (quét mỗi 60 giây) tự hủy đơn vì "quá giờ hẹn".

App gửi giờ quá khứ vì 2 lỗi:

| Chỗ | Lỗi |
|---|---|
| `src/utils/dateTime.js` → `minSelectableMinute` | Tính giờ được chọn sớm nhất theo **giờ của máy** (`now.getHours()`). Máy để múi UTC (emulator thường như vậy) thì chậm hơn giờ VN 7 tiếng. |
| `src/services/syncService.js` → `buildPreferredTimeIso` | Gắn cứng `+07:00` và chỉ đọc phần giờ: khung `"14h45 - 16h45"` thành 14:00, **mất phần phút**. Nếu lỗi thì trả về `new Date()`, tức là giờ hiện tại, cũng là quá khứ. |

### BE từ hôm nay
`POST /customer/requests` (khách đặt trên app) với `preferred_time` ≤ giờ hiện tại trả:

```json
{
  "success": false,
  "code": "VALIDATION_ERROR",
  "message": "Appointment time must be in the future.",
  "errors": [{ "field": "preferred_time", "message": "Appointment time has already passed." }],
  "data": null
}
```

Đặt qua hotline của văn phòng thì không bị chặn bởi luật này.

### App cần sửa
1. Tính "giờ hiện tại" theo **giờ VN**, không theo múi giờ máy:
   ```js
   // Giờ VN hiện tại (phút trong ngày), không phụ thuộc múi giờ máy.
   const vnNow = new Date(Date.now() + 7 * 3600e3);
   const nowTotal = vnNow.getUTCHours() * 60 + vnNow.getUTCMinutes();
   ```
   Ngày "hôm nay" trong `nextDays` cũng phải lấy theo giờ VN (dùng `getUTC*` của `vnNow`).
2. `buildPreferredTimeIso` phải đọc cả phần phút:
   ```js
   const m = /(\d{1,2})h(\d{2})?/.exec(slot || '');
   const hh = pad(Math.min(23, Math.max(0, Number(m?.[1] ?? 9))));
   const mm = pad(Number(m?.[2] ?? 0));
   return new Date(`${baseDate}T${hh}:${mm}:00+07:00`).toISOString();
   ```
   Lỗi thì **không** trả `new Date()`. Hãy báo người dùng chọn lại giờ.
3. Gặp 400 có `errors[0].field === 'preferred_time'` thì hiện "Khung giờ đã qua, vui lòng chọn giờ khác" và đưa người dùng về bước chọn giờ.

## 2. Tự hủy đơn chưa có thợ: sau 1 ngày (trước đây: ngay khi tới giờ hẹn)

> **Cập nhật 27/11/2026: bỏ khoảng chờ 1 ngày.**
> - **Trước giờ hẹn**, chưa có thợ: **giữ đơn chờ thợ** (`RECEIVED`). Văn phòng được báo `REQUEST_UNASSIGNED` để gán tay hoặc đổi lịch.
> - **Tới giờ hẹn** mà vẫn chưa có thợ: **tự hủy như bình thường** (`CANCELLED_BY_STAFF`, trả voucher, báo `REQUEST_AUTO_CANCELLED`).
> - Cấu hình nằm ở `SCHEDULER_POLICY.unassignedCancelAfterHours`: `0` là hủy ngay khi tới giờ hẹn (mặc định); số giờ > 0 là chờ thêm ngần ấy giờ; `null` là không tự hủy.
> - Bảng dưới là luật 26/11 (chờ thêm 24 giờ), nay không dùng nữa.

| Việc | Khi nào | Kết quả |
|---|---|---|
| Báo văn phòng `REQUEST_UNASSIGNED` (một lần) | Đơn `RECEIVED` chờ ≥ 30 phút, hoặc còn ≤ 2 giờ tới giờ hẹn | Không đổi |
| **Tự hủy** | Đơn `RECEIVED` **đã quá giờ hẹn ≥ 24 giờ VÀ đã tạo ≥ 24 giờ** | `CANCELLED_BY_STAFF`, trả voucher, báo khách và văn phòng `REQUEST_AUTO_CANCELLED` |

FE cần lưu ý:
- Đơn đã quá giờ hẹn nhưng chưa có thợ vẫn ở trạng thái `RECEIVED`, tối đa khoảng 1 ngày. App khách nên hiện "Đang tìm thợ – đã quá giờ hẹn, HRMSS sẽ liên hệ bạn". Web văn phòng vẫn gán thợ hoặc đổi lịch được như bình thường.
- Không có API hay trường mới. Lý do hủy vẫn là `Hệ thống tự hủy: quá giờ hẹn nhưng chưa có thợ nhận`.

## 3. Mã bảo hành linh kiện mua ngoài tự sinh — `warranty_code`

Luồng cũ giữ nguyên: **thợ vẫn nhập** `warranty_days` (và `external_warranty_code` nếu có) khi lập báo giá, rồi gắn ảnh hóa đơn qua `PATCH /technician/jobs/:id/quotation-items/:itemId/receipt`.

Phần mới: mỗi linh kiện mua ngoài (`external_purchase: true`) có bảo hành được server **tự gán** mã:
- Linh kiện thứ 1 trong đơn: `BHLK-<mã đơn>`
- Từ linh kiện thứ 2: `BHLK-<mã đơn>-2`, `BHLK-<mã đơn>-3`...

Quy tắc:
- App **không gửi** trường này.
- Vật tư HRMSS có `warranty_code: null`.
- Đổi linh kiện mới (`POST /office/requests/:id/material-warranties/:warrantyId/replace`) thì **giữ nguyên mã**.
- Tiền tố `BHLK-` khác với mã đơn bảo hành dịch vụ `BH-<mã đơn>`, nên hai loại mã không trùng nhau.

Trường mới nằm trong chi tiết đơn (`GET /customer/requests/:id`, `GET /office/requests/:id`), ở `quotations[].items[].warranties[]`:

```json
{
  "material_warranty_id": 12,
  "warranty_code": "BHLK-REQ-4821375612",
  "external_warranty_code": "HANG-1",
  "serial_number": "SN-1",
  "warranty_days": 180,
  "starts_at": "2026-11-27",
  "expires_at": "2027-05-26",
  "status": "VALID"
}
```

Hiển thị: app khách và web văn phòng hiện `warranty_code` làm "Mã bảo hành linh kiện". Riêng `external_warranty_code` là "Mã bảo hành hãng".

Lưu ý: các dòng bảo hành tạo **trước** khi bản này lên có `warranty_code: null`. FE phải xử lý được giá trị null.
