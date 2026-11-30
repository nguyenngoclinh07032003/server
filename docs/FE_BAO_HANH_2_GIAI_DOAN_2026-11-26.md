# Bảo hành 2 giai đoạn: backend đã làm gì, app và web cần làm gì (26/11/2026)

Dành cho: Linh (app khách + app thợ), Duy (web văn phòng). Backend làm theo tài liệu
`HUONG-DAN-TRIEN-KHAI-BAO-HANH-2-GIAI-DOAN-WEB-APP-BE.md`. **App và web bản cũ vẫn chạy được**: chỉ thêm trường mới, không xóa / đổi trường cũ.

> **Cập nhật 01/12/2026** (đặc tả `backend/docs/BACKEND-WARRANTY-REWORK-SPEC-2026-12-01.md`) — các điểm dưới đây thay cho mô tả cũ trong tài liệu này:
> - Đơn **không có dịch vụ bảo hành** (`warranty_days` null/0: vệ sinh, bơm ga…) **không có thẻ** (`warranty: null`, ngày bảo hành `null`), không vào `GET /office/warranties`; khách gửi bảo hành nhận `409 NO_WARRANTY`. Khắc phục 72 giờ cho đơn này là đơn `KP-` do văn phòng tạo.
> - Đơn có bảo hành: `status` / `starts_at` / `expires_at` / `warranty_days` của thẻ = **bảo hành dịch vụ** (bắt đầu ngày nghiệm thu, hết hạn = bắt đầu + số ngày). `current_phase`, `phase_1`, `phase_2`, `allowed_action` giữ nguyên.
> - `POST /office/requests/:id/rework` chỉ trong **đúng 72 giờ** sau khi đơn gốc hoàn thành, luôn `REWORK_FREE`, 0đ, giữ toàn bộ dịch vụ. Quá 72 giờ → **400** `REWORK_WINDOW_EXPIRED`; đã có đơn mở → **409** `REWORK_ALREADY_EXISTS`.

## 1. Luật mới (tóm tắt — cập nhật 27/11/2026)

| | Giai đoạn 1 `FREE_WARRANTY` (Tái khám / tái sửa chữa) | Giai đoạn 2 `MEMBERSHIP_SUPPORT` (Bảo hành dịch vụ) | Hết hạn `EXPIRED` |
|---|---|---|---|
| Thời gian | **Cố định 3 ngày — dịch vụ nào cũng có** (kể cả vệ sinh, bơm ga...) | **Theo số ngày bảo hành của dịch vụ** (`service.warranty_days`, vd. 30 / 60 / 90 ngày). Dịch vụ không bảo hành = không có Giai đoạn 2 | Sau Giai đoạn 2 (hoặc sau 3 ngày với dịch vụ không bảo hành) |
| Khách được gì | Tái khám / tái sửa chữa lại **miễn phí 100%** cho mọi dịch vụ trong đơn | Miễn phí 100% phí kiểm tra tại nhà; thay linh kiện thì thợ báo giá, linh kiện giảm theo hạng | Đặt đơn mới |
| Đơn sinh ra khi gửi | Đơn `warranty_kind = REWORK_FREE` (0đ, giữ toàn bộ dịch vụ đơn gốc) | Đơn `warranty_kind = FOLLOW_UP_INSPECTION` (chỉ gồm các dịch vụ có bảo hành) | — |

- Cả hai giai đoạn bắt đầu cùng ngày: **ngay ngày nghiệm thu PASSED** (giờ VN; bắt đầu ngay ngày nghiệm thu từ 01/12/2026, trước đó là ngày sau ngày nghiệm thu). Giai đoạn 1 hết sau **3 ngày**; Giai đoạn 2 (nếu có dịch vụ bảo hành) hết hạn vào ngày bắt đầu + max(3 ngày, số ngày bảo hành dịch vụ), nối tiếp ngay sau Giai đoạn 1.
  Ví dụ: nghiệm thu 25/11, dịch vụ sửa điều hòa bảo hành 60 ngày, khách Bạc. Giai đoạn 1 (tái khám 3 ngày) từ 26/11 đến 29/11, Giai đoạn 2 (bảo hành dịch vụ 60 ngày) từ 30/11 đến 25/01/2027.
- **Đơn chỉ gồm dịch vụ không bảo hành (vệ sinh, bơm ga...):** vẫn có **3 ngày Giai đoạn 1 (tái khám / tái sửa chữa miễn phí)**, nhưng `phase_2 = null` và hết hạn sau 3 ngày.
- **Giai đoạn 1** giữ toàn bộ dịch vụ của đơn gốc; **Giai đoạn 2** chỉ gồm các dịch vụ có bảo hành (ví dụ đơn "sửa điều hòa + vệ sinh" thì sang Giai đoạn 2 chỉ bảo hành "sửa điều hòa").
- Đơn nghiệm thu **trước** khi deploy bản này giữ nguyên như cũ.
- Ngày luôn ở dạng `YYYY-MM-DD` theo giờ VN, giống các ngày bảo hành hiện có. Tài liệu gốc ghi dạng timestamp, backend không dùng dạng đó.

## 2. Thẻ bảo hành: `GET /customer/requests/:id` (mới) và `GET /office/requests/:id`

Chi tiết đơn **của khách** giờ cũng có `warranty`; trước đây chỉ có ở văn phòng. Đơn bảo hành thì `warranty = null`.

```json
"warranty": {
  "warranty_code": "BH-REQ-1001",
  "warranty_days": 3, "starts_at": "2026-11-26", "expires_at": "2026-11-29", "remaining_days": 3,
  "status": "EXPIRING_SOON", "terms": "Bảo hành kỹ thuật 3 ngày ...",
  "current_phase": "FREE_WARRANTY",
  "phase_1": { "title": "Bảo hành dịch vụ miễn phí 100%", "warranty_days": 3, "starts_at": "2026-11-26",
               "expires_at": "2026-11-29", "remaining_days": 3, "is_active": true },
  "phase_2": { "title": "Đặc quyền hỗ trợ Hạng Bạc", "tier_code": "silver", "tier_name": "Bạc", "support_days": 60,
               "starts_at": "2026-11-30", "expires_at": "2027-01-25", "remaining_days": 60, "is_active": false,
               "part_discount_percent": 0,
               "benefits": ["Miễn phí 100% phí kiểm tra tại nhà (trị giá 80.000đ)"] },
  "allowed_action": "CLAIM_FREE_REWORK"
}
```

- `current_phase`: `PENDING` (chưa nghiệm thu; từ 01/12/2026 chính ngày nghiệm thu đã là `FREE_WARRANTY`) | `FREE_WARRANTY` | `MEMBERSHIP_SUPPORT` | `EXPIRED`.
- `allowed_action`: `CLAIM_FREE_REWORK` (giai đoạn 1) | `CLAIM_MEMBER_INSPECTION` (giai đoạn 2) | `BOOK_NEW_REQUEST` (hết hạn) | `null` (chưa bắt đầu).
- `phase_1` và `phase_2` đều `null` khi dịch vụ không có bảo hành. `phase_2 = null` khi đơn chưa nghiệm thu hoặc là đơn cũ.
- `remaining_days`: số ngày còn lại tới hạn của giai đoạn đó. Bằng 0 khi đã qua, `null` khi chưa bắt đầu.
- `benefits`: phí kiểm tra lấy từ cấu hình máy chủ `INSPECTION_FEE_VND`. Nếu phí đang là 0đ thì chỉ ghi "Miễn phí 100% phí kiểm tra tại nhà", không kèm "trị giá". Dòng giảm % linh kiện chỉ có khi hạng có giảm (Vàng 5%, Kim cương 10%).
- Các trường cũ (`warranty_days`, `expires_at`, `remaining_days`, `status`, `terms`) **vẫn là của giai đoạn 1** như trước.
- Trường thêm trong đơn (cả danh sách lẫn chi tiết): `warranty_kind`, `membership_tier_code`, `membership_support_days`, `membership_support_end_date`.

## 3. App khách (Linh)

1. **Thẻ bảo hành 2 tầng** (tài liệu mục 3.1): đọc `warranty.current_phase`, `phase_1`, `phase_2`. Không cần tự tính ngày.
2. **Nút gửi yêu cầu:** vẫn gọi `GET /customer/requests/:id/warranty-eligibility` rồi `POST /customer/requests/:id/warranty` (không đổi body). Phần kiểm tra trả thêm:
   - `warranty_kind`: loại đơn sẽ tạo, `REWORK_FREE` hoặc `FOLLOW_UP_INSPECTION`. App chọn hộp thoại theo trường này (mục 3.2 tài liệu).
   - `current_phase`, `free_warranty_end_date`, `membership_support_end_date`.
   - `warranty_end_date`, `available_dates` và `max_selectable_date` nay là của **giai đoạn đang gửi**. Ở giai đoạn 2, khách chọn được ngày tới hết giai đoạn 2.
   - Ngày cuối giai đoạn 1 sau 18h00 (hết ca): backend tự chuyển sang `FOLLOW_UP_INSPECTION` từ hôm sau, không trả `WARRANTY_FINAL_DAY_CUTOFF` nữa, trừ khi không còn giai đoạn 2.
   - Chỉ khi hết cả hai giai đoạn mới trả `WARRANTY_EXPIRED`.
3. **Đơn bảo hành mới:** `request.warranty_kind`. Thông báo `WARRANTY_REQUESTED` có tiêu đề và nội dung riêng cho đơn kiểm tra.
4. **Hóa đơn đơn `FOLLOW_UP_INSPECTION`** (`GET /customer/requests/:id/bill`): tính như đơn thường theo báo giá khách đã duyệt.
   - Linh kiện giảm theo `tier_part_discount_percent` của hạng.
   - Không sửa gì thì 0đ.
   - Không bao giờ mất phí kiểm tra, kể cả khi từ chối báo giá tại nhà.
5. **Bảng hạng `GET /config/public`:** `tiers[].warranty_days` đổi thành 30 / 60 / 90 / 120. Đây là số ngày giai đoạn 2, trước đây là 60 / 75 / 90 / 120. Hằng `TIERS` trong app cũng nên đổi theo.

## 4. App thợ (Linh)

- Việc của thợ có `request.warranty_kind` (`GET /technician/jobs`, `GET /technician/jobs/:id`).
- `FOLLOW_UP_INSPECTION`: thợ kiểm tra miễn phí. Nếu cần sửa hoặc thay linh kiện thì **lập báo giá như đơn thường** (`POST /technician/jobs/:id/quotations`) để khách duyệt. Không cần bấm "ngoài bảo hành". Không sửa gì thì nộp biên bản luôn.
- `REWORK_FREE`: như đơn bảo hành hiện nay (0đ; hỏng do người dùng thì vẫn dùng `POST /technician/jobs/:id/out-of-warranty`).

## 5. Web văn phòng (Duy)

1. **Sổ thẻ bảo hành** (tài liệu mục 4.1): API mới `GET /office/warranties`.
   - Quyền: `request.read.all` hoặc `request.manage`.
   - Tham số: `phase` = `ALL` (mặc định) | `PENDING` | `FREE_WARRANTY` | `MEMBERSHIP_SUPPORT` | `EXPIRED`; `search` = mã đơn, tên hoặc SĐT; `page`, `limit` (tối đa 100).
   - Sắp xếp: đơn mới nghiệm thu đứng trước.
   - Kết quả:
     ```json
     { "items": [ { "request_id": 7, "request_code": "REQ-1001", "request_status": "COMPLETED", "customer_id": 3,
                    "contact_name": "...", "contact_phone": "...", "warranty": { "...": "như mục 2" } } ],
       "pagination": { "page": 1, "limit": 20, "total": 1, "totalPages": 1 } }
     ```
   - Badge theo tài liệu:
     - "Gói dịch vụ: N ngày" = `phase_1.warranty_days`.
     - "Hỗ trợ Hạng X: N ngày" = `phase_2.title` / `support_days`.
     - "Còn N ngày" = `remaining_days` của giai đoạn đang `is_active`.
2. **Nút [Tạo Rework]:** vẫn là `POST /office/requests/:id/rework` (body không đổi).
   - Từ 01/12/2026: chỉ tạo được trong **đúng 72 giờ** sau khi đơn gốc hoàn thành (mọi đơn, kể cả vệ sinh), luôn `REWORK_FREE`, 0đ, giữ toàn bộ dịch vụ, gán lại thợ cũ.
   - Quá 72 giờ → **400** `REWORK_WINDOW_EXPIRED` (trước là 409 và còn tạo được khi đơn gốc còn giai đoạn 1/2). Đơn gốc đang có đơn bảo hành/khắc phục mở → **409** `REWORK_ALREADY_EXISTS` (trước là `WARRANTY_ALREADY_OPEN`).
   - Còn bảo hành dịch vụ sau 72 giờ: khách gửi yêu cầu bảo hành `BH-` từ app, văn phòng duyệt ở mục 5.
3. **Modal chi tiết đơn** (mục 4.2): `GET /office/requests/:id`, đọc `warranty` như mục 2. Thanh tiến trình 2 đoạn = `phase_1` / `phase_2`.
4. **Lập biên bản nghiệm thu PASSED** (`POST /office/requests/:id/acceptance-records`): kết quả trả thêm `membership_support_started` (hạng, số ngày, hạn giai đoạn 2) bên cạnh `warranty_started`.
5. **Duyệt hồ sơ bảo hành:** chỉ cảnh báo `APPROVED_OUT_OF_WARRANTY` khi đơn gốc đã hết **cả** giai đoạn 2 hoặc đơn gốc không có bảo hành dịch vụ.

## 6. Khác với tài liệu gốc (backend chọn để không làm hỏng dữ liệu / app cũ)

| Tài liệu | Backend | Lý do |
|---|---|---|
| Bảng `warranties`, cột `current_phase` lưu sẵn | Thêm 4 cột vào `service_request`; `current_phase` tính lúc đọc | Hệ thống không có bảng `warranties`. Lưu sẵn thì phải có job đổi sang ngày thứ 4 |
| Mốc là timestamp, cộng giờ từ lúc nghiệm thu | Ngày `YYYY-MM-DD` giờ VN, bắt đầu ngay ngày nghiệm thu | Luật chốt 01/12/2026 (thay luật 24/11 "ngày sau nghiệm thu") |
| Loại đơn `STANDARD_REQUEST` cho hết hạn | Đơn thường `STANDARD` như cũ; `allowed_action = BOOK_NEW_REQUEST` | Database chỉ có 2 loại đơn `STANDARD` / `WARRANTY`; loại bảo hành nằm ở `warranty_kind` |
| Mã hạng `COPPER/SILVER/...`, tên "Đồng" | Mã `member/silver/gold/diamond`, tên "Thành viên" giữ nguyên; chỉ đổi số ngày | Đơn và app đang lưu mã cũ. Muốn đổi tên "Thành viên" thành "Đồng" thì app và backend phải đổi cùng lúc |
| Ví dụ "Hạng Bạc giảm 10% linh kiện" | % giảm giữ như cũ: Bạc 0%, Vàng 5%, Kim cương 10% | Tài liệu chỉ ghi "giảm theo hạng"; số 10% trong ví dụ không khớp bảng hạng |
| `allowed_action` khi hết hạn chưa ghi | `BOOK_NEW_REQUEST` | — |

## 7. Database (Khánh / người chạy trên VPS)

Chạy phần "Bảo hành 2 giai đoạn (26/11/2026)" ở cuối `database/schema.sql`. Phần này chỉ thêm cột, ràng buộc và index, chạy lại an toàn. **Chạy trước khi deploy backend mới.**
