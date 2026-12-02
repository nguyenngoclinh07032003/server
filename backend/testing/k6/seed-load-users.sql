-- Tạo 200 khách hàng tải (load_cust_001..200) dùng chung mật khẩu với seed_customer (chép password_hash).
-- CHỈ chạy trên DB test (sau npm run seed:local). Chạy lại an toàn (ON CONFLICT).
-- docker exec -i <pg> psql -U postgres -d <db> < backend/testing/k6/seed-load-users.sql
SET search_path TO hrmss;
INSERT INTO user_account (role_id, username, email, password_hash, account_status, email_verified)
SELECT (SELECT role_id FROM role WHERE role_code = 'CUSTOMER'),
       'load_cust_' || lpad(g::text, 3, '0'),
       'load_cust_' || lpad(g::text, 3, '0') || '@hrmss.local',
       (SELECT password_hash FROM user_account WHERE username = 'seed_customer'),
       'ACTIVE', true
FROM generate_series(1, 200) g
ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, account_status = 'ACTIVE', email_verified = true;

INSERT INTO user_information (user_id, full_name, phone)
SELECT u.user_id, 'Khách tải ' || substr(u.username, 11), '0915' || lpad(substr(u.username, 11), 6, '0')
FROM user_account u WHERE u.username LIKE 'load_cust_%'
ON CONFLICT (user_id) DO NOTHING;

-- Khách seed cũng cần đã xác thực email để đặt đơn.
UPDATE user_account SET email_verified = true WHERE username IN ('seed_customer', 'seed_customer2');
SELECT count(*) AS load_customers FROM user_account WHERE username LIKE 'load_cust_%';
