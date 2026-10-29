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

## Thêm FE sau này

Trong `docker-compose.yml` của repo FE, cho container FE (ví dụ `hrmss-frontend`, Nginx cổng 80) vào mạng `web` (`networks: [web]` + khai báo `web: external: true`), không cần mở cổng. Rồi sửa Caddyfile như ghi chú ở bước 7 và reload Caddy. FE gọi API bằng đường dẫn tương đối `/api/v1/...`.

## Khi có domain + HTTPS

1. Trỏ bản ghi A của domain về IP VPS.
2. Caddyfile: thay `:80` bằng `ten-mien.com`, reload Caddy (tự lấy chứng chỉ Let's Encrypt).
3. `server/.env`: `NODE_ENV=production`, `REFRESH_COOKIE_SECURE=true`, `CORS_ORIGIN=https://ten-mien.com`, rồi `docker compose up -d backend`.
