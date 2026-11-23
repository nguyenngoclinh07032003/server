// AsyncLocalStorage của Node: "ngăn chứa" dữ liệu riêng cho từng request, đọc được ở bất kỳ hàm nào
// trong cùng request mà không phải truyền tham số qua từng tầng.
import { AsyncLocalStorage } from 'node:async_hooks';

// storage: ngăn chứa dùng chung cho cả backend; mỗi request có một bản dữ liệu riêng bên trong.
const storage = new AsyncLocalStorage();

/**
 * Ngữ cảnh theo từng request, dựa trên AsyncLocalStorage của Node.
 *
 * Nằm riêng một thư mục thay vì trong logger vì hai tầng độc lập cùng đọc nó: logger
 * (requestId, userId cho mỗi dòng log) và middleware authenticate (ghi userId sau khi
 * xác thực Bearer). Không tầng nào phải phụ thuộc tầng kia.
 *
 * @typedef {{ requestId: string, userId?: number | string }} RequestContext
 */
// Object.freeze: khóa object lại để không nơi nào ghi đè được các hàm run/get/setUser.
export const RequestContextStore = Object.freeze({
  // run: chạy callback bên trong ngữ cảnh `context` (middleware request-context gọi cho mỗi request).
  /** @template T @param {RequestContext} context @param {() => T} callback @returns {T} */
  run: (context, callback) => storage.run(context, callback),

  // get: đọc ngữ cảnh của request hiện tại (undefined nếu đang chạy ngoài request, vd. lúc khởi động).
  /** @returns {RequestContext | undefined} */
  get: () => storage.getStore(),

  // setUser: gắn user_id người đang đăng nhập vào ngữ cảnh để dòng log sau đó có userId.
  /** Gọi bởi authenticate sau khi token hợp lệ. */
  setUser: (userId) => {
    // context: ngữ cảnh của request hiện tại.
    const context = storage.getStore();
    // Chỉ gán khi đang ở trong một request (tránh lỗi khi gọi ngoài request).
    if (context) context.userId = userId;
  },
});
