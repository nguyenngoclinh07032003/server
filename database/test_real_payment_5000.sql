-- ==============================================================================
-- DỮ LIỆU TEST: THỬ CHUYỂN KHOẢN THẬT 5.000đ (VietQR + SePay) TRÊN DB THẬT
-- ==============================================================================
-- Mục đích: tạo 1 đơn có hóa đơn đúng 5.000đ cho một tài khoản khách, để khách mở app,
-- quét mã VietQR và chuyển tiền thật. SePay báo về backend -> đơn tự thành PAID.
-- Mọi đơn test có mã bắt đầu bằng 'TEST-QR-' và ghi chú [TEST]; phần C chỉ xóa đúng các đơn này.
--
-- CÁCH DÙNG (chạy từng phần, KHÔNG chạy cả file một lần):
--   0. SAO LƯU DB trước (vd. pg_dump -Fc -n hrmss -f hrmss_truoc_test.dump ...).
--   A. Sửa v_username (dòng "v_username text := ...") thành username/email của tài khoản khách
--      sẽ đăng nhập app để thanh toán, rồi chạy PHẦN A. Đọc NOTICE để lấy mã đơn TEST-QR-....
--   -> Mở app (đăng nhập tài khoản đó) -> Hoạt động -> mở đơn TEST-QR-... -> quét VietQR -> chuyển 5.000đ.
--      GIỮ NGUYÊN nội dung chuyển khoản HRMSS<số> mà app hiện ra.
--   B. Chạy PHẦN B để xem tiền đã về chưa (payment CONFIRMED, online transaction SUCCESS).
--   C. Test xong: chạy PHẦN C để xóa sạch đơn test (kể cả điểm thưởng nếu đã cộng).
--
-- CÁCH 2 (đặt đơn như thật trên app): chạy PHẦN D tạo dịch vụ "[TEST] Thử thanh toán 5.000đ" -> khách đặt dịch vụ này
--   trên app -> hệ thống tự gán thợ -> thợ xuất phát, đến nơi, nộp biên bản -> khách mở đơn, quét VietQR 5.000đ.
--   Kiểm tra bằng PHẦN B; xong thì PHẦN C (xóa đơn) rồi PHẦN E (gỡ dịch vụ test).
--
-- CÁCH 3 (danh mục test riêng): chạy PHẦN F tạo DANH MỤC "[TEST] Thanh toán thật" chứa dịch vụ 5.000đ, gán chuyên môn
--   cho thợ test -> khách đặt trên app như CÁCH 2. Xong: PHẦN C (xóa đơn) rồi PHẦN G (gỡ danh mục + dịch vụ + chuyên môn).
--   Dùng CÁCH 3 HOẶC CÁCH 2, không chạy cả D và F (cùng tên dịch vụ; F sẽ chuyển dịch vụ của D sang danh mục test).
--
-- Điều kiện để tiền về được ghi nhận: server chạy bản backend có webhook SePay, có VIETQR_* và
-- SEPAY_WEBHOOK_SECRET; trên trang SePay, webhook trỏ về https://server.hrmss.cyou/api/v1/payments/sepay/webhook.
-- Số tiền tối thiểu do ngân hàng quy định (thường 1.000–10.000đ); 5.000đ đa số ngân hàng chuyển được.
-- ==============================================================================


-- ==============================================================================
-- PHẦN A: TẠO ĐƠN TEST 5.000đ
-- ==============================================================================
BEGIN;
DO $$
DECLARE
  v_username text := 'DOI_THANH_USERNAME_KHACH';   -- <== SỬA: username hoặc email tài khoản khách
  v_amount   numeric(15,2) := 5000;                  -- số tiền chuyển thử (đồng)
  v_cust     record;
  v_addr     record;
  v_svc      record;
  v_code     text;
  v_req_id   bigint;
BEGIN
  SELECT c.customer_id, c.customer_name, c.phone, u.user_id, u.username
    INTO v_cust
    FROM hrmss.customer c
    JOIN hrmss.user_account u ON u.user_id = c.user_id
   WHERE lower(u.username) = lower(v_username) OR lower(u.email) = lower(v_username);
  IF v_cust.customer_id IS NULL THEN
    RAISE EXCEPTION 'Không tìm thấy tài khoản khách "%". Sửa v_username rồi chạy lại.', v_username;
  END IF;

  SELECT address_text, contact_name, contact_phone
    INTO v_addr
    FROM hrmss.service_address
   WHERE customer_id = v_cust.customer_id
   ORDER BY is_default DESC, address_id
   LIMIT 1;

  SELECT service_id, service_name INTO v_svc
    FROM hrmss.service WHERE is_active ORDER BY service_id LIMIT 1;
  IF v_svc.service_id IS NULL THEN
    RAISE EXCEPTION 'Không có dịch vụ đang bật để gắn vào đơn test.';
  END IF;

  v_code := 'TEST-QR-' || to_char(statement_timestamp() AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISS');

  -- Đơn ở trạng thái chờ thanh toán, khách chọn chuyển khoản; tiền hàng = v_amount, không giảm giá
  -- -> hóa đơn (GET /customer/requests/:id/bill) amount_due = v_amount.
  INSERT INTO hrmss.service_request (
    request_code, customer_id, created_by, request_type,
    service_address_snapshot, contact_name_snapshot, contact_phone_snapshot,
    problem_description, request_status, preferred_payment_method,
    goods_amount, estimated_total)
  VALUES (
    v_code, v_cust.customer_id, v_cust.user_id, 'STANDARD',
    COALESCE(v_addr.address_text, '[TEST] Chưa có địa chỉ'),
    COALESCE(v_addr.contact_name, v_cust.customer_name),
    COALESCE(v_addr.contact_phone, v_cust.phone, '0000000000'),
    '[TEST] Đơn thử chuyển khoản thật ' || v_amount || 'đ qua VietQR + SePay. Xóa bằng PHẦN C sau khi test.',
    'PENDING_PAYMENT', 'BANK_TRANSFER',
    v_amount, v_amount)
  RETURNING request_id INTO v_req_id;

  INSERT INTO hrmss.service_request_service (request_id, service_id, service_name_snapshot, selected_price, notes)
  VALUES (v_req_id, v_svc.service_id, '[TEST] ' || v_svc.service_name, v_amount, '[TEST] giá thử chuyển khoản');

  INSERT INTO hrmss.request_status_history (request_id, changed_by, previous_status, new_status, reason)
  VALUES (v_req_id, v_cust.user_id, NULL, 'PENDING_PAYMENT', '[TEST] Tạo đơn thử chuyển khoản thật');

  RAISE NOTICE 'ĐÃ TẠO đơn % (request_id %) cho tài khoản %, hóa đơn %đ.', v_code, v_req_id, v_cust.username, v_amount;
END $$;
COMMIT;


-- ==============================================================================
-- PHẦN B: KIỂM TRA (chỉ đọc) — chạy sau khi chuyển khoản
-- ==============================================================================
SELECT r.request_id, r.request_code, r.request_status, r.goods_amount,
       p.payment_id, p.amount AS paid_amount, p.payment_status, p.transaction_reference, p.paid_at,
       o.transaction_status AS online_status
  FROM hrmss.service_request r
  LEFT JOIN hrmss.payment p ON p.request_id = r.request_id
  LEFT JOIN hrmss.online_payment_transaction o ON o.payment_id = p.payment_id
 WHERE r.request_code LIKE 'TEST-QR-%'
    OR r.request_id IN (  -- đơn đặt qua app chỉ gồm dịch vụ test (PHẦN D)
         SELECT rs.request_id FROM hrmss.service_request_service rs
          GROUP BY rs.request_id
         HAVING bool_and(rs.service_id IN (SELECT service_id FROM hrmss.service WHERE service_name = '[TEST] Thử thanh toán 5.000đ')))
 ORDER BY r.request_id, p.payment_id;
-- Kết quả mong đợi sau khi tiền về: payment_status = CONFIRMED, online_status = SUCCESS,
-- paid_amount = số tiền thực nhận (chuyển thiếu/dư vẫn được ghi đúng số tiền).


-- ==============================================================================
-- PHẦN C: XÓA SẠCH DỮ LIỆU TEST (đơn TEST-QR-... và đơn đặt qua app CHỈ gồm dịch vụ test của PHẦN D)
-- ==============================================================================
BEGIN;
DO $$
DECLARE
  v_ids bigint[];
  v_pt  record;
  v_n   int;
BEGIN
  SELECT array_agg(r.request_id) INTO v_ids
    FROM hrmss.service_request r
   WHERE r.request_code LIKE 'TEST-QR-%'
    OR r.request_id IN (  -- đơn đặt qua app chỉ gồm dịch vụ test (PHẦN D)
         SELECT rs.request_id FROM hrmss.service_request_service rs
          GROUP BY rs.request_id
         HAVING bool_and(rs.service_id IN (SELECT service_id FROM hrmss.service WHERE service_name = '[TEST] Thử thanh toán 5.000đ')));
  IF v_ids IS NULL THEN
    RAISE NOTICE 'Không có đơn test nào để xóa.';
    RETURN;
  END IF;

  -- Điểm thưởng đã cộng cho đơn test (thường KHÔNG có: đơn chờ thanh toán trả xong vẫn chưa cộng điểm).
  -- Sổ điểm loyalty_point_transaction chỉ cho THÊM (trg_append_only, schema.sql): không xóa / sửa dòng cũ,
  -- mà thêm 1 dòng ADJUSTMENT âm (trigger tự trừ customer.points), rồi trả lifetime_points về như trước.
  FOR v_pt IN
    SELECT customer_id, sum(points_delta)::int AS delta
      FROM hrmss.loyalty_point_transaction
     WHERE request_id = ANY (v_ids)
     GROUP BY customer_id
    HAVING sum(points_delta) <> 0
  LOOP
    INSERT INTO hrmss.loyalty_point_transaction (customer_id, reason_type, points_delta, title, request_id)
    VALUES (v_pt.customer_id, 'ADJUSTMENT', -v_pt.delta, '[TEST] Hoàn lại điểm của đơn thử chuyển khoản', NULL);
    UPDATE hrmss.customer
       SET lifetime_points = GREATEST(lifetime_points - GREATEST(v_pt.delta, 0), points)
     WHERE customer_id = v_pt.customer_id;
  END LOOP;

  -- Thông báo của đơn test (khóa ngoại là SET NULL nên phải xóa riêng).
  DELETE FROM hrmss.notification WHERE request_id = ANY (v_ids);

  -- Xóa đơn: payment, online_payment_transaction, dòng dịch vụ, lịch sử trạng thái... tự xóa theo (ON DELETE CASCADE).
  DELETE FROM hrmss.service_request WHERE request_id = ANY (v_ids);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE 'ĐÃ XÓA % đơn test (request_id: %).', v_n, v_ids;
END $$;
COMMIT;
-- Lưu ý: nếu khách chuyển tiền SAU khi đã xóa đơn, SePay vẫn gọi webhook nhưng backend không khớp được đơn
-- (ghi log, không lỗi). Tiền thật vẫn ở tài khoản nhận, đối soát tay nếu cần.


-- ==============================================================================
-- PHẦN D (CÁCH 2): TẠO DỊCH VỤ TEST GIÁ 5.000đ — đặt đơn bằng app như đơn thật
-- ==============================================================================
-- Khác PHẦN A: không chèn đơn bằng tay. Khách đặt dịch vụ này trên app -> hệ thống tự gán thợ
-- (thợ có chuyên môn đúng danh mục) -> thợ làm & nộp biên bản -> đơn tới bước thanh toán -> quét VietQR 5.000đ.
-- Dịch vụ test KHÔNG có các bước thực hiện bắt buộc, nên thợ nộp biên bản ngay được.
-- Sửa v_category (tên danh mục đang bật, vd. 'Điện lạnh'); để trống = danh mục đang bật có id nhỏ nhất.
BEGIN;
DO $$
DECLARE
  v_category text := '';                          -- <== SỬA (tuỳ chọn): tên danh mục, vd. 'Điện lạnh'
  v_name     text := '[TEST] Thử thanh toán 5.000đ';
  v_price    numeric(15,2) := 5000;
  v_cat      record;
  v_svc_id   bigint;
  v_techs    text;
BEGIN
  IF EXISTS (SELECT 1 FROM hrmss.service WHERE service_name = v_name) THEN
    UPDATE hrmss.service SET is_active = TRUE, base_price = v_price
     WHERE service_name = v_name RETURNING service_id INTO v_svc_id;
    RAISE NOTICE 'Dịch vụ test đã có (service_id %), đã bật lại với giá %đ.', v_svc_id, v_price;
    RETURN;
  END IF;

  SELECT category_id, category_name INTO v_cat
    FROM hrmss.service_category
   WHERE is_active AND (v_category = '' OR lower(category_name) = lower(v_category))
   ORDER BY category_id LIMIT 1;
  IF v_cat.category_id IS NULL THEN
    RAISE EXCEPTION 'Không có danh mục đang bật tên "%".', v_category;
  END IF;

  INSERT INTO hrmss.service (category_id, service_name, description, base_price, is_active)
  VALUES (v_cat.category_id, v_name,
          '[TEST] Dịch vụ thử chuyển khoản thật qua VietQR + SePay. Gỡ bằng PHẦN E sau khi test.',
          v_price, TRUE)
  RETURNING service_id INTO v_svc_id;

  -- Thợ sẽ được tự gán / thấy đơn: có chuyên môn danh mục này.
  SELECT string_agg(u.username, ', ' ORDER BY u.username) INTO v_techs
    FROM hrmss.technician_specialty ts JOIN hrmss.user_account u ON u.user_id = ts.technician_id
   WHERE ts.category_id = v_cat.category_id;

  RAISE NOTICE 'ĐÃ TẠO dịch vụ "%" (service_id %) giá %đ trong danh mục "%". Thợ đúng chuyên môn: %',
    v_name, v_svc_id, v_price, v_cat.category_name, COALESCE(v_techs, '(CHƯA CÓ THỢ — gán chuyên môn cho thợ trên web)');
END $$;
COMMIT;


-- ==============================================================================
-- PHẦN E: GỠ DỊCH VỤ TEST 5.000đ
-- ==============================================================================
-- Đã có đơn dùng dịch vụ này (khóa ngoại service_request_service không cho xóa) -> chỉ tắt (is_active = FALSE).
-- Muốn xóa hẳn: xóa các đơn test trước rồi chạy lại phần này.
BEGIN;
DO $$
DECLARE
  v_name text := '[TEST] Thử thanh toán 5.000đ';
  v_svc  bigint;
BEGIN
  SELECT service_id INTO v_svc FROM hrmss.service WHERE service_name = v_name;
  IF v_svc IS NULL THEN
    RAISE NOTICE 'Không có dịch vụ test để gỡ.';
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM hrmss.service_request_service WHERE service_id = v_svc) THEN
    UPDATE hrmss.service SET is_active = FALSE WHERE service_id = v_svc;
    RAISE NOTICE 'Dịch vụ test (service_id %) đã có đơn -> đã TẮT, không xóa.', v_svc;
  ELSE
    DELETE FROM hrmss.service WHERE service_id = v_svc;
    RAISE NOTICE 'ĐÃ XÓA dịch vụ test (service_id %).', v_svc;
  END IF;
END $$;
COMMIT;


-- ==============================================================================
-- PHẦN F (CÁCH 3): TẠO DANH MỤC TEST "[TEST] Thanh toán thật" + DỊCH VỤ 5.000đ
-- ==============================================================================
-- Tạo 1 danh mục riêng (hiện trên app như danh mục thật) và 1 dịch vụ giá 5.000đ trong đó.
-- Chạy lại nhiều lần không sao: đã có thì bật lại / cập nhật giá, không tạo trùng.
--
-- Về thợ nhận đơn (hệ thống tự gán theo chuyên môn):
--   * Thợ CHƯA được gán chuyên môn nào = nhận mọi danh mục -> tự nhận được đơn test, không cần làm gì.
--   * Thợ ĐÃ có chuyên môn: phải thêm danh mục test vào chuyên môn thì mới được gán. Ghi username thợ vào v_techs
--     (cách nhau dấu phẩy, vd. 'tech01,tech03'). Thợ chưa có chuyên môn nào sẽ được BỎ QUA, vì thêm 1 dòng chuyên môn
--     sẽ biến họ từ "nhận mọi loại" thành "chỉ nhận danh mục test".
BEGIN;
DO $$
DECLARE
  v_techs     text := '';                             -- <== SỬA (tuỳ chọn): username thợ test, vd. 'tech01,tech03'
  v_cat_name  text := '[TEST] Thanh toán thật';
  v_svc_name  text := '[TEST] Thử thanh toán 5.000đ';  -- trùng tên PHẦN D để PHẦN B / C nhận ra đơn test
  v_price     numeric(15,2) := 5000;
  v_cat_id    bigint;
  v_svc_id    bigint;
  v_admin     bigint;
  v_tech      record;
  v_added     text := '';
  v_skipped   text := '';
  v_name      text;
BEGIN
  -- Đồng bộ bộ đếm id (seed chèn id cố định) để INSERT không trùng khoá.
  PERFORM setval(pg_get_serial_sequence('hrmss.service_category', 'category_id'),
                 GREATEST((SELECT COALESCE(max(category_id), 0) FROM hrmss.service_category), 1));
  PERFORM setval(pg_get_serial_sequence('hrmss.service', 'service_id'),
                 GREATEST((SELECT COALESCE(max(service_id), 0) FROM hrmss.service), 1));

  -- 1. Danh mục test
  SELECT category_id INTO v_cat_id FROM hrmss.service_category WHERE category_name = v_cat_name;
  IF v_cat_id IS NULL THEN
    INSERT INTO hrmss.service_category (category_name, description, type_icon, icon, is_active)
    VALUES (v_cat_name, '[TEST] Danh mục thử chuyển khoản thật qua VietQR + SePay. Gỡ bằng PHẦN G sau khi test.',
            'test', 'wrench', TRUE)
    RETURNING category_id INTO v_cat_id;
  ELSE
    UPDATE hrmss.service_category SET is_active = TRUE WHERE category_id = v_cat_id;
  END IF;

  -- 2. Dịch vụ 5.000đ trong danh mục test (có sẵn từ PHẦN D thì chuyển sang danh mục test)
  SELECT service_id INTO v_svc_id FROM hrmss.service WHERE service_name = v_svc_name ORDER BY service_id LIMIT 1;
  IF v_svc_id IS NULL THEN
    INSERT INTO hrmss.service (category_id, service_name, description, base_price, is_active)
    VALUES (v_cat_id, v_svc_name,
            '[TEST] Dịch vụ thử chuyển khoản thật qua VietQR + SePay. Gỡ bằng PHẦN G sau khi test.',
            v_price, TRUE)
    RETURNING service_id INTO v_svc_id;
  ELSE
    UPDATE hrmss.service SET category_id = v_cat_id, base_price = v_price, is_active = TRUE
     WHERE service_id = v_svc_id;
  END IF;

  -- 3. Gán chuyên môn danh mục test cho thợ trong v_techs (chỉ thợ đã có chuyên môn khác)
  IF btrim(v_techs) <> '' THEN
    SELECT u.user_id INTO v_admin
      FROM hrmss.user_account u JOIN hrmss.role r ON r.role_id = u.role_id
     WHERE r.role_code = 'ADMIN' AND u.account_status = 'ACTIVE'
     ORDER BY u.user_id LIMIT 1;
    IF v_admin IS NULL THEN
      RAISE EXCEPTION 'Không có tài khoản ADMIN đang hoạt động để ghi người gán chuyên môn (maintained_by).';
    END IF;
    FOREACH v_name IN ARRAY string_to_array(v_techs, ',') LOOP
      v_name := btrim(v_name);
      CONTINUE WHEN v_name = '';
      SELECT u.user_id, u.username,
             EXISTS (SELECT 1 FROM hrmss.technician_specialty ts WHERE ts.technician_id = u.user_id) AS has_spec
        INTO v_tech
        FROM hrmss.user_account u JOIN hrmss.role r ON r.role_id = u.role_id
       WHERE r.role_code = 'TECHNICIAN' AND (lower(u.username) = lower(v_name) OR lower(u.email) = lower(v_name));
      IF v_tech.user_id IS NULL THEN
        RAISE EXCEPTION 'Không tìm thấy thợ "%". Sửa v_techs rồi chạy lại.', v_name;
      ELSIF NOT v_tech.has_spec THEN
        v_skipped := v_skipped || v_tech.username || ' ';
      ELSE
        INSERT INTO hrmss.technician_specialty (technician_id, category_id, maintained_by)
        VALUES (v_tech.user_id, v_cat_id, v_admin)
        ON CONFLICT (technician_id, category_id) DO NOTHING;
        v_added := v_added || v_tech.username || ' ';
      END IF;
    END LOOP;
  END IF;

  RAISE NOTICE 'ĐÃ SẴN SÀNG: danh mục "%" (category_id %), dịch vụ "%" (service_id %) giá %đ.',
    v_cat_name, v_cat_id, v_svc_name, v_svc_id, v_price;
  RAISE NOTICE 'Đã gán chuyên môn cho: %. Bỏ qua (chưa có chuyên môn = đã nhận mọi loại): %.',
    COALESCE(NULLIF(btrim(v_added), ''), '(không)'), COALESCE(NULLIF(btrim(v_skipped), ''), '(không)');
  RAISE NOTICE 'Thợ có thể nhận đơn test: %', (
    SELECT COALESCE(string_agg(u.username, ', ' ORDER BY u.username), '(KHÔNG CÓ — thêm username vào v_techs)')
      FROM hrmss.user_account u JOIN hrmss.role r ON r.role_id = u.role_id
     WHERE r.role_code = 'TECHNICIAN' AND u.account_status = 'ACTIVE'
       AND (NOT EXISTS (SELECT 1 FROM hrmss.technician_specialty ts WHERE ts.technician_id = u.user_id)
            OR EXISTS (SELECT 1 FROM hrmss.technician_specialty ts WHERE ts.technician_id = u.user_id AND ts.category_id = v_cat_id)));
END $$;
COMMIT;


-- ==============================================================================
-- PHẦN G: GỠ DANH MỤC TEST + DỊCH VỤ 5.000đ + CHUYÊN MÔN THỢ (chạy sau PHẦN C)
-- ==============================================================================
-- Chưa có đơn nào dùng dịch vụ test -> xóa hẳn danh mục, dịch vụ, chuyên môn.
-- Còn đơn dùng dịch vụ test (khóa ngoại không cho xóa) -> chỉ TẮT danh mục + dịch vụ và bỏ chuyên môn của thợ.
BEGIN;
DO $$
DECLARE
  v_cat_name text := '[TEST] Thanh toán thật';
  v_svc_name text := '[TEST] Thử thanh toán 5.000đ';
  v_cat_id   bigint;
  v_n        int;
BEGIN
  SELECT category_id INTO v_cat_id FROM hrmss.service_category WHERE category_name = v_cat_name;
  IF v_cat_id IS NULL THEN
    RAISE NOTICE 'Không có danh mục test để gỡ.';
    RETURN;
  END IF;

  DELETE FROM hrmss.technician_specialty WHERE category_id = v_cat_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  IF EXISTS (SELECT 1 FROM hrmss.service_request_service rs JOIN hrmss.service s ON s.service_id = rs.service_id
              WHERE s.category_id = v_cat_id) THEN
    UPDATE hrmss.service SET is_active = FALSE WHERE category_id = v_cat_id;
    UPDATE hrmss.service_category SET is_active = FALSE WHERE category_id = v_cat_id;
    RAISE NOTICE 'Còn đơn dùng dịch vụ test -> đã TẮT danh mục (category_id %) và dịch vụ, bỏ % chuyên môn thợ. Chạy PHẦN C rồi chạy lại phần này để xóa hẳn.', v_cat_id, v_n;
  ELSE
    DELETE FROM hrmss.service WHERE category_id = v_cat_id;
    DELETE FROM hrmss.service_category WHERE category_id = v_cat_id;
    RAISE NOTICE 'ĐÃ XÓA danh mục test (category_id %), dịch vụ "%" và % chuyên môn thợ.', v_cat_id, v_svc_name, v_n;
  END IF;
END $$;
COMMIT;
