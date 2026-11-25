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
3. **Màn quy trình dạng thu gọn theo dịch vụ** (xem mục dưới).

## Màn quy trình: mỗi dịch vụ là một khối thu gọn (dropdown)

Đơn nhiều dịch vụ (vd. 3 dịch vụ × 3–4 bước) hiện hết các bước một lúc thì dài và rối.
Hiện tại `ProcedureCard` (`src/screens/tech/TechScreens.js`) gộp mọi bước thành **một danh sách** (`proc.services.flatMap(...)`).
Đổi thành: **mỗi phần tử `procedure.services[]` là một dòng tiêu đề**, bấm vào thì mở xuống mới thấy các bước của dịch vụ đó.

```
┌──────────────────────────────────────────────┐
│ ▸ Vệ sinh máy lạnh            2/4 bước  ⚠   │  ← đang thu gọn
├──────────────────────────────────────────────┤
│ ▾ Sửa máy giặt                1/3 bước       │  ← đang mở
│    ✓ 1. Kiểm tra, xác định lỗi               │
│    ○ 2. Thay linh kiện (cần ảnh)             │
│    ○ 3. Chạy thử, bàn giao                   │
├──────────────────────────────────────────────┤
│ ▸ Sửa điện                    3/3 bước  ✓    │
└──────────────────────────────────────────────┘
```

**Dòng tiêu đề của mỗi dịch vụ** (dữ liệu sẵn có, không cần API mới):
- Tên: `service.service_name`.
- Tiến độ: `X/Y bước` — X = số bước có `status` khác `PENDING`, Y = `service.steps.length`.
- Dấu: ✓ khi mọi bước đã xong (`DONE` / `SKIPPED`); ⚠ khi còn bước **bắt buộc** (`is_required`) đang `PENDING`.
- Mũi tên ▸ / ▾ cho biết đang đóng / mở.

**Hành vi:**
- Bấm tiêu đề → mở / đóng khối đó. Cho phép mở nhiều khối cùng lúc (hoặc chỉ một — tùy team, nên chọn một kiểu và giữ nhất quán).
- **Mặc định khi vào màn:** chỉ mở khối chứa `procedure.current_step` (bước đang chờ đầu tiên), các khối khác đóng.
  Đơn chỉ có **1 dịch vụ** → mở sẵn, không cần bấm.
- Tick xong bước cuối của một khối → tự đóng khối đó và mở khối có bước đang chờ tiếp theo (theo `current_step` trong response mới).
- Giữ trạng thái đóng / mở khi `job` được tải lại (sau mỗi lần tick, socket `request:updated`) — lưu theo `request_service_id`, đừng reset về mặc định mỗi lần render.
- Tiến độ chung (`procedure.progress_percent`, `done_steps / total_steps`) vẫn hiện ở đầu thẻ, trên các khối.
- Bị chặn nộp biên bản (`PROCEDURE_INCOMPLETE`): mở sẵn các khối có bước bắt buộc còn thiếu để thợ thấy ngay.

**Gợi ý code:** state `const [openIds, setOpenIds] = useState(() => new Set([serviceOfCurrentStep]))`, render
`proc.services.map((sv) => <ServiceSection key={sv.request_service_id} ... />)` thay cho `flatMap`; phần tick bước
(form `checked_items`, ảnh, ghi chú) giữ nguyên, chỉ chuyển vào trong khối đang mở.

## Kiểm tra

1. Đơn 2 danh mục, giao thợ chính A (danh mục 1) + thợ phụ B (danh mục 2).
2. App thợ A: chỉ thấy quy trình dịch vụ danh mục 1. App thợ B: chỉ thấy quy trình dịch vụ danh mục 2.
3. App khách / web văn phòng: thấy đủ quy trình 2 dịch vụ.
4. Thợ A làm xong phần mình, B chưa xong → A nộp biên bản bị 409 `PROCEDURE_INCOMPLETE` liệt kê bước của B.
5. Văn phòng gỡ thợ B (không có ai thay) → thợ A thấy thêm quy trình dịch vụ danh mục 2.
