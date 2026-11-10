-- Khu vực phục vụ chỉ Hà Nội, theo đơn vị hành chính 2 cấp sau sáp nhập (hiệu lực 01/07/2025,
-- Nghị quyết 1656/NQ-UBTVQH15: 126 phường/xã, không còn quận/huyện).
-- Sổ địa chỉ lưu thêm mã phường/xã (mã của provinces.open-api.vn v2 / danh mục ĐVHC mới).
-- Danh sách hợp lệ nằm ở backend/src/modules/locations/hanoi-wards.json (backend kiểm tra khi lưu),
-- nên không thêm bảng mới: tổng số bảng giữ nguyên.
-- NULL = địa chỉ nhập tự do từ trước (vẫn dùng được). Chạy lại nhiều lần không lỗi; chỉ thêm cột.
BEGIN;

ALTER TABLE hrmss.service_address ADD COLUMN IF NOT EXISTS ward_code INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'chk_service_address_ward_code'
                   AND conrelid = 'hrmss.service_address'::regclass) THEN
    ALTER TABLE hrmss.service_address
      ADD CONSTRAINT chk_service_address_ward_code CHECK (ward_code IS NULL OR ward_code > 0);
  END IF;
END $$;

-- Thống kê / phân thợ theo phường sau này.
CREATE INDEX IF NOT EXISTS idx_service_address_ward_code ON hrmss.service_address (ward_code);

COMMENT ON COLUMN hrmss.service_address.ward_code IS
  'Mã phường/xã Hà Nội sau sáp nhập (01/07/2025). NULL = địa chỉ cũ nhập tự do.';

COMMIT;
