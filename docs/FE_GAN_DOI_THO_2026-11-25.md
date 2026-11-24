# Web văn phòng: gán cả đội thợ 1 lần (25/11/2026)

## Vấn đề

Dialog "Phân công Kỹ thuật viên" (bật "Ghép đội thợ") gọi `POST /office/requests/:id/assign-team`, trước đây BE **chưa có** endpoint này → 404 `API not found`.
Ghép 2 API cũ (`/assign` rồi `/support-technicians`) cũng không đúng: `/assign` tự bù thợ phụ ngay, nên thợ phụ người điều phối chọn có thể bị 409 hoặc đội có thêm người không chọn.

BE đã thêm endpoint để gán cả đội trong **một transaction**.

## API

```http
POST /api/v1/office/requests/:id/assign-team
```

Quyền: `request.manage` (như `/assign`). Chỉ dùng cho đơn **chờ thợ** (`RECEIVED`).

```json
{
  "lead_technician_id": 54,
  "supports": [
    { "technician_id": 60 },
    { "technician_id": 62, "category_ids": [3] }
  ],
  "note": "Mang thêm thang"
}
```

- `lead_technician_id`: thợ chính (bắt buộc).
- `supports`: 0–10 thợ phụ, không trùng nhau và không trùng thợ chính. `category_ids` bỏ trống = phần danh mục thợ đó phủ được mà thợ chính / thợ phụ đứng trước chưa giữ.
- `note`: ghi chú điều phối (tùy chọn, ≤ 1000 ký tự), lưu vào phân công của thợ chính.
- Không gửi trường khác (body strict → 400).

Thành công → `200`, `code: "TEAM_ASSIGNED"`:

```json
{
  "request_id": 71,
  "request_status": "ASSIGNED",
  "assignment_id": 88,
  "technician_id": 54,
  "assignment_source": "MANAGER",
  "supports": [{ "technician_id": 60, "assignment_id": 91, "category_ids": [3] }],
  "missing_category_ids": []
}
```

- Có chọn thợ phụ: BE **không tự bù** thêm ai. Danh mục chưa ai phụ trách trả trong `missing_category_ids` → FE cảnh báo "Còn danh mục X chưa có thợ".
- Không chọn thợ phụ (`supports` rỗng / không gửi): giống `/assign`, BE tự bù thợ phụ cho phần còn hở, kết quả nằm trong `supports`.

## Lỗi

Một thợ không hợp lệ → **không gán ai** (cả đội rollback).

| HTTP | Mã | Khi nào | `errors[].field` |
|---|---|---|---|
| 400 | `VALIDATION_ERROR` | Thiếu thợ chính, trùng thợ, quá 10 thợ phụ, trường lạ | `supports.<i>.technician_id`… |
| 404 | `TECHNICIAN_NOT_FOUND` | Không phải thợ đang hoạt động | `lead_technician_id` / `supports.<i>.technician_id` |
| 409 | `TECHNICIAN_NOT_ELIGIBLE` | Thợ không nhận việc / đủ 3 việc / trùng giờ / không phủ danh mục nào; `message` = mã lý do | như trên |
| 409 | `TECHNICIAN_NOT_ELIGIBLE` | `category_ids` có danh mục thợ không có chuyên môn; `message` = `SPECIALTY_MISMATCH:<id>` | `supports.<i>.category_ids` |
| 409 | `NO_CATEGORY_TO_SUPPORT` | Không gửi `category_ids` và mọi danh mục thợ phủ đã có người | `supports.<i>.technician_id` |
| 409 | `INVALID_REQUEST_STATE` | Đơn không còn `RECEIVED` (đã có đội) | — |
| 409 | `REQUEST_NOT_AVAILABLE` | Đơn vừa có thợ nhận | — |
| 404 | `REQUEST_NOT_FOUND` | Không có đơn | — |
| 403 | | Không có `request.manage` | — |

Dùng `field` để tô đỏ đúng thợ trong danh sách.

## FE cần làm

1. **Chỉ cho tick làm thợ phụ** những ứng viên có `team_eligible = true` (từ `GET /office/requests/:id/candidates`).
   Thợ có lý do khác `SPECIALTY_MISMATCH` (vd. "Không đủ điều kiện", trùng giờ, đủ việc) không chọn được — trong ảnh lỗi, "Tân Vũ" đang bị đánh dấu không đủ điều kiện nhưng vẫn được tick.
2. Thợ chính lấy từ ô được chọn ở danh sách ứng viên; thợ phụ từ phần "Ghép đội thợ". Gửi `category_ids` nếu UI cho chọn danh mục, không thì bỏ trống.
3. Thành công: toast "Đã phân công đội cho đơn …"; nếu `missing_category_ids` khác rỗng thì cảnh báo thêm. Tải lại đơn.
4. **Đơn đã có thợ** (đổi thợ chính / thêm, gỡ thợ phụ): vẫn dùng `/assign`, `/support-technicians` như cũ — `assign-team` trả 409 `INVALID_REQUEST_STATE`.
5. Không bật "Ghép đội thợ": có thể gọi `assign-team` chỉ với `lead_technician_id` (giống `/assign`) hoặc giữ `/assign`.

## Kiểm tra

1. Đơn `RECEIVED` nhiều danh mục: chọn thợ chính + 1 thợ phụ → 200, đội đúng như đã chọn, không có thêm người.
2. Tick một thợ trùng giờ → 409 `TECHNICIAN_NOT_ELIGIBLE`, không ai được gán (đơn vẫn chờ thợ).
3. Gọi lại trên đơn vừa gán → 409 `INVALID_REQUEST_STATE`.
4. Tài khoản OFFICE_STAFF (không có `request.manage`) → 403.
