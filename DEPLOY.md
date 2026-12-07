# Triển khai HRMSS lên VPS trắng (Ubuntu 24.04, truy cập qua IP)

Cấu trúc trên VPS:

```
/opt/hrmss/
├── infra/      Caddy (cổng 80/443) + mạng Docker dùng chung "web"
├── server/     repo này: backend + PostgreSQL + Redis
└── frontend/   repo FE (sau này)
```

Caddy là cửa vào duy nhất từ Internet: `/api/*` → `hrmss-backend:5000`, còn lại → FE. Postgres/Redis/backend không mở cổng ra Internet.

Làm lần lượt từng bước, bước trước chạy xong không lỗi mới sang bước sau.

---

## Bước 1. SSH vào VPS

SSH của VPS chạy ở cổng 26266:

```bash
ssh -p 26266 root@<VPS_IP>
```

## Bước 2. Cập nhật hệ thống

```bash
apt-get update
apt-get upgrade -y
apt-get install -y ca-certificates curl git
```

## Bước 3. Thêm kho cài đặt chính thức của Docker

```bash
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" > /etc/apt/sources.list.d/docker.list
apt-get update
```

## Bước 4. Cài Docker + Docker Compose

```bash
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker
docker --version
docker compose version
docker run --rm hello-world     # in ra "Hello from Docker!" là được
```

## Bước 5. Tạo thư mục project và mạng Docker dùng chung

```bash
mkdir -p /opt/hrmss/infra
docker network create web
```

## Bước 6. Clone repo bằng Deploy Key

Tạo khóa SSH trên VPS:

```bash
ssh-keygen -t ed25519 -C "hrmss-vps" -f ~/.ssh/id_ed25519 -N ""
cat ~/.ssh/id_ed25519.pub
```

Copy dòng `ssh-ed25519 ...`, vào GitHub repo → **Settings → Deploy keys → Add deploy key**, dán vào, **không** tick "Allow write access".

```bash
ssh -T git@github.com          # gõ yes; thấy "successfully authenticated" là được
cd /opt/hrmss
git clone git@github.com:nguyenngoclinh07032003/server.git server
ls -a server                   # phải có .env.example, DEPLOY.md, docker-compose.yml, backend, database
```

> Repo FE sau này: GitHub chỉ cho một Deploy Key dùng cho một repo, nên tạo thêm khóa riêng cho FE.

## Bước 7. Cấu hình Caddy (infra)

```bash
cd /opt/hrmss/infra

cat > Caddyfile <<'EOF'
# Chưa có domain: phục vụ HTTP qua IP ở cổng 80.
# Có domain: thay ":80" bằng "ten-mien.com" để Caddy tự lấy chứng chỉ HTTPS.
:80 {
	encode gzip

	handle /api/* {
		reverse_proxy hrmss-backend:5000
	}

	# Khi có FE: xóa dòng respond, bỏ comment dòng reverse_proxy (đổi tên container cho đúng).
	handle {
		respond "HRMSS - frontend chua trien khai" 200
		# reverse_proxy hrmss-frontend:80
	}
}
EOF

cat > docker-compose.yml <<'EOF'
services:
  caddy:
    image: caddy:2-alpine
    container_name: caddy
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
      - "443:443/udp"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config
    networks:
      - web

volumes:
  caddy_data:
  caddy_config:

networks:
  web:
    external: true
EOF

docker compose up -d
curl http://localhost/          # in ra "HRMSS - frontend chua trien khai"
```

Sửa Caddyfile sau này thì chạy: `docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile`

## Bước 8. Tạo file .env cho server

```bash
cd /opt/hrmss/server
cp .env.example .env
openssl rand -hex 24      # copy chuỗi in ra để làm mật khẩu DB
nano .env
```

Sửa:

- `DB_PASSWORD=` → dán chuỗi vừa tạo
- `CORS_ORIGIN=` → `http://<VPS_IP>` (địa chỉ trình duyệt mở FE, không có cổng)
- `JWT_SECRET=` → chuỗi ngẫu nhiên ≥ 32 ký tự (`openssl rand -base64 48`). **Bắt buộc**: thiếu thì `docker compose` dừng với lỗi `JWT_SECRET is required`; backend production cũng từ chối khởi động nếu thiếu hoặc ngắn hơn 32 ký tự.
- `docker-compose.yml` mặc định `NODE_ENV=production` và `REFRESH_COOKIE_SECURE=true` (cookie refresh chỉ gửi qua HTTPS). Nếu tạm chạy qua HTTP thường bằng IP (chưa có domain/HTTPS), đặt rõ `NODE_ENV=development` và `REFRESH_COOKIE_SECURE=false` trong `.env`; có HTTPS thì xóa hai dòng này.
- `REFRESH_REUSE_GRACE_SECONDS` (tùy chọn, mặc định 30): ân hạn khi refresh token vừa xoay bị gửi lại (2 tab / app mất response) trước khi coi là bị đánh cắp.
- Chỉ chạy **một** container `backend` (không `--scale backend=N`): Socket.IO chưa dùng Redis adapter. Tác vụ định kỳ (scheduler) đã có khóa phân tán trên Redis nên nếu lỡ chạy nhiều bản thì mỗi lượt chỉ một bản chạy; muốn tắt hẳn ở một bản thì đặt `SCHEDULER_ENABLED=false`.

Lưu: `Ctrl+O`, `Enter`, thoát: `Ctrl+X`. Rồi: `chmod 600 .env`

## Bước 9. Khởi động PostgreSQL và kiểm tra

```bash
docker compose up -d postgres
docker compose logs -f postgres     # chờ "database system is ready to accept connections", Ctrl+C
docker compose ps postgres          # STATUS "healthy"
docker compose exec postgres psql -U postgres -d hrmss -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='hrmss';"
```

Kết quả `32` là đúng. File SQL **chỉ chạy khi volume còn trống**; muốn tạo lại từ đầu (MẤT HẾT DỮ LIỆU): `docker compose down -v` rồi chạy lại.

## Bước 10. Chạy Redis + Backend

```bash
docker compose up -d --build
docker compose ps                   # cả 3 container "healthy"
curl http://localhost/api/v1/       # đi qua Caddy tới backend (trả JSON)
```

Tạo tài khoản ADMIN đầu tiên:

```bash
docker compose run --rm \
  -e BOOTSTRAP_USERNAME=admin \
  -e BOOTSTRAP_EMAIL=admin@example.com \
  -e BOOTSTRAP_FULL_NAME="Quản trị viên" \
  -e BOOTSTRAP_PASSWORD='MatKhauManh@123' \
  backend node scripts/bootstrap-admin.js
```

## Bước 11. Tường lửa

**Mở cổng SSH 26266 trước khi bật**, nếu không sẽ tự khóa mình ngoài VPS:

```bash
ufw allow 26266/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw enable
ufw status
```

## Bước 12. Kết nối database từ máy bạn

Postgres chỉ mở trên `127.0.0.1` của VPS. Trên **máy bạn** mở SSH tunnel và để nguyên cửa sổ:

```bash
ssh -p 26266 -L 15432:127.0.0.1:5432 root@<VPS_IP>
```

DBeaver / pgAdmin: Host `localhost`, Port `15432`, Database `hrmss`, User `postgres`, Password = `DB_PASSWORD` trong `.env`.

---

## Vận hành

```bash
cd /opt/hrmss/server
git pull && docker compose up -d --build backend        # cập nhật code
docker compose logs -f backend                          # xem log
docker compose exec postgres pg_dump -U postgres hrmss > backup_$(date +%F).sql   # sao lưu DB
```

## Chuyển ảnh đính kèm cũ sang VPS

Trong lần triển khai bỏ Cloudinary khỏi API, sao lưu PostgreSQL và volume `uploads` trước khi chuyển dữ liệu. Từ thư mục dự án trên VPS, build image mới và đếm số bản ghi cần chuyển:

```bash
docker compose build backend
docker compose run --rm --no-deps backend node scripts/migrate-attachment-media.js --check
```

`--check` chỉ đọc số bản ghi còn lại và trả mã thoát 1 khi còn ảnh cần chuyển. Nếu `remaining` lớn hơn 0, nạp `CLOUDINARY_CLOUD_NAME` và `CLOUDINARY_API_SECRET` vào môi trường shell trên VPS để cấp riêng cho container chuyển dữ liệu.

GitHub Actions cũng chạy `--check` sau khi build image. Khi còn ảnh cần chuyển, bước deploy dừng trước khi thay container backend đang chạy.

Trong thời gian bảo trì, dừng backend cũ để chặn upload đồng thời. Container chuyển dữ liệu dùng chung PostgreSQL và volume `uploads` với backend:

```bash
docker compose stop backend &&
docker compose run --rm --no-deps -e CLOUDINARY_CLOUD_NAME -e CLOUDINARY_API_SECRET backend \
  node scripts/migrate-attachment-media.js &&
docker compose up -d --no-deps backend
```

Script đọc ảnh gốc, lưu WebP trên VPS, rồi cập nhật tham chiếu và kích thước theo bản ghi đính kèm hiện có. Khi gặp lỗi, sửa nguyên nhân và chạy lại. Script tiếp tục từ các bản ghi còn tham chiếu Cloudinary. Chỉ khởi động bản backend mới khi `remaining` bằng 0. Các file nguồn trên Cloudinary được giữ để đối chiếu sau khi chuyển.

## Email gửi OTP (SMTP)

Mã OTP xác thực email (bắt buộc trước khi khách đặt đơn) được gửi tới **đúng email khách nhập** trong tài khoản, của bất kỳ nhà cung cấp nào (Gmail, Outlook, tên miền riêng...). Backend gửi qua SMTP của **một** nhà cung cấp email do bạn cấu hình; muốn gửi thật thì phải có tài khoản SMTP hợp lệ của nhà cung cấp đó. Code không vượt qua được lỗi sai tài khoản/mật khẩu, và không bảo đảm mọi hộp thư đều nhận (thư có thể vào spam, bị lọc, hoặc địa chỉ không tồn tại).

Các biến trong `/opt/hrmss/server/.env` (Docker Compose truyền cả 6 biến vào container `backend`):

| Biến | Ý nghĩa |
|---|---|
| `SMTP_HOST`, `SMTP_PORT` | Máy chủ SMTP của nhà cung cấp (mặc định `smtp.gmail.com`, `465`) |
| `SMTP_SECURE` | `true` với cổng 465 (TLS ngay khi kết nối), `false` với cổng 587 (STARTTLS) |
| `SMTP_USER`, `SMTP_PASS` | Tài khoản đăng nhập SMTP. Gmail: bật xác minh 2 bước rồi tạo **Mật khẩu ứng dụng** 16 ký tự (mật khẩu Gmail thường bị từ chối với lỗi `535-5.7.8 BadCredentials`). Nhà cung cấp khác: dùng thông tin SMTP họ cấp |
| `SMTP_FROM` | Địa chỉ người gửi, phải được nhà cung cấp cho phép: Gmail để trống (dùng `SMTP_USER`) hoặc alias đã xác minh trong "Gửi thư bằng địa chỉ"; dùng tên miền riêng (vd. `no-reply@hrmss.cyou`) thì phải hoàn tất xác thực tên miền theo hướng dẫn của nhà cung cấp (thường là bản ghi DNS SPF/DKIM) trước |

Không commit `.env`, không dán mật khẩu SMTP vào chat/issue/log.

**Nạp cấu hình mới** (sửa `.env` xong):

```bash
cd /opt/hrmss/server
docker compose up -d --force-recreate backend    # "docker compose restart" KHÔNG nạp lại .env
# Kiểm tra biến đã vào container (không in user/mật khẩu):
docker compose exec backend node -e "const e=process.env; console.log({host:e.SMTP_HOST, port:e.SMTP_PORT, secure:e.SMTP_SECURE, user:e.SMTP_USER?'đã đặt':'TRỐNG', pass:e.SMTP_PASS?'đã đặt':'TRỐNG', from:e.SMTP_FROM||'(dùng SMTP_USER)'})"
```

**Kiểm tra:** đăng nhập app bằng một tài khoản khách chưa xác thực email → bấm gửi mã → xem log:

```bash
docker compose logs --since 10m backend | grep -E "OTP email|EMAIL_VERIFICATION|SMTP"
```

| Log | Nghĩa |
|---|---|
| `OTP email sent` + `EMAIL_VERIFICATION_SENT` | Máy chủ SMTP đã nhận thư; API trả 200 |
| `Failed to send OTP email` `code: EAUTH`, `responseCode: 535` | Sai tài khoản/mật khẩu SMTP → sửa `SMTP_USER`/`SMTP_PASS` |
| `Failed to send OTP email` `code: ECONNECTION` / `ETIMEDOUT` / `ESOCKET` | Không kết nối được `SMTP_HOST:SMTP_PORT` (sai cổng, `SMTP_SECURE` không khớp cổng, VPS chặn cổng ra) |
| `SMTP not configured` | Thiếu `SMTP_USER` hoặc `SMTP_PASS` |

Mọi trường hợp lỗi: API trả **503 `EMAIL_DELIVERY_FAILED`**, log `EMAIL_VERIFICATION_SEND_FAILED`, mã vừa sinh bị xóa (khách bấm gửi lại sau khi sửa cấu hình). Log chỉ ghi mã lỗi, không ghi email người nhận, mã OTP hay thông tin đăng nhập SMTP.

## Thêm FE sau này

Trong `docker-compose.yml` của repo FE, cho container FE (ví dụ `hrmss-frontend`, Nginx cổng 80) vào mạng `web` (`networks: [web]` + khai báo `web: external: true`), không cần mở cổng. Rồi sửa Caddyfile như ghi chú ở bước 7 và reload Caddy. FE gọi API bằng đường dẫn tương đối `/api/v1/...`.

## Khi có domain + HTTPS

1. Trỏ bản ghi A của domain về IP VPS.
2. Caddyfile: thay `:80` bằng `ten-mien.com`, reload Caddy (tự lấy chứng chỉ Let's Encrypt).
3. `server/.env`: `CORS_ORIGIN=https://ten-mien.com`, xóa các dòng `NODE_ENV=development` / `REFRESH_COOKIE_SECURE=false` nếu đã đặt lúc chạy HTTP (mặc định compose là `production` + Secure), có `JWT_SECRET`, rồi `docker compose up -d backend`.
