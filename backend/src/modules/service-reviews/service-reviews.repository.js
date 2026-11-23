// QueryTypes: chỉ định kiểu truy vấn SELECT thuần cho Sequelize để trả mảng object.
import { QueryTypes } from 'sequelize';
// ormContext: lấy models Sequelize và options transaction từ context.
import { ormContext } from '../../db/orm-context.js';

// Đánh giá theo dịch vụ: một đánh giá thuộc về một đơn, đơn có thể gồm nhiều dịch vụ.
// Đánh giá được tính cho dịch vụ X nếu đơn được đánh giá có X. Chỉ đọc, câu lệnh dùng tham số.
// BELONGS_TO_SERVICE: đoạn điều kiện SQL dùng lại ở cả hàm stats() và list() để lọc review thuộc đúng :serviceId.
const BELONGS_TO_SERVICE = `EXISTS (
  SELECT 1 FROM hrmss.service_request_service s
  WHERE s.request_id = r.request_id AND s.service_id = :serviceId)`;

// createServiceReviewsRepository: tầng truy vấn DB đọc đánh giá khách hàng theo dịch vụ.
export function createServiceReviewsRepository(context) {
  const { models, options } = ormContext(context);
  // Service: model ánh xạ bảng hrmss.service.
  const { service: Service } = models;
  // query: hàm tiện ích chạy SQL tham số hóa (replacements) chống SQL Injection, trả mảng bản ghi SELECT.
  const query = (sql, replacements) => Service.sequelize.query(sql, { ...options, replacements, type: QueryTypes.SELECT });

  return {
    // findActiveService: kiểm tra serviceId có tồn tại và đang bật (is_active = true) không.
    findActiveService(serviceId) {
      return Service.findOne({ ...options, attributes: ['service_id'], where: { service_id: serviceId, is_active: true }, raw: true });
    },

    // stats: đếm tổng số đánh giá (count), điểm trung bình (avg) và số lượt 5 sao (five_star) của serviceId.
    async stats(serviceId) {
      const [row] = await query(
        `SELECT count(*)::int AS count, avg(r.rating) AS avg, count(*) FILTER (WHERE r.rating = 5)::int AS five_star
         FROM hrmss.customer_review r WHERE ${BELONGS_TO_SERVICE}`,
        { serviceId },
      );
      return row;
    },

    // list: lấy danh sách nhận xét phân trang (mới nhất trước), JOIN bảng customer để lấy tên khách (sẽ che ở tầng service).
    list(serviceId, { page, limit }) {
      return query(
        `SELECT r.review_id, r.rating, r.review_text, r.created_at, c.customer_name
         FROM hrmss.customer_review r
         JOIN hrmss.customer c ON c.customer_id = r.customer_id
         WHERE ${BELONGS_TO_SERVICE}
         ORDER BY r.created_at DESC, r.review_id DESC
         LIMIT :limit OFFSET :offset`,
        { serviceId, limit, offset: (page - 1) * limit },
      );
    },
  };
}
