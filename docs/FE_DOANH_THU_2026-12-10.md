# Doanh thu trên báo cáo và trang chủ web (10/12/2026)

Doanh thu = tổng **số tiền cuối của hóa đơn** (`amount_due`) của các đơn **hoàn tất** (COMPLETED), tính theo **ngày hoàn tất** (giờ VN).
Server chốt số tiền này vào `service_request.final_bill_amount` khi đơn được nghiệm thu hoàn tất (văn phòng nghiệm thu hoặc payOS tự nghiệm thu). Không phải tiền đã thu: muốn xem tiền còn nợ thì dùng trang Công nợ (`/office/receivables`).

## `GET /reports/summary?from=&to=` (quyền `report.read`)

Thêm khối `revenue` (các trường cũ giữ nguyên):

```json
"revenue": {
  "total": 15395000,
  "orders_counted": 25,
  "orders_missing_amount": 0,
  "daily": [{ "date": "2026-12-09", "amount": 250000 }, { "date": "2026-12-10", "amount": 15145000 }]
}
```

- Tiền là **number** (VND). `daily` có đủ mọi ngày trong kỳ (ngày không có đơn = 0), cùng thứ tự với `daily` cũ.
- `orders_missing_amount` > 0: có đơn hoàn tất trước khi có tính năng này, chưa được điền số tiền. Hiện cảnh báo nhỏ "doanh thu chưa đủ dữ liệu cũ". Backend điền bằng `npm run backfill:final-bill --workspace backend`.

## `GET /dashboard`, khối `operations`

```json
"revenue": { "today": 15145000, "last_7_days": 15645000, "orders_missing_amount": 0 }
```

Có thể là `null` nếu server chưa trả số liệu doanh thu; khi đó FE ẩn ô doanh thu.
