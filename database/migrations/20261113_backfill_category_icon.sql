-- Sau 20261112 (đổi type_icon cũ thành icon): DB nào có type_icon cũ là MÃ ICON CỦA APP (may-lanh, may-giat...)
-- thì icon đang chứa mã app, không phải tên Lucide. Đổi icon sang tên Lucide tương ứng và trả mã app về
-- type_icon (chỉ khi type_icon còn NULL).
-- DB có icon đã là tên Lucide (vd VPS: snowflake, house-plug, droplets, zap, tv) không bị đổi gì.
-- Không dùng ID; chạy lại nhiều lần không đổi kết quả (lần sau icon không còn là mã app).
BEGIN;

UPDATE hrmss.service_category
SET type_icon = COALESCE(type_icon, icon),
  icon = CASE icon
    WHEN 'may-lanh' THEN 'air-vent'
    WHEN 'may-giat' THEN 'washing-machine'
    WHEN 'tu-lanh' THEN 'refrigerator'
    WHEN 'nuoc-nong' THEN 'heater'
    WHEN 'hut-mui' THEN 'cooking-pot'
    WHEN 'quat' THEN 'fan'
    WHEN 'loc-khong-khi' THEN 'wind'
  END,
  updated_at = statement_timestamp() AT TIME ZONE 'UTC'
WHERE icon IN ('may-lanh', 'may-giat', 'tu-lanh', 'nuoc-nong', 'hut-mui', 'quat', 'loc-khong-khi');

-- DB đã có cột icon từ trước (bước đổi tên bị bỏ qua) nên icon còn NULL trong khi type_icon là mã app.
UPDATE hrmss.service_category
SET icon = CASE type_icon
    WHEN 'may-lanh' THEN 'air-vent'
    WHEN 'may-giat' THEN 'washing-machine'
    WHEN 'tu-lanh' THEN 'refrigerator'
    WHEN 'nuoc-nong' THEN 'heater'
    WHEN 'hut-mui' THEN 'cooking-pot'
    WHEN 'quat' THEN 'fan'
    WHEN 'loc-khong-khi' THEN 'wind'
  END,
  updated_at = statement_timestamp() AT TIME ZONE 'UTC'
WHERE icon IS NULL
  AND type_icon IN ('may-lanh', 'may-giat', 'tu-lanh', 'nuoc-nong', 'hut-mui', 'quat', 'loc-khong-khi');

COMMIT;
