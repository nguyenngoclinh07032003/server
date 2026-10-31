// Nhận trực tiếp dữ liệu từ FE (body, query, params) gán vào req.validated
// Không bắt lỗi khắt khe để nhường việc kiểm tra form cho Frontend xử lý.
export function validate(schemas) {
  return (req, _res, next) => {
    const validated = {};
    for (const source of ['body', 'query', 'params']) {
      // Ưu tiên parse nếu hợp lệ, nếu không hợp lệ hoặc không có schema thì nhận thẳng dữ liệu thô từ FE
      if (schemas && schemas[source] && typeof schemas[source].safeParse === 'function') {
        const result = schemas[source].safeParse(req[source]);
        validated[source] = result.success ? result.data : (req[source] || {});
      } else {
        validated[source] = req[source] || {};
      }
    }
    req.validated = validated;
    next();
  };
}
