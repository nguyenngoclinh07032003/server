# Triển khai HRMSS lên VPS trắng (Ubuntu, truy cập qua IP)

Gồm 3 container: PostgreSQL, Redis, Backend API. Trên VPS chỉ cần cài Docker; Postgres/Redis/Node đều chạy trong container.

Làm lần lượt từng bước, bước trước chạy xong không lỗi mới sang bước sau.

---

## Bước 1. SSH vào VPS

Trên máy bạn:

```bash
ssh root@<VPS_IP>
```

## Bước 2. Cập nhật hệ thống

```bash
sudo apt-get update
sudo apt-get upgrade -y
sudo apt-get install -y ca-certificates curl git
```

## Bước 3. Thêm kho cài đặt chính thức của Docker

```bash
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
```

> VPS chạy Debian thì thay cả hai chỗ `ubuntu` trong URL bằng `debian`.

## Bước 4. Cài Docker + Docker Compose

```bash
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
```

Kiểm tra:

```bash
docker --version
docker compose version
sudo docker run --rm hello-world     # in ra "Hello from Docker!" là được
```

## Bước 5. (Nếu không dùng root) Cho user dùng docker không cần sudo

```bash
sudo usermod -aG docker $USER
exit
```

Rồi SSH vào lại, chạy `docker ps` không báo lỗi permission là được.

## Bước 6. Lấy code về VPS

```bash
cd ~
git clone <repo-url> hrmss
cd hrmss
ls        # phải thấy docker-compose.yml, .env.example, backend/, database/
```

## Bước 7. Tạo file cấu hình .env

```bash
cp .env.example .env
openssl rand -hex 24      # copy chuỗi in ra để làm mật khẩu DB
nano .env
```

Trong `nano`, sửa:

- `DB_PASSWORD=` → dán chuỗi vừa tạo
- `CORS_ORIGIN=` → địa chỉ frontend sẽ gọi API, ví dụ `http://<VPS_IP>:5173` (chưa có frontend thì cứ để vậy, sửa sau)

Lưu: `Ctrl+O`, `Enter`, thoát: `Ctrl+X`. Sau đó khóa quyền đọc file:

```bash
chmod 600 .env
```

> Nếu VPS đã có sẵn PostgreSQL cài ngoài Docker và đang chiếm cổng 5432 (`sudo ss -ltnp | grep 5432` có kết quả), đổi `DB_PUBLISH_PORT=5433` trong `.env`.

## Bước 8. Khởi động PostgreSQL

```bash
docker compose up -d postgres
docker compose logs -f postgres
```

Chờ thấy dòng `database system is ready to accept connections`, bấm `Ctrl+C` để thoát xem log (container vẫn chạy).

Lần chạy đầu Postgres tự chạy `database/hrmss_full.sql`, tạo schema `hrmss` với 32 bảng.

## Bước 9. Kiểm tra database

```bash
docker compose ps postgres          # STATUS phải là "healthy"
docker compose exec postgres psql -U postgres -d hrmss -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='hrmss';"
```

Kết quả `32` là đúng.

> File SQL **chỉ chạy khi volume còn trống**. Nếu đổi user/mật khẩu/tên DB trong `.env` sau bước 8 và muốn tạo lại từ đầu (MẤT HẾT DỮ LIỆU): `docker compose down -v` rồi làm lại bước 8.

## Bước 10. Bật tường lửa

```bash
sudo ufw allow OpenSSH
sudo ufw allow 5000/tcp       # cổng API, bỏ qua nếu chưa chạy backend
sudo ufw enable
sudo ufw status
```

Postgres chỉ mở trên `127.0.0.1` của VPS, Redis không mở cổng nào, nên không lộ ra Internet.

## Bước 11. Kết nối database từ máy bạn

Trên **máy bạn** (không phải VPS), mở SSH tunnel và để nguyên cửa sổ này:

```bash
ssh -L 5432:127.0.0.1:5432 root@<VPS_IP>
```

Trong DBeaver / pgAdmin tạo kết nối:

| Mục      | Giá trị                          |
| -------- | -------------------------------- |
| Host     | `localhost`                      |
| Port     | `5432`                           |
| Database | `hrmss`                          |
| User     | `postgres`                       |
| Password | giá trị `DB_PASSWORD` trong `.env` |

> Máy bạn đang chạy Postgres ở 5432 thì đổi tunnel thành `-L 15432:127.0.0.1:5432` và kết nối port `15432`.

---

## Chạy backend (khi cần)

```bash
docker compose up -d --build
docker compose ps                    # cả 3 container "healthy"
curl http://localhost:5000/          # {"message":"Đã kết nối đến server"}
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

## Vận hành

```bash
git pull && docker compose up -d --build backend        # cập nhật code
docker compose logs -f backend                          # xem log
docker compose exec postgres pg_dump -U postgres hrmss > backup_$(date +%F).sql   # sao lưu DB
```

## Khi có domain + HTTPS

Đặt reverse proxy (Nginx/Caddy) có chứng chỉ trước cổng 5000, rồi trong `.env`: `NODE_ENV=production`, `REFRESH_COOKIE_SECURE=true`, `CORS_ORIGIN=https://<domain-frontend>`. Backend từ chối chạy production mà không có cookie Secure.
