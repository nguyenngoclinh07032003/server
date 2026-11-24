# App thợ: mỗi thợ chỉ thấy quy trình phần việc của mình (25/11/2026)

## Thay đổi từ BE

Đơn được giao cho **đội thợ** (1 thợ chính + thợ phụ theo danh mục): trước đây mọi thợ thấy quy trình của **tất cả** dịch vụ trong đơn.
Giờ `job.procedure` của mỗi thợ **chỉ chứa các dịch vụ thuộc phần việc của thợ đó**:

| Thợ | `job.procedure.services` gồm |
|---|---|
| Thợ phụ (`assignment_role = "SUPPORT"`) | Dịch vụ có danh mục nằm trong `support_category_ids` |
| Thợ chính (`assignment_role = "LEAD"`) | Mọi dịch vụ, **trừ** phần đang giao cho thợ phụ (thợ phụ bị gỡ mà chưa có người thay thì phần đó quay về thợ chính) |
| Thợ làm một mình | Tất cả dịch vụ của đơn (như cũ) |

Áp dụng cho mọi response có `job` (`GET /technician/jobs`, `/technician/jobs/:id`, `/technician/jobs/:id/procedure`, `PATCH /technician/jobs/:id/procedure/:stepId`…).
**Không đổi** tên trường hay cấu trúc JSON.

Trong `job.procedure`:
- `progress_percent`, `done_steps`, `total_steps`, `current_step` tính trên **phần của thợ này**.
- Thợ không có bước nào thuộc phần mình → `procedure: null`.

Không đổi:
- `job.services` (danh sách dịch vụ + giá) vẫn đủ mọi dịch vụ của đơn.
- Màn theo dõi của khách và web văn phòng vẫn xem **đủ** quy trình; % tiến độ khách thấy vẫn tính trên toàn bộ đơn.
- Thợ chính nộp biên bản (`PATCH /technician/jobs/:id/complete`) vẫn bị chặn 409 `PROCEDURE_INCOMPLETE` nếu **còn bước bắt buộc chưa xong ở bất kỳ phần nào** (kể cả phần thợ phụ). `errors[].message` ghi tên dịch vụ + bước còn thiếu.
- Thợ phụ tick bước ngoài phần mình vẫn 403 `OUTSIDE_SUPPORT_SCOPE` (giờ app không còn hiện các bước đó nữa).

## App cần làm

Không bắt buộc sửa gì: app đang đọc `job.procedure` sẽ tự hiện đúng phần việc.

Nên làm thêm:
1. **Thợ chính bị chặn nộp biên bản vì phần thợ phụ chưa xong**: hiện `errors[].message` của `PROCEDURE_INCOMPLETE`
   kèm gợi ý "Phần việc của thợ phụ chưa hoàn thành, liên hệ thợ phụ".
2. **`procedure: null` với thợ phụ**: ẩn thẻ quy trình (không hiện "Đơn không có quy trình").
3. Nếu màn quy trình đang gộp mọi bước thành 1 danh sách: nên tách theo `procedure.services[]` (mỗi dịch vụ một khối có tiêu đề `service_name`, có thể thu gọn).

## Kiểm tra

1. Đơn 2 danh mục, giao thợ chính A (danh mục 1) + thợ phụ B (danh mục 2).
2. App thợ A: chỉ thấy quy trình dịch vụ danh mục 1. App thợ B: chỉ thấy quy trình dịch vụ danh mục 2.
3. App khách / web văn phòng: thấy đủ quy trình 2 dịch vụ.
4. Thợ A làm xong phần mình, B chưa xong → A nộp biên bản bị 409 `PROCEDURE_INCOMPLETE` liệt kê bước của B.
5. Văn phòng gỡ thợ B (không có ai thay) → thợ A thấy thêm quy trình dịch vụ danh mục 2.
