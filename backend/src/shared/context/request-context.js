import { AsyncLocalStorage } from 'node:async_hooks';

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
export const RequestContextStore = Object.freeze({
  /** @template T @param {RequestContext} context @param {() => T} callback @returns {T} */
  run: (context, callback) => storage.run(context, callback),

  /** @returns {RequestContext | undefined} */
  get: () => storage.getStore(),

  /** Gọi bởi authenticate sau khi token hợp lệ. */
  setUser: (userId) => {
    const context = storage.getStore();
    if (context) context.userId = userId;
  },
});
