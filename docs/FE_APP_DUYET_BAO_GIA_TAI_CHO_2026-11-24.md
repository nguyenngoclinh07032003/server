# App thợ: khách không có app đồng ý báo giá tại chỗ (24/11/2026)

## Vì sao cần

Đơn văn phòng đặt hộ qua hotline có thể là khách **chưa có tài khoản app**. Trước đây báo giá chỉ gửi vào app của khách,
nên khách này không duyệt được: thợ bị kẹt, sau 24 giờ đơn tự hủy.

Giờ thợ trao đổi giá trực tiếp với khách, nhập báo giá lên app như cũ, khách đồng ý thì **ký lên báo giá** và thợ **chụp ảnh** gửi lên làm bằng chứng.

## Thay đổi từ BE

1. **Không báo giá trước khi đi** với khách không có app:
   `POST /technician/jobs/:id/quotation` khi chưa check-in → **409 `PRE_VISIT_QUOTE_NEEDS_APP`**.
   Thợ cứ xuất phát, đến nơi kiểm tra rồi báo giá tại chỗ. Khách có app: không đổi.
2. **Endpoint mới** (chỉ thợ chính, đã check-in, đơn đang chờ duyệt báo giá tại chỗ):

```http
POST /api/v1/technician/jobs/:id/quotation/onsite-approval
```

```json
{
  "photo_ids": [456],
  "note": "Khách ký trên báo giá giấy"
}
```

- `photo_ids`: 1–5 ảnh báo giá có chữ ký khách, **tải trước** qua `POST /uploads` kèm `job_id` (như ảnh các bước).
- `note`: tùy chọn, tối đa 500 ký tự.
- Thành công → `200`, `code: "QUOTATION_APPROVED_ON_SITE"`, `data { job }`. Báo giá thành `APPROVED`, đơn sang `READY_FOR_REPAIR`
  (giống khách duyệt trên app) → thợ làm tiếp, mua linh kiện, hoàn thành như bình thường.

| Lỗi | Mã | Khi nào | App xử lý |
|---|---|---|---|
| 409 | `CUSTOMER_HAS_APP` | Khách có tài khoản app | Nhắc khách duyệt trên app của họ |
| 409 | `INVALID_VISIT_STATE` | Chưa check-in, hoặc đơn không còn chờ duyệt | Làm mới việc |
| 404 | `QUOTATION_NOT_FOUND` | Chưa gửi báo giá | Gửi báo giá trước |
| 400 | `INVALID_PHOTO` | Ảnh không phải của thợ cho việc này | Chụp và tải lại |
| 400 | `VALIDATION_ERROR` | Thiếu ảnh / quá 5 ảnh / trường lạ | Sửa form |
| 403 | `LEAD_ONLY` | Thợ phụ | Ẩn nút với thợ phụ |

**Khách từ chối báo giá:** chưa có nút cho thợ. Thợ báo văn phòng, văn phòng hủy đơn như hiện nay.

## App cần làm

1. **Biết khách có app hay không.** Response việc của thợ chưa có cờ này. Cách đơn giản: hiện nút "Khách đồng ý tại chỗ"
   khi đơn đang `DIAGNOSED_PENDING_QUOTATION`; nếu BE trả `CUSTOMER_HAS_APP` thì báo "Khách dùng app, nhờ khách duyệt trên app"
   và ẩn nút cho đơn đó. Muốn hiện đúng ngay từ đầu thì báo BE thêm cờ `customer_has_app` vào job.
2. **Màn báo giá (sau khi check-in):** thêm nút **"Khách đồng ý tại chỗ"** → mở camera chụp báo giá có chữ ký →
   `POST /uploads` (kèm `job_id`) → gọi `onsite-approval` với `photo_ids` vừa tải → làm mới việc.
3. **Báo giá trước khi đi:** bắt lỗi `PRE_VISIT_QUOTE_NEEDS_APP`, hiện "Khách không dùng app: đến nơi kiểm tra rồi báo giá tại chỗ".
4. Thêm thông báo lỗi tiếng Việt cho các mã ở bảng trên.

## Kiểm tra

1. Văn phòng đặt đơn hotline với SĐT chưa có tài khoản (`has_account: false`). Thợ thử báo giá trước khi đi → 409 `PRE_VISIT_QUOTE_NEEDS_APP`.
2. Thợ đi, check-in, gửi báo giá → đơn `DIAGNOSED_PENDING_QUOTATION`.
3. Chụp ảnh báo giá có chữ ký → `onsite-approval` → 200, đơn `READY_FOR_REPAIR`, thợ làm tiếp và hoàn thành được.
4. Đơn của khách có app → `onsite-approval` trả 409 `CUSTOMER_HAS_APP`.
5. Web văn phòng: lịch sử đơn có dòng "Khách đồng ý báo giá … tại chỗ, có chữ ký (ảnh #…)".
