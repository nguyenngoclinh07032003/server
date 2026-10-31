import { AppError } from '../utils/app-error.js';
import { withTransaction } from '../repositories/transaction.js';
import { createCustomerRepository } from '../repositories/customer.repository.js';
import { createUserRepository } from '../repositories/user.repository.js';
import {
  createServiceAddressSchema,
  updateServiceAddressSchema,
  addressIdParamSchema,
} from '../validators/customer.validator.js';

// Quản lý nghiệp vụ khách hàng và sổ địa chỉ sửa chữa (Màn hình 26 - UC 6-11).
export function createCustomerService({
  transaction = withTransaction,
  customerRepository = createCustomerRepository,
  userRepository = createUserRepository,
} = {}) {
  async function ensureCustomer(userId, client, { forUpdate = false } = {}) {
    const users = userRepository(client);
    const user = await users.findAccountById(userId);
    if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.');
    const profile = await users.findProfileByUserId(userId);
    const customers = customerRepository(client);

    if (typeof customers.ensureCustomerByUserId === 'function') {
      return customers.ensureCustomerByUserId(userId, {
        customer_name: profile?.full_name || user.username,
        phone: profile?.phone || '',
        email: user.email,
      });
    }

    let customer = await customers.findCustomerByUserId(userId, { forUpdate });
    if (!customer) {
      await customers.insertCustomer({
        userId,
        customer_name: profile?.full_name || user.username,
        phone: profile?.phone || '',
        email: user.email,
      });
      customer = await customers.findCustomerByUserId(userId, { forUpdate });
    }
    return customer;
  }

  return {
    // Lấy thông tin khách hàng từ user_id hiện tại (tự động tạo bản ghi customer nếu chưa có).
    async getCustomerProfile(userId) {
      return ensureCustomer(userId);
    },

    // Lấy danh sách sổ địa chỉ của khách hàng.
    async listAddresses(userId) {
      const customer = await ensureCustomer(userId);
      const customers = customerRepository();
      return customers.listAddresses(customer.customer_id);
    },

    // Thêm địa chỉ mới; khóa dòng customer trước khi đổi địa chỉ mặc định trong cùng transaction.
    async addAddress(userId, input) {
      const parsed = createServiceAddressSchema.safeParse(input);
      if (!parsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Dữ liệu địa chỉ không hợp lệ.',
          parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
        );
      }
      return transaction(async (client) => {
        const customer = await ensureCustomer(userId, client, { forUpdate: true });
        const customers = customerRepository(client);
        if (parsed.data.is_default && typeof customers.clearDefaultAddress === 'function') {
          await customers.clearDefaultAddress(customer.customer_id);
        }
        return customers.insertAddress(customer.customer_id, parsed.data);
      });
    },

    // Cập nhật địa chỉ; khóa dòng customer khi thay đổi địa chỉ mặc định (schema line 721).
    async updateAddress(userId, addressId, input) {
      const idParsed = addressIdParamSchema.safeParse({ id: addressId });
      if (!idParsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'ID địa chỉ không hợp lệ.');
      const bodyParsed = updateServiceAddressSchema.safeParse(input);
      if (!bodyParsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Dữ liệu địa chỉ không hợp lệ.',
          bodyParsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
        );
      }
      return transaction(async (client) => {
        const customer = await ensureCustomer(userId, client, { forUpdate: true });
        const customers = customerRepository(client);
        if (bodyParsed.data.is_default && typeof customers.clearDefaultAddress === 'function') {
          await customers.clearDefaultAddress(customer.customer_id);
        }
        const updated = await customers.updateAddress(idParsed.data.id, customer.customer_id, bodyParsed.data);
        if (!updated) throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Không tìm thấy địa chỉ.');
        return updated;
      });
    },

    // Xóa địa chỉ khỏi sổ địa chỉ.
    async deleteAddress(userId, addressId) {
      const idParsed = addressIdParamSchema.safeParse({ id: addressId });
      if (!idParsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'ID địa chỉ không hợp lệ.');
      const customer = await ensureCustomer(userId);
      const customers = customerRepository();
      const ok = await customers.deleteAddress(idParsed.data.id, customer.customer_id);
      if (!ok) throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Không tìm thấy địa chỉ.');
      return { success: true };
    },
  };
}
