import { QueryTypes } from 'sequelize';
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
  const { service: Service } = models;
  // Chạy SELECT raw SQL với tham số đặt tên, trả mảng dòng.
  const query = (sql, replacements) => Service.sequelize.query(sql, { ...options, replacements, type: QueryTypes.SELECT });

  return {
    // Dịch vụ đang bật; null nếu không có hoặc đã tắt (không xét danh mục).
    findActiveService(serviceId) {
      return Service.findOne({ ...options, attributes: ['service_id'], where: { service_id: serviceId, is_active: true }, raw: true });
    },

    // Tổng số đánh giá, điểm trung bình (null nếu chưa có) và số đánh giá 5 sao của dịch vụ.
    async stats(serviceId) {
      const [row] = await query(
        `SELECT count(*)::int AS count, avg(r.rating) AS avg, count(*) FILTER (WHERE r.rating = 5)::int AS five_star
         FROM hrmss.customer_review r WHERE ${BELONGS_TO_SERVICE}`,
        { serviceId },
      );
      return row;
    },

    // Danh sách đánh giá của dịch vụ (mới nhất trước), kèm tên khách chưa che (service che trước khi trả).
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
