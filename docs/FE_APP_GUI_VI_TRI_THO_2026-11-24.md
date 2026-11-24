# App thợ: gửi vị trí định kỳ khi mở app (24/11/2026)

## Vì sao cần

Tự gán thợ chấm **35% điểm theo khoảng cách** từ thợ tới nhà khách, lấy từ vị trí thợ gửi gần nhất.
Hiện app chỉ gửi vị trí khi: bấm "Đang đến", mỗi 15 giây lúc đang ở màn việc có trạng thái `onway`, và lúc check-in.
Thợ đang rảnh (đúng lúc cần bắn đơn) **không gửi gì**, nên điều phối thường dùng vị trí check-in của đơn trước.

## BE đã đổi (không đổi API, không đổi payload)

- Vị trí **càng cũ càng ít được tin**: vừa gửi dùng nguyên điểm khoảng cách, 15 phút còn một nửa,
  **từ 30 phút trở lên bị bỏ** (thợ nhận điểm trung bình, văn phòng thấy `distance_m = null`).
- Thợ chính **nộp biên bản** (`PATCH /technician/jobs/:id/complete`) hoặc thợ phụ **báo xong phần việc**
  (`POST /technician/jobs/:id/finish-part`) thì BE tự ghi lại vị trí tại nhà khách với thời điểm hiện tại. App không cần gửi thêm.
- Thời hạn 12 giờ cho khách theo dõi thợ đang đến giữ nguyên.

=> Thợ không mở app quá 30 phút sẽ không được cộng hay trừ điểm theo khoảng cách. Muốn điểm này đúng, app cần gửi vị trí khi thợ đang mở app.

## App cần làm

Trong vòng đồng bộ 60 giây sẵn có (`src/context/AppContext.js`, `useEffect` "Tự động đồng bộ khi app quay lại foreground…"):
nếu tài khoản là **thợ**, gửi vị trí **mỗi 3 phút** và **ngay khi app quay lại foreground**.

- Endpoint: `PUT /api/v1/technician/jobs/location` (đã có, `hrmssApi.updateTechnicianLocation`).
- Body: `{ latitude, longitude, location_accuracy, location_sharing_enabled: true }`.
- Chỉ gửi khi app đang mở (foreground). **Không** xin quyền vị trí nền, không dùng `startLocationUpdatesAsync`.
- Lỗi GPS / mạng: bỏ qua, lần sau thử lại. Không hiện thông báo cho thợ.
- Giữ nguyên chu kỳ 15 giây của `TrackingCard` khi đơn đang `onway`.

Gợi ý code (trong `useEffect` của vòng đồng bộ):

```js
const LOCATION_PING_MS = 3 * 60 * 1000; // để ở đầu file
```

```js
useEffect(() => {
  // Thợ: gửi vị trí mỗi 3 phút khi app đang mở, để điều phối biết thợ đang ở đâu khi bắn đơn.
  let lastPing = 0;
  const pingLocation = async (force = false) => {
    if (s.auth?.role !== 'tech' || !authTokens.get()) return;
    if (!force && Date.now() - lastPing < LOCATION_PING_MS) return;
    lastPing = Date.now();
    const loc = await getCheckInLocation();
    if (loc) hrmssApi.updateTechnicianLocation({
      latitude: loc.lat, longitude: loc.lng, location_accuracy: loc.accuracy, location_sharing_enabled: true,
    }).catch(() => {});
  };

  const onAppStateChange = (nextState) => {
    if (nextState === 'active') {
      syncFromBackend();
      reconnectSocket();
      pingLocation(true);
    }
  };
  const sub = AppState.addEventListener('change', onAppStateChange);
  let timer = null;
  if (s.auth) {
    pingLocation(true);
    timer = setInterval(() => {
      syncFromBackend();
      reconnectSocket();
      pingLocation();
    }, 60000);
  }
  return () => {
    sub.remove();
    if (timer) clearInterval(timer);
  };
}, [s.auth?.id]);
```

`getCheckInLocation` (`src/utils/geo.js`) đã xin quyền "khi dùng app", có timeout 10 giây và dùng vị trí gần nhất (≤ 2 phút) khi GPS yếu,
nên gọi 3 phút một lần không tốn thêm pin đáng kể. Lưu ý: thợ đã từ chối quyền nhưng hệ điều hành còn cho hỏi lại thì
`requestForegroundPermissionsAsync` có thể hiện hộp thoại mỗi lần gọi; nếu thấy phiền, kiểm tra `getForegroundPermissionsAsync()`
trước và chỉ xin quyền ở lần mở app đầu tiên.

## Kiểm tra

1. Đăng nhập tài khoản thợ, mở app, để yên ở màn chính khoảng 3 phút: BE nhận `PUT /technician/jobs/location` (log access `PUT /api/v1/technician/jobs/location 200`).
2. Đưa app xuống nền rồi mở lại: gửi ngay 1 lần.
3. Web văn phòng, màn chọn thợ cho đơn: thợ vừa mở app có `distance_m`; thợ không mở app quá 30 phút có `distance_m = null`.
4. Tài khoản khách: không gửi vị trí.
