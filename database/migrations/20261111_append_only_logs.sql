-- ==============================================================================
-- HRMSS - Chặn sửa/xoá trực tiếp trên bảng nhật ký (chỉ được thêm mới)
--   repair_progress_update      : lịch sử tiến độ cho khách xem, cần giữ nguyên
--   loyalty_point_transaction   : sổ điểm khách (tạo ở 20261110, nên file này chạy sau 20261110)
-- (Bảng technician_reputation_event trước đây cũng ở danh sách này; đã bỏ ở 20261115.)
--
-- Vẫn cho phép thay đổi do FK ON DELETE CASCADE / SET NULL (ví dụ xoá đơn, xoá thợ):
-- các thao tác này chạy bên trong trigger RI nên pg_trigger_depth() > 1.
-- Điều chỉnh điểm thì thêm dòng mới (ADJUSTMENT), không sửa dòng cũ.
--
-- Rollback: DROP TRIGGER trg_append_only ON <bảng>; DROP FUNCTION hrmss.trg_block_log_mutation();
-- ==============================================================================
BEGIN;

CREATE OR REPLACE FUNCTION hrmss.trg_block_log_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Bảng hrmss.% chỉ cho phép thêm mới, không được %', TG_TABLE_NAME, TG_OP;
END;
$$;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['repair_progress_update', 'loyalty_point_transaction'] LOOP
    IF to_regclass('hrmss.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS trg_append_only ON hrmss.%I', t);
      EXECUTE format('CREATE TRIGGER trg_append_only BEFORE UPDATE OR DELETE ON hrmss.%I
                      FOR EACH ROW EXECUTE FUNCTION hrmss.trg_block_log_mutation()', t);
    END IF;
  END LOOP;
END $$;

COMMIT;
