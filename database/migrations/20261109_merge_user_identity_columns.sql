-- ==============================================================================
-- HRMSS - Gộp cột trùng trong user_information
--   national_id -> id_card_number, birth_date -> date_of_birth
-- Backend chỉ đọc/ghi id_card_number, date_of_birth; national_id/birth_date là tên cột của hrmss_v2.sql.
--
-- An toàn dữ liệu:
--   * Dừng (RAISE EXCEPTION, rollback cả file) nếu có dòng mà cả 2 cột đều có giá trị nhưng khác nhau
--     -> xử lý tay các dòng đó rồi chạy lại.
--   * Chỉ chép vào cột giữ lại khi cột đó đang NULL, sau đó mới DROP cột trùng.
-- Idempotent: chạy lại khi cột trùng đã bị xoá thì không làm gì.
--
-- Rollback (sau khi đã chạy):
--   ALTER TABLE hrmss.user_information ADD COLUMN national_id VARCHAR(30), ADD COLUMN birth_date DATE;
--   UPDATE hrmss.user_information SET national_id = id_card_number, birth_date = date_of_birth;
-- ==============================================================================
BEGIN;

-- DB dựng từ hrmss_v2.sql chưa có 2 cột backend đọc.
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS id_card_number VARCHAR(30);
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS date_of_birth DATE;

DO $$
DECLARE conflicts INTEGER;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'hrmss' AND table_name = 'user_information' AND column_name = 'national_id') THEN
    EXECUTE 'SELECT count(*) FROM hrmss.user_information
             WHERE national_id IS NOT NULL AND id_card_number IS NOT NULL AND national_id <> id_card_number'
      INTO conflicts;
    IF conflicts > 0 THEN
      RAISE EXCEPTION 'Có % dòng user_information mà national_id khác id_card_number, cần xử lý tay trước', conflicts;
    END IF;
    EXECUTE 'UPDATE hrmss.user_information SET id_card_number = national_id
             WHERE id_card_number IS NULL AND national_id IS NOT NULL';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'hrmss' AND table_name = 'user_information' AND column_name = 'birth_date') THEN
    EXECUTE 'SELECT count(*) FROM hrmss.user_information
             WHERE birth_date IS NOT NULL AND date_of_birth IS NOT NULL AND birth_date <> date_of_birth'
      INTO conflicts;
    IF conflicts > 0 THEN
      RAISE EXCEPTION 'Có % dòng user_information mà birth_date khác date_of_birth, cần xử lý tay trước', conflicts;
    END IF;
    EXECUTE 'UPDATE hrmss.user_information SET date_of_birth = birth_date
             WHERE date_of_birth IS NULL AND birth_date IS NOT NULL';
  END IF;
END $$;

ALTER TABLE hrmss.user_information DROP COLUMN IF EXISTS national_id;
ALTER TABLE hrmss.user_information DROP COLUMN IF EXISTS birth_date;

COMMIT;
