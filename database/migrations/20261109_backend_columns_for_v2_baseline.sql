-- ==============================================================================
-- HRMSS (SEP490_G81) - Bổ sung cột backend đang dùng nhưng baseline hrmss_v2.sql chưa có
--
-- DB dựng từ hrmss.sql (v1, như VPS) đã có các cột này; DB dựng mới từ hrmss_v2.sql thì thiếu,
-- làm hỏng API /users (hồ sơ nhân sự) và xác thực email (email_verified).
--   user_account     : employee_code (UNIQUE), email_verified
--   user_information : department, hire_date, employment_status, id_card_number, date_of_birth,
--                      bank_account, bank_name (định nghĩa giống hrmss.sql)
-- Với DB từ v2: chép national_id -> id_card_number, birth_date -> date_of_birth khi còn trống.
--
-- Idempotent, không DROP TABLE. Với DB đã có cột (VPS) migration gần như không thay đổi gì.
-- ==============================================================================

BEGIN;
SET LOCAL search_path = hrmss, public;

-- user_account -----------------------------------------------------------------
ALTER TABLE hrmss.user_account ADD COLUMN IF NOT EXISTS employee_code VARCHAR(50);
ALTER TABLE hrmss.user_account ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_user_account_employee_code'
                 AND conrelid = 'hrmss.user_account'::regclass) THEN
    ALTER TABLE hrmss.user_account ADD CONSTRAINT uq_user_account_employee_code UNIQUE (employee_code);
  END IF;
END $$;

-- user_information -------------------------------------------------------------
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS department VARCHAR(100);
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS hire_date DATE;
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS employment_status VARCHAR(30) NOT NULL DEFAULT 'active';
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS id_card_number VARCHAR(30);
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS date_of_birth DATE;
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS bank_account VARCHAR(50);
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS bank_name VARCHAR(100);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_information_employment_status_check'
                 AND conrelid = 'hrmss.user_information'::regclass) THEN
    ALTER TABLE hrmss.user_information ADD CONSTRAINT user_information_employment_status_check
      CHECK (employment_status IN ('active', 'on_leave', 'terminated'));
  END IF;
END $$;

-- Đồng bộ dữ liệu từ cột v2 sang cột backend đang đọc (chỉ điền chỗ còn trống).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'hrmss'
             AND table_name = 'user_information' AND column_name = 'national_id') THEN
    UPDATE hrmss.user_information SET id_card_number = national_id
     WHERE id_card_number IS NULL AND national_id IS NOT NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'hrmss'
             AND table_name = 'user_information' AND column_name = 'birth_date') THEN
    UPDATE hrmss.user_information SET date_of_birth = birth_date
     WHERE date_of_birth IS NULL AND birth_date IS NOT NULL;
  END IF;
END $$;

COMMIT;
