-- Bo sung dia chi cho DB cu; chay lai an toan, giu nguyen du lieu.
BEGIN;
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS address TEXT;
ALTER TABLE hrmss.user_information ALTER COLUMN address TYPE TEXT;
COMMIT;
