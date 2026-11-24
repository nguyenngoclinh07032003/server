# Thợ phải có ca mới được bắn / nhận đơn (25/11/2026)

## Luật mới (BE)

Thợ chỉ được gán hoặc nhận một đơn khi có **ca `AVAILABLE`** (`/office/shifts`) **chứa giờ bắt đầu hẹn** của đơn
(`ca.starts_at ≤ giờ hẹn < ca.ends_at`). Ca `UNAVAILABLE` / `CANCELLED` không tính. Đơn chưa có giờ hẹn thì không xét ca.

| Nơi | Thay đổi |
|---|---|
| Tự gán (hệ thống) | Bỏ qua thợ không có ca. Không ai có ca → mở cho thợ tự nhận, chỉ báo thợ có ca. |
| Văn phòng gán tay (`/assign`, `/assign-team`, `/support-technicians`) | 409 `TECHNICIAN_NOT_ELIGIBLE`, `errors[].message = "NO_SHIFT"`. **Không bỏ qua được.** |
| `GET /office/requests/:id/candidates` | `reasons` có thể có `NO_SHIFT`; thợ đó `eligible = false`, `team_eligible = false`. |
| Thợ tự nhận (`POST /technician/jobs/open-requests/:id/accept`) | 409 `NO_SHIFT` |
| Lượt tái khám (`POST` / `PATCH /office/requests/:id/follow-up-visit`) | Thợ mới hoặc **giữ thợ cũ nhưng đổi giờ**: 409 `TECHNICIAN_NOT_ELIGIBLE`, `message = "NO_SHIFT"` nếu không có ca chứa giờ bắt đầu mới. |
| Danh sách đơn mở của thợ (`GET /technician/jobs/open-requests`) | Ẩn đơn có giờ hẹn ngoài ca của thợ. |

Không đổi API hay payload, chỉ thêm mã lý do / mã lỗi `NO_SHIFT`.

## FE web (văn phòng)

- Thêm nhãn cho lý do `NO_SHIFT` (vd. trong `formatDispatchReason` / `labels.ts`): **"Không có ca làm vào giờ hẹn"**.
- Gợi ý: cạnh nhãn, thêm link sang màn xếp ca (`/office/shifts`) để điều phối xếp ca rồi gán lại.
- Thợ có `NO_SHIFT` không cho chọn làm thợ chính hay thợ phụ (đã có sẵn nếu FE dựa vào `eligible` / `team_eligible`).

## App thợ

- Bắt lỗi 409 `NO_SHIFT` khi nhận đơn: **"Bạn không có ca làm vào giờ hẹn của đơn này."**
- Danh sách đơn mở có thể ít đơn hơn trước (đơn ngoài ca bị ẩn) — không cần sửa gì.

## Lưu ý vận hành

Điều phối cần **xếp ca cho thợ trước** (`/office/shifts`). Thợ chưa có ca nào sẽ không nhận được đơn nào,
và đơn có giờ hẹn ngoài mọi ca sẽ nằm chờ ở danh sách đơn mở.
