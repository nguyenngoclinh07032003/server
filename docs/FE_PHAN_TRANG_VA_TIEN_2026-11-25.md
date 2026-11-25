# Phân trang và kiểu tiền trong API (25/11/2026)

## 1. Phân trang: mọi danh sách trả cùng một dạng

```json
"pagination": { "page": 1, "limit": 20, "total": 0, "totalPages": 1 }
```

- `totalPages` **luôn ≥ 1**: danh sách rỗng vẫn là 1 trang.
- `total` luôn là **số**.
- Biết danh sách rỗng: dùng `items.length === 0` hoặc `total === 0`. **Không** dùng `totalPages === 0`.

Thay đổi so với trước:

| API | Trước | Nay |
|---|---|---|
| `/admin/accounts`, `/services` (quản trị), `/service-categories`, danh sách tài khoản (`users` query) | rỗng → `totalPages: 0` | `1` |
| `/technician/handovers`, `/office/handovers`, `/office/requests?status=` (hàng chờ), `/office/receivables` | không có `totalPages` | có |

Ngoại lệ: `/api/v1/users/*` vẫn trả JSON thô với `meta` riêng (`hasNext`, `hasPrev`), không đổi.

Web đã kiểm: chặn nút Next bằng `page >= totalPages`, ẩn cụm phân trang bằng `totalPages > 1` → không phải sửa.

## 2. Tiền: giữ nguyên hai kiểu, FE luôn đọc qua `Number(x)`

| Kiểu | API |
|---|---|
| Chuỗi 2 số lẻ `"300000.00"` | Chi tiết đơn (`selected_price`, `total_estimated_price`, `inspection_fee`), báo giá (`total_amount`, `unit_price`), voucher, cấu hình lương |
| Số `300000` | Hóa đơn / thanh toán (`amount_due`…), danh sách đơn văn phòng (`estimated_total`), giá vật tư |

- Các API trên **không đổi** kiểu. API mới trả tiền dạng **số**.
- FE: hiển thị qua `formatVnd(amount)`, cộng trừ qua `Number(x)`. Web đã làm đúng ở mọi chỗ.
