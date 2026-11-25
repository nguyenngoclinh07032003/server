# Sử dụng Node.js 20 Alpine siêu nhẹ (khớp engines node >= 20)
FROM node:20-alpine

# Thiết lập thư mục làm việc bên trong container
WORKDIR /app

# Copy file quản lý thư viện trước để tận dụng Docker layer cache
COPY package*.json ./

# Cài đặt dependencies cho môi trường chạy thực tế.
# argon2 (băm mật khẩu) là thư viện native: nếu bản dựng sẵn không nạp được trên Alpine thì npm tự biên dịch,
# cần python3 / make / g++. Cài tạm các công cụ này rồi gỡ ngay trong cùng bước để image chạy không nặng thêm.
# npm_config_nodedir=/usr/local: dùng header Node có sẵn trong image (node:20-alpine giải nén từ gói Node musl
# có kèm include/node) thay vì tải từ unofficial-builds.nodejs.org — VPS không kết nối được trang đó (ETIMEDOUT).
RUN apk add --no-cache --virtual .build-deps python3 make g++ \
  && npm_config_nodedir=/usr/local npm install --omit=dev && npm cache clean --force \
  && apk del .build-deps

# Copy toàn bộ mã nguồn backend vào container
COPY . .

# Thư mục ảnh dịch vụ (gắn volume "uploads"); user node phải ghi được vào đây
RUN mkdir -p /app/uploads && chown node:node /app/uploads

# Chạy bằng user không phải root để giảm rủi ro nếu ứng dụng bị khai thác
USER node

# Thread pool của libuv (băm mật khẩu Argon2id, nén ảnh, DNS...): mặc định 4; tăng lên 8 để nhiều người đăng nhập
# cùng lúc không phải xếp hàng chờ luồng.
ENV UV_THREADPOOL_SIZE=8

# Mở port 5000
EXPOSE 5000

# Chạy node trực tiếp (không qua npm) để nhận SIGTERM và tắt server êm khi docker stop
CMD ["node", "src/server.js"]
