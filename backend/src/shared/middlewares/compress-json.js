import zlib from 'node:zlib';

// Nén phản hồi JSON (brotli hoặc gzip theo Accept-Encoding) bằng zlib có sẵn của Node, không thêm thư viện.
// JSON danh sách đơn / việc lặp nhiều khóa nên thường nhỏ đi 80-95% -> tải nhanh hơn trên 4G.
// Chỉ nén khi: phản hồi JSON có thân >= threshold byte, client chấp nhận br/gzip, chưa có Content-Encoding,
// không có Cache-Control: no-transform; bỏ qua HEAD, 204, 304. ETag do Express tính trên thân gốc (ETag yếu
// W/"..." dùng chung được cho bản nén) nên 304 vẫn hoạt động. App mobile (OkHttp / NSURLSession) và trình
// duyệt tự gửi Accept-Encoding và tự giải nén, không phải sửa app.

const DEFAULT_THRESHOLD = 1024;
const BROTLI_QUALITY = 5; // mức 4-5: nén gần bằng mức tối đa nhưng nhanh hơn nhiều lần

// Chọn kiểu nén client nhận được: ưu tiên br rồi gzip; "q=0" nghĩa là từ chối; "*" áp cho kiểu không nêu tên.
export function pickEncoding(header) {
  const q = new Map();
  for (const part of String(header ?? '').split(',')) {
    const [rawName, ...params] = part.split(';');
    const name = rawName.trim().toLowerCase();
    if (!name) continue;
    const qParam = params.map((p) => p.trim().toLowerCase()).find((p) => p.startsWith('q='));
    const value = qParam ? Number(qParam.slice(2)) : 1;
    q.set(name, Number.isFinite(value) ? value : 0);
  }
  const accepts = (name) => (q.has(name) ? q.get(name) : (q.get('*') ?? 0)) > 0;
  if (accepts('br')) return 'br';
  if (accepts('gzip')) return 'gzip';
  return null;
}

function compress(encoding, body, done) {
  if (encoding === 'br') {
    zlib.brotliCompress(body, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY,
        [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length,
      },
    }, done);
  } else {
    zlib.gzip(body, { level: 6 }, done);
  }
}

export function compressJson({ threshold = DEFAULT_THRESHOLD } = {}) {
  return (req, res, next) => {
    const originalEnd = res.end;
    res.end = function endWithCompression(chunk, encoding, callback) {
      if (typeof encoding === 'function') { callback = encoding; encoding = undefined; }
      const isJson = /^application\/json\b/i.test(String(res.getHeader('Content-Type') ?? ''));
      if (!isJson || res.headersSent || chunk == null || chunk.length === 0) {
        return originalEnd.call(res, chunk, encoding, callback);
      }
      // Thân có thể khác nhau theo Accept-Encoding -> báo cho cache / proxy.
      res.vary('Accept-Encoding');
      const status = res.statusCode;
      const chosen = req.method === 'HEAD' || status === 204 || status === 304 || status < 200
        || res.getHeader('Content-Encoding')
        || /\bno-transform\b/i.test(String(res.getHeader('Cache-Control') ?? ''))
        ? null : pickEncoding(req.headers['accept-encoding']);
      const body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), encoding || 'utf8');
      if (!chosen || body.length < threshold) return originalEnd.call(res, body, undefined, callback);

      compress(chosen, body, (err, out) => {
        // Lỗi nén (hiếm), header đã gửi, hoặc nén không nhỏ hơn: trả bản gốc, không làm hỏng phản hồi.
        if (err || res.headersSent || out.length >= body.length) {
          originalEnd.call(res, body, undefined, callback);
          return;
        }
        res.setHeader('Content-Encoding', chosen);
        res.setHeader('Content-Length', out.length);
        originalEnd.call(res, out, undefined, callback);
      });
      return res;
    };
    next();
  };
}
