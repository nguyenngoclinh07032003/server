#!/bin/sh
# Tạo các chỉ mục đọc (đoạn giữa 2 dấu mốc "deploy-indexes" trong database/schema.sql) trên DB đang chạy.
# Gọi từ bước deploy (.github/workflows/ci-cd.yml) sau git pull; cần container postgres của docker compose đang chạy.
# - CREATE INDEX CONCURRENTLY: không khóa ghi bảng trong lúc tạo (CREATE INDEX thường chặn INSERT / UPDATE / DELETE).
# - lock_timeout 5 giây: đang có transaction dài thì bỏ cuộc, không để các lệnh ghi xếp hàng phía sau.
# - CONCURRENTLY dừng giữa chừng để lại chỉ mục INVALID mà IF NOT EXISTS sẽ bỏ qua mãi: xóa các chỉ mục INVALID
#   có tên trong danh sách trước khi tạo lại.
# Lỗi -> thoát mã khác 0; bước deploy chỉ cảnh báo và vẫn build lại backend, lần deploy sau tự thử lại.
set -eu
cd "$(dirname "$0")/.."

section() { sed -n '/^-- deploy-indexes:start$/,/^-- deploy-indexes:end$/p' database/schema.sql; }
psql_run() { docker compose exec -T postgres sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"' psql "$@"; }

names=$(section | sed -n 's/^CREATE INDEX IF NOT EXISTS \([a-z0-9_]*\).*/\1/p')
if [ -z "$names" ]; then
  echo "apply-read-indexes: no index found between the deploy-indexes markers" >&2
  exit 1
fi
list=$(printf "'%s'," $names)
list=${list%,}

# Chỉ mục INVALID còn sót từ lần trước -> mỗi dòng một lệnh DROP INDEX CONCURRENTLY.
drops=$(psql_run -At -c "SELECT format('DROP INDEX CONCURRENTLY IF EXISTS %I.%I;', n.nspname, c.relname)
  FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'hrmss' AND NOT i.indisvalid AND c.relname IN ($list)")

{
  echo "SET lock_timeout = '5s';"
  if [ -n "$drops" ]; then printf '%s\n' "$drops"; fi
  section | grep -vE '^[[:space:]]*(--|BEGIN;|COMMIT;)' \
    | sed 's/^CREATE INDEX IF NOT EXISTS /CREATE INDEX CONCURRENTLY IF NOT EXISTS /'
} | psql_run

echo "apply-read-indexes: done ($(echo "$names" | wc -l | tr -d ' ') indexes checked)"
