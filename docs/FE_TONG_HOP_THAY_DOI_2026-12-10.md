# Tổng hợp thay đổi backend cho FE: đợt sửa lỗi UAT 10/12/2026

Tài liệu này gom mọi thay đổi API trong đợt sửa lỗi sau UAT ngày 10/12/2026, chia theo **Web admin** và **App mobile** (khách / thợ).
Base path vẫn là `/api/v1`. Response vẫn theo dạng `{ success, code, message, data }`.
**Mọi thay đổi đều chỉ thêm, không đổi hay bỏ trường cũ.** Màn hình hiện tại không bị hỏng nếu chưa cập nhật.

Tóm tắt:

| # | Thay đổi | Web | App khách | App thợ | FE có phải sửa? |
|---|---|:-:|:-:|:-:|---|
| 1 | Doanh thu trên báo cáo + trang chủ | ✅ | | | Có: thêm ô / biểu đồ doanh thu |
| 2 | API soạn checklist (quy trình) cho dịch vụ | ✅ | gián tiếp | gián tiếp | Web: có, màn soạn checklist. App: không |
| 3 | Lọc nhật ký hoạt động theo ngày | ✅ | | | Có: thêm bộ chọn ngày |
| 4 | Vật tư kho cũng có mã bảo hành `BHLK-…` | ✅ | ✅ | | Nên kiểm tra lại cách hiển thị |
| 5 | Nhắc hết hạn bảo hành theo hạn bảo hành dịch vụ | | ✅ | | Không |
| 6 | Đăng nhập được ngay sau khi đặt lại mật khẩu | ✅ | ✅ | ✅ | Không |
| 7 | Mô tả lỗi khi đặt đơn vẫn **không bắt buộc** | | ✅ | | Không (giữ nguyên) |

---

## A. WEB ADMIN

### A1. Doanh thu: `GET /reports/summary` và `GET /dashboard`

**Doanh thu** là tổng **số tiền cuối của hóa đơn** của các đơn **hoàn tất** (COMPLETED), tính theo **ngày hoàn tất** (giờ VN).
Đây không phải tiền đã thu. Tiền còn nợ vẫn xem ở trang Công nợ (`/office/receivables`).

`GET /reports/summary?from=YYYY-MM-DD&to=YYYY-MM-DD` (quyền `report.read`) có thêm khối `revenue`:

```json
"revenue": {
  "total": 15395000,
  "orders_counted": 25,
  "orders_missing_amount": 0,
  "daily": [
    { "date": "2026-12-09", "amount": 250000 },
    { "date": "2026-12-10", "amount": 15145000 }
  ]
}
```

- Tiền là **number** (VND).
- `revenue.daily` có đủ mọi ngày trong kỳ (ngày trống thì `amount: 0`), cùng thứ tự với `daily` cũ, nên vẽ chung trên một biểu đồ được.
- `orders_missing_amount > 0` nghĩa là có đơn hoàn tất trước ngày 10/12/2026 chưa được điền số tiền, nên doanh thu đang thiếu. Hiện một dòng nhắc nhỏ, ví dụ "Doanh thu chưa gồm X đơn cũ". Backend sẽ chạy lệnh điền bù sau khi deploy.

`GET /dashboard`: khối `operations` (người có `report.read`) có thêm:

```json
"revenue": { "today": 15145000, "last_7_days": 15645000, "orders_missing_amount": 0 }
```

`revenue` có thể là `null`. Khi đó ẩn ô doanh thu.

### A2. Soạn checklist (quy trình) cho dịch vụ: `PUT /services/:id/procedure`

Trước đây chỉ có API xem, không có cách tạo các bước cho dịch vụ mới. Nay có API ghi, nằm trên trang quản lý dịch vụ.

- Quyền `service.manage` (cùng quyền với tạo / sửa dịch vụ). API cũng có ở `/management/services/:id/procedure` và `/admin/services/:id/procedure`.
- API **thay toàn bộ** quy trình: gửi cả danh sách bước theo thứ tự muốn lưu. Server tự đánh `step_no` 1, 2, 3…. Gửi `steps: []` để xóa quy trình.

```json
{
  "steps": [
    { "title": "Kiểm tra máy", "items": ["Hỏi tình trạng", "Chụp tem máy"], "require_photo": true },
    { "title": "Vệ sinh dàn lạnh", "is_required": false },
    { "title": "Chạy thử" }
  ]
}
```

| Trường | Kiểu | Ràng buộc | Mặc định |
|---|---|---|---|
| `steps` | mảng | 0–30 bước | bắt buộc |
| `title` | chuỗi | 1–200 ký tự | bắt buộc |
| `items` | mảng chuỗi | 0–30 mục, mỗi mục 1–200 ký tự | `[]` |
| `require_photo` | boolean | thợ phải chụp ảnh khi xong bước | `false` |
| `is_required` | boolean | `false` = thợ được bỏ qua bước | `true` |

- Không nhận trường lạ.
- Thành công trả 200 `SERVICE_PROCEDURE_UPDATED` với `{ service_id, steps: [{ step_no, title, items, require_photo, is_required }] }`.
- Lỗi:
  - 400 `VALIDATION_ERROR` (dữ liệu sai; `errors[].field` chỉ ra trường lỗi);
  - 403 khi thiếu quyền;
  - 404 `SERVICE_NOT_FOUND`.
- **Xem** quy trình trên màn quản trị: `GET /services/:id/procedure` (quyền `service.read` hoặc `service.manage`), xem được cả dịch vụ **đang ẩn**. API công khai `GET /customer/services/:id/procedure` vẫn trả 404 với dịch vụ ẩn, chỉ dùng cho khách.
- Gợi ý UI:
  - danh sách bước kéo thả để đổi thứ tự;
  - mỗi bước có tiêu đề, các mục con, và hai công tắc "Bắt buộc ảnh" / "Bắt buộc làm";
  - một nút "Lưu quy trình".
- Sửa quy trình chỉ áp dụng cho **đơn đặt sau đó**. Đơn cũ giữ các bước đã chụp lúc đặt. Nên ghi chú điều này trên màn hình.

### A3. Lọc nhật ký hoạt động theo ngày: `GET /admin/activity-logs`

Thêm 2 tham số (dùng chung được với `type`, `action`, `entity`, `actor_id`, `page`, `limit`):

| Tham số | Định dạng | Ý nghĩa |
|---|---|---|
| `from` | `YYYY-MM-DD` | từ ngày (giờ VN, tính cả ngày này) |
| `to` | `YYYY-MM-DD` | đến ngày (giờ VN, tính cả ngày này) |

- Ví dụ: `/admin/activity-logs?actor_id=12&from=2026-12-01&to=2026-12-10`.
- Sai định dạng, hoặc `from` sau `to`, trả 400 `VALIDATION_ERROR`.
- Gợi ý UI: thêm bộ chọn khoảng ngày cạnh bộ lọc người thao tác.
- Nhật ký chỉ giữ 5.000 thao tác gần nhất (`retention.max_entries`), nên khoảng ngày quá xa có thể trả rỗng.

### A4. Mã bảo hành linh kiện `BHLK-…` cho cả vật tư kho

Xem mục chung C1. Trên web, mã này hiện ở chi tiết đơn của văn phòng (`GET /office/requests/:id` → `quotations[].items[].warranties[]`) và ở sổ bảo hành.

---

## B. APP MOBILE

### B1. App khách: nhắc hết hạn bảo hành (không phải sửa)

- Thông báo `WARRANTY_EXPIRING_SOON` vẫn giữ nguyên `type` và các trường (`icon`, `title`, `body`).
- Đơn có giai đoạn 2: nội dung nói "hỗ trợ bảo hành" (kiểm tra tại nhà miễn phí, linh kiện tính phí theo ưu đãi hạng thành viên), không còn ghi "bảo hành miễn phí".
- Thay đổi: mốc D-7 / D-3 / D-1 giờ tính theo **ngày hết bảo hành của dịch vụ** (hết giai đoạn 2, `membership_support_end_date`), không còn tính theo ngày hết 3 ngày bảo hành miễn phí đầu tiên.
- Đơn không có dịch vụ được bảo hành vẫn nhắc theo mốc 3 ngày.
- Vì vậy khách sẽ nhận nhắc gần cuối kỳ bảo hành thật (ví dụ ngày 83, 87, 89 của bảo hành 90 ngày).

### B2. App khách: checklist của dịch vụ mới (không phải sửa)

- Các dịch vụ được web soạn checklist (mục A2) sẽ có các bước trong `GET /customer/services/:id/procedure`.
- Các bước cũng nằm trong chi tiết đơn đặt sau đó, cùng API và cùng dạng như trước.

### B3. App thợ: checklist của đơn (không phải sửa)

- Đơn của dịch vụ mới có checklist giống các dịch vụ cũ.
- Vẫn tick bước, chụp ảnh và bỏ qua bước không bắt buộc qua đúng các API hiện có.

### B4. App khách: mã `BHLK-…` cho vật tư kho

Xem mục chung C1. Mã hiện trong chi tiết đơn của khách (`GET /customer/requests/:id` → `quotations[].items[].warranties[]`). App thợ không nhận danh sách bảo hành linh kiện, nên không bị ảnh hưởng.

### B5. App khách: mô tả lỗi khi đặt đơn (không phải sửa)

- Nhóm chốt **giữ không bắt buộc**, vì nhiều khi khách không biết mô tả thế nào.
- `problem_description` có thể bỏ trống. Không thêm kiểm tra bắt buộc ở app.

---

## C. CHUNG CHO WEB VÀ APP KHÁCH

### C1. Mã bảo hành linh kiện cho cả vật tư kho

- Trước đây chỉ linh kiện **mua ngoài** có `warranty_code` (`BHLK-<mã đơn>`, `-2`, `-3`…); vật tư kho HRMSS trả `warranty_code: null`.
- Từ 10/12/2026, **mọi** dòng bảo hành linh kiện đều có mã. Số thứ tự đánh chung theo thứ tự dòng báo giá.

```json
"warranties": [
  { "warranty_code": "BHLK-REQ-4821375612-3", "external_warranty_code": null, "warranty_days": 180, "status": "VALID" }
]
```

- **Dữ liệu cũ** của vật tư kho vẫn có thể có `warranty_code: null`. Phải hiển thị được khi thiếu mã: ẩn dòng mã hoặc ghi "—".
- Phân biệt hàng kho và hàng mua ngoài: vẫn dựa vào `is_external_purchase` của dòng báo giá. Không dựa vào việc có hay không có `warranty_code`.
- Mã `external_warranty_code` (mã của hãng) vẫn chỉ có ở hàng mua ngoài.

### C2. Đăng nhập ngay sau khi đặt lại mật khẩu (không phải sửa)

- Trước đây, sau nhiều lần nhập sai rồi đặt lại mật khẩu, đăng nhập bằng mật khẩu mới vẫn bị 429 `LOGIN_RATE_LIMIT` tới 15 phút.
- Nay đặt lại mật khẩu thành công thì đăng nhập được ngay trên cùng thiết bị.
- Mã lỗi 429 `LOGIN_RATE_LIMIT` (nhập sai quá nhiều lần) vẫn giữ nguyên. Nên hiện kèm gợi ý "Quên mật khẩu?".
