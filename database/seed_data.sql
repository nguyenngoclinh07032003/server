SET search_path TO hrmss;

INSERT INTO hrmss.service_category (category_name, description) VALUES
('Điện lạnh & Điều hòa', 'Sửa chữa, bảo dưỡng, nạp gas máy lạnh, tủ lạnh'),
('Điện dân dụng', 'Sửa chập điện, lắp đặt bóng đèn, aptomat, công tắc'),
('Cấp thoát nước', 'Sửa rò rỉ đường ống, thay vòi nước, thông tắc chậu rửa'),
('Đồ gỗ & Khóa cửa', 'Sửa chữa cửa cuốn, thay ổ khóa thông minh, tủ gỗ')
ON CONFLICT DO NOTHING;

INSERT INTO hrmss.service (category_id, service_name, description, base_price, is_active) VALUES
(1, 'Bảo dưỡng & Vệ sinh điều hòa treo tường', 'Xịt rửa dàn nóng, dàn lạnh, kiểm tra áp suất gas', 180000.00, TRUE),
(1, 'Nạp gas điều hòa R32 / R410A bổ sung', 'Kiểm tra rò rỉ và nạp gas bổ sung theo PSI chuẩn', 250000.00, TRUE),
(1, 'Sửa điều hòa chảy nước / nghẹt máng', 'Thông máng thoát nước, căn chỉnh độ nghiêng dàn lạnh', 150000.00, TRUE),
(2, 'Xử lý chập điện nhảy Aptomat', 'Dò tìm điểm chập cháy âm tường, thay CB bảo vệ', 200000.00, TRUE),
(2, 'Lắp đặt đèn LED trần / đèn trang trí', 'Khoét lỗ, đi dây âm trần và cố định đèn', 90000.00, TRUE),
(3, 'Thay thế vòi hoa sen / Vòi rửa bát Inox', 'Tháo thiết bị cũ, cuốn băng tan và lắp đặt vòi mới', 120000.00, TRUE),
(3, 'Sửa rò rỉ đường ống nước nóng lạnh PPR', 'Hàn nhiệt nối ống PPR âm tường hoặc lộ thiên', 220000.00, TRUE),
(4, 'Thay khóa tay gạt / Khóa cửa vân tay', 'Khoét đố cửa và lắp đặt khóa an toàn', 300000.00, TRUE)
ON CONFLICT DO NOTHING;

INSERT INTO hrmss.material (material_name, unit_of_measure) VALUES
('Gas điều hòa R32', 'kg'),
('Gas điều hòa R410A', 'kg'),
('Aptomat chống giật Panasonic 30A', 'cái'),
('Dây điện Cadisun 2x2.5mm', 'mét'),
('Vòi nước Inox 304', 'cái'),
('Cút nối ống nhiệt PPR phi 25', 'cái'),
('Băng keo cách điện nano', 'cuộn'),
('Băng tan cuốn ren vòi nước', 'cuộn')
ON CONFLICT DO NOTHING;

