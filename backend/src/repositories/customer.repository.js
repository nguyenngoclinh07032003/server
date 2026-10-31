import { pool } from '../config/database.js';

const customerColumns = `customer_id::text, user_id::text, customer_name, phone, email, notes, created_at, updated_at`;
const addressColumns = `address_id::text, customer_id::text, address_text, contact_name, contact_phone,
  is_default, created_at, updated_at`;

// Truy vấn bảng customer và service_address; nhận client transaction từ service khi cần khóa dòng.
export function createCustomerRepository(db = pool) {
  return {
    // Tìm hồ sơ khách hàng gắn với tài khoản; forUpdate khóa dòng đến hết transaction.
    async findCustomerByUserId(userId, { forUpdate = false } = {}) {
      const { rows } = await db.query(
        `SELECT ${customerColumns} FROM hrmss.customer WHERE user_id = $1${forUpdate ? ' FOR UPDATE' : ''}`,
        [userId],
      );
      return rows[0] ?? null;
    },

    // Tạo hồ sơ khách hàng; nếu request song song đã tạo trước thì không ghi đè.
    async insertCustomer({ userId, customer_name, phone, email }) {
      await db.query(
        `INSERT INTO hrmss.customer (user_id, customer_name, phone, email)
         VALUES ($1, $2, $3, $4) ON CONFLICT (user_id) DO NOTHING`,
        [userId, customer_name, phone, email],
      );
    },

    async listAddresses(customerId) {
      const { rows } = await db.query(
        `SELECT ${addressColumns} FROM hrmss.service_address
         WHERE customer_id = $1 ORDER BY is_default DESC, address_id DESC`,
        [customerId],
      );
      return rows;
    },

    async findAddressById(addressId, customerId) {
      const { rows } = await db.query(
        `SELECT ${addressColumns} FROM hrmss.service_address WHERE address_id = $1 AND customer_id = $2`,
        [addressId, customerId],
      );
      return rows[0] ?? null;
    },

    // Bỏ địa chỉ mặc định cũ; gọi sau khi đã khóa dòng customer.
    async clearDefaultAddress(customerId) {
      await db.query(
        `UPDATE hrmss.service_address SET is_default = FALSE WHERE customer_id = $1 AND is_default = TRUE`,
        [customerId],
      );
    },

    async insertAddress(customerId, { address_text, contact_name, contact_phone, is_default }) {
      const { rows } = await db.query(
        `INSERT INTO hrmss.service_address (customer_id, address_text, contact_name, contact_phone, is_default)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${addressColumns}`,
        [customerId, address_text, contact_name ?? null, contact_phone ?? null, Boolean(is_default)],
      );
      return rows[0];
    },

    // Chỉ cập nhật các cột được gửi lên; tên cột lấy từ danh sách cố định.
    async updateAddress(addressId, customerId, input) {
      const sets = [];
      const values = [addressId, customerId];
      for (const column of ['address_text', 'contact_name', 'contact_phone', 'is_default']) {
        if (input[column] !== undefined) {
          values.push(input[column]);
          sets.push(`${column} = $${values.length}`);
        }
      }
      if (sets.length === 0) return this.findAddressById(addressId, customerId);
      const { rows } = await db.query(
        `UPDATE hrmss.service_address SET ${sets.join(', ')}
         WHERE address_id = $1 AND customer_id = $2 RETURNING ${addressColumns}`,
        values,
      );
      return rows[0] ?? null;
    },

    async deleteAddress(addressId, customerId) {
      const { rowCount } = await db.query(
        `DELETE FROM hrmss.service_address WHERE address_id = $1 AND customer_id = $2`,
        [addressId, customerId],
      );
      return rowCount > 0;
    },
  };
}
