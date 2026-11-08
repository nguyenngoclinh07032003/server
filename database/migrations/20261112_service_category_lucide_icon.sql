-- Danh mục dịch vụ có 3 cột icon:
--   icon       = TÊN icon trong thư viện Lucide dạng kebab-case (vd "snowflake", "house-plug").
--   type_icon  = mã icon riêng của app mobile (vd "may-lanh"), có thể NULL.
--   color_icon = màu icon dạng hex "#rrggbb", có thể NULL (FE dùng màu mặc định).
-- Giống thao tác đã làm trên DB VPS: cột type_icon cũ (đang chứa tên icon Lucide) đổi tên thành icon,
-- giữ nguyên giá trị; sau đó thêm cột type_icon mới, các dòng hiện có để NULL.
-- DB đã có cột icon (đã đổi tay hoặc tạo từ hrmss.sql mới) thì bỏ qua bước đổi tên.
-- Tên icon và định dạng màu được kiểm tra ở tầng API. Chạy lại nhiều lần không lỗi.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'hrmss' AND table_name = 'service_category' AND column_name = 'icon') THEN
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'hrmss' AND table_name = 'service_category' AND column_name = 'type_icon') THEN
      ALTER TABLE hrmss.service_category RENAME COLUMN type_icon TO icon;
    ELSE
      ALTER TABLE hrmss.service_category ADD COLUMN icon character varying(50);
    END IF;
  END IF;
END $$;

ALTER TABLE hrmss.service_category ADD COLUMN IF NOT EXISTS type_icon character varying(50);
ALTER TABLE hrmss.service_category ADD COLUMN IF NOT EXISTS color_icon character varying(20);

COMMIT;
