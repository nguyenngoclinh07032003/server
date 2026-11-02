import { asyncHandler } from '../utils/async-handler.js';
import { success } from '../utils/response.js';

// Controller xử lý các yêu cầu của khách hàng về địa chỉ sửa chữa
export function createCustomerController(service) {
  return {
    getProfile: asyncHandler(async (req, res) => {
      const result = await service.getCustomerProfile(req.auth.account.user_id);
      return success(res, {
        code: 'CUSTOMER_PROFILE',
        data: { customer: result },
      });
    }),

    listAddresses: asyncHandler(async (req, res) => {
      const result = await service.listAddresses(req.auth.account.user_id);
      return success(res, {
        code: 'ADDRESS_LIST',
        data: { items: result },
      });
    }),

    addAddress: asyncHandler(async (req, res) => {
      const result = await service.addAddress(req.auth.account.user_id, req.body);
      return success(res, {
        status: 201,
        code: 'ADDRESS_CREATED',
        message: 'Thêm địa chỉ thành công.',
        data: { address: result },
      });
    }),

    updateAddress: asyncHandler(async (req, res) => {
      const result = await service.updateAddress(req.auth.account.user_id, req.params.id, req.body);
      return success(res, {
        code: 'ADDRESS_UPDATED',
        message: 'Cập nhật địa chỉ thành công.',
        data: { address: result },
      });
    }),

    deleteAddress: asyncHandler(async (req, res) => {
      await service.deleteAddress(req.auth.account.user_id, req.params.id);
      return success(res, {
        code: 'ADDRESS_DELETED',
        message: 'Xóa địa chỉ thành công.',
      });
    }),
  };
}
