// pino-pretty: thư viện in log JSON của pino thành dòng chữ có màu, dễ đọc khi lập trình (môi trường dev).
import pretty from 'pino-pretty';

/**
 * Định dạng log cho môi trường DEV (LOG_PRETTY=true).
 *
 * QUAN TRỌNG - vì sao truyền pino-pretty dưới dạng STREAM chứ không dùng
 * `transport: { target: 'pino-pretty' }`:
 *
 * `transport` chạy ở worker thread và chuyển options qua structuredClone. Hàm không clone
 * được, nên `messageFormat` bên dưới sẽ làm sập lúc khởi động với
 *   DOMException [DataCloneError]: (log, messageKey) => {...} could not be cloned
 * Stream giữ việc định dạng ở main thread - chấp nhận được vì chỉ chạy ở dev; production
 * ghi JSON thô, không có pretty stream.
 */

// Các chuỗi '\x1b[...m' là mã màu ANSI: ký tự điều khiển mà terminal hiểu là "đổi màu / in đậm".
// RESET: trả mọi màu và kiểu chữ về mặc định.
const RESET = '\x1b[0m';

/**
 * BOLD_ON / DIM_ON / WEIGHT_OFF thay cho BOLD + RESET: `\x1b[0m` reset luôn cả màu chữ,
 * nên đóng đoạn in đậm bằng nó sẽ làm phần còn lại của dòng mất màu. `\x1b[22m` chỉ tắt
 * đậm/mờ, màu bên dưới vẫn giữ.
 */
// BOLD_ON: bật chữ đậm.
const BOLD_ON = '\x1b[1m';
// DIM_ON: bật chữ mờ.
const DIM_ON = '\x1b[2m';
// WEIGHT_OFF: tắt đậm/mờ nhưng giữ nguyên màu chữ.
const WEIGHT_OFF = '\x1b[22m';

/**
 * Màu THÂN DÒNG theo level. info để trống (màu mặc định của terminal): ở dòng INFO thứ
 * cần thấy là [TAG] nào, nên thân dòng trung tính để màu của tag nói lên ý nghĩa. debug
 * mờ để các bước trung gian lùi ra sau.
 *
 * warn / error / fatal tô cả dòng và tắt màu tag: khi có sự cố, mức độ nghiêm trọng quan
 * trọng hơn loại sự kiện, một màu nổi bật tốt hơn hai màu tranh nhau.
 */
const LEVEL_COLOR = {
  // fatal: chữ trắng trên nền đỏ (lỗi nghiêm trọng làm dừng server).
  fatal: '\x1b[97m\x1b[41m',
  // error: chữ đỏ.
  error: '\x1b[31m',
  // warn: chữ vàng.
  warn: '\x1b[33m',
  // info: không tô màu (màu mặc định của terminal).
  info: '',
  // debug / trace: chữ xám để lùi ra sau.
  debug: '\x1b[90m',
  trace: '\x1b[90m',
};

/** Các level mà màu level chiếm cả dòng; màu tag bị bỏ. */
const SEVERE_LEVELS = new Set(['warn', 'error', 'fatal']);

/**
 * Level dạng số của pino. Tham số thứ ba pino-pretty truyền vào messageFormat là chuỗi
 * "levelLabel" (TÊN KEY, không phải level), nên nguồn đáng tin duy nhất là `log.level`.
 */
// Bảng đổi số level của pino sang tên: 10 = trace ... 60 = fatal.
const LEVEL_NAME = { 10: 'trace', 20: 'debug', 30: 'info', 40: 'warn', 50: 'error', 60: 'fatal' };

/**
 * Màu theo [TAG], dùng trên dòng info / debug. Chọn theo mức cần chú ý:
 *   AUTH         tím sáng   - audit trail, phải nổi bật
 *   OPERATION    xanh lá    - dữ liệu thay đổi thành công
 *   TRANSACTION  cyan       - hạ tầng database
 *   DATABASE     xanh dương sáng
 *   PERFORMANCE  vàng       - cảnh báo đang chờ xảy ra
 *   CACHE / STEP xám mờ     - nhiều nhất, giá trị mỗi dòng thấp nhất
 *   HTTP         đỏ sáng    - error-handler, phản hồi lỗi HTTP
 *   DB           xanh dương - error-handler, lỗi ràng buộc PostgreSQL / Sequelize
 *
 * HTTP/DB hiện chỉ ghi ở warn/error (màu level đã thắng) nhưng vẫn đăng ký ở đây: tag
 * chưa đăng ký không bao giờ được tô màu (xem paintTag).
 */
const TAG_COLOR = {
  // Mỗi dòng: tên tag -> mã màu ANSI (ý nghĩa từng màu xem chú thích ngay phía trên).
  AUTH: '\x1b[95m',
  OPERATION: '\x1b[32m',
  TRANSACTION: '\x1b[36m',
  DATABASE: '\x1b[94m',
  PERFORMANCE: '\x1b[33m',
  CACHE: '\x1b[90m',
  STEP: '\x1b[90m',
  HTTP: '\x1b[91m',
  DB: '\x1b[34m',
};

/** Màu động từ HTTP trên dòng truy cập. */
const METHOD_COLOR = {
  // GET (đọc dữ liệu): cyan.
  GET: '\x1b[36m',
  // POST (tạo mới): xanh lá.
  POST: '\x1b[32m',
  // PUT / PATCH (sửa): vàng.
  PUT: '\x1b[33m',
  PATCH: '\x1b[33m',
  // DELETE (xóa): đỏ.
  DELETE: '\x1b[31m',
};

// statusColor: màu mã trạng thái HTTP — 5xx đỏ, 4xx vàng, còn lại (2xx/3xx) xanh lá.
const statusColor = (code) => (code >= 500 ? '\x1b[31m' : code >= 400 ? '\x1b[33m' : '\x1b[32m');
// pad: thêm khoảng trắng bên phải cho đủ độ rộng `width`, giúp các cột thẳng hàng.
const pad = (value, width) => String(value).padEnd(width);

/** Độ rộng cột. Đổi một chỗ ở đây là mọi dòng vẫn thẳng hàng. */
// Cột level (INFO, ERROR...): 5 ký tự.
const LEVEL_WIDTH = 5;
// Cột tên module (vd. SessionService): 16 ký tự.
const CONTEXT_WIDTH = 16;
// Cột phương thức HTTP (GET, POST...): 6 ký tự.
const METHOD_WIDTH = 6;
// Cột đường dẫn URL: 34 ký tự.
const URL_WIDTH = 34;
// Cột thời gian xử lý (vd. 161.9ms): 9 ký tự.
const DURATION_WIDTH = 9;

/**
 * Các trường messageFormat đã dùng. Phải nằm trong `ignore`, nếu không pino-pretty in
 * chúng lần nữa thành một khối JSON cuối dòng - đúng thứ định dạng này muốn loại bỏ.
 * Dữ liệu phụ nằm gọn dưới một key `meta`: dòng pretty sạch, JSON production vẫn đủ.
 */
const CONSUMED_FIELDS = [
  // Danh sách tên trường; .join(',') bên dưới ghép thành chuỗi "pid,hostname,..." vì pino-pretty nhận ignore dạng chuỗi.
  'pid', 'hostname', 'name', 'context', 'requestId', 'userId',
  'method', 'url', 'statusCode', 'durationMs', 'tag', 'meta',
].join(',');

// asString: giá trị là chuỗi thì giữ, không thì trả chuỗi rỗng (tránh lỗi khi gọi .length, .slice).
const asString = (value) => (typeof value === 'string' ? value : '');
// asNumber: giá trị là số thì giữ, không thì undefined.
const asNumber = (value) => (typeof value === 'number' ? value : undefined);

/**
 * Bọc `text` bằng `color` rồi khôi phục `back` (màu của dòng) thay vì reset. Đây là mẹo
 * để trộn màu theo dòng với màu theo trường: `\x1b[0m` sau một đoạn có màu sẽ xóa luôn
 * màu dòng, phần sau đoạn đó thành trắng mặc định.
 */
const paint = (text, color, back) =>
  // Không có màu -> trả nguyên text; có màu -> tô màu text rồi bật lại màu dòng (hoặc RESET nếu dòng không màu).
  color.length > 0 ? `${color}${text}${back.length > 0 ? back : RESET}` : text;

/**
 * Tô màu `[TAG]` đầu message, phần còn lại giữ màu dòng. Dựa vào TRƯỜNG `tag`, không
 * đoán từ nội dung: một message tình cờ bắt đầu bằng '[' (lỗi chứa '[object Object]',
 * đoạn SQL) không được nhầm là sự kiện có tag.
 */
function paintTag(message, tag, tagColor, back) {
  // Dòng log không có tag, hoặc message không bắt đầu bằng "[" -> giữ nguyên.
  if (tag.length === 0 || !message.startsWith('[')) return message;
  // end: vị trí dấu "]" đóng tag.
  const end = message.indexOf(']');
  // Không có "]" -> không phải dạng [TAG], giữ nguyên.
  if (end === -1) return message;
  // head: phần "[TAG]" được in đậm và tô màu của tag.
  const head = paint(`${BOLD_ON}${message.slice(0, end + 1)}${WEIGHT_OFF}`, tagColor, back);
  // Ghép phần tag đã tô màu với phần còn lại của message.
  return `${head}${message.slice(end + 1)}`;
}

/**
 * Mỗi sự kiện một dòng, theo cột cố định:
 *
 *   02:13:13.371 DEBUG SessionService  [STEP] verify-password                     b3b2a961
 *   02:13:13.527 INFO  SessionService  [AUTH] LOGIN_SUCCESS | User: 12            b3b2a961
 *   02:13:13.529 INFO  HTTP            POST  /api/v1/auth/login        200 161.9ms b3b2a961 user=12
 *
 * requestId cắt còn 8 ký tự: UUID đầy đủ 36 ký tự lấn át cả dòng; 8 ký tự hex vẫn đủ để
 * grep một request trong phiên dev, giá trị đầy đủ vẫn nằm trong JSON production.
 */
function formatMessage(log, messageKey) {
  const levelName = LEVEL_NAME[asNumber(log.level) ?? 30] ?? 'info';
  const back = LEVEL_COLOR[levelName] ?? '';
  const severe = SEVERE_LEVELS.has(levelName);

  const requestId = asString(log.requestId);
  const shortId = requestId.length > 0 ? `${DIM_ON}${requestId.slice(0, 8)}${WEIGHT_OFF}` : '';

  const method = asString(log.method);
  const url = asString(log.url);

  // Dòng truy cập HTTP có bố cục riêng: chính các cột là nội dung.
  if (method.length > 0 && url.length > 0) {
    const status = asNumber(log.statusCode) ?? 0;
    const duration = asNumber(log.durationMs);
    const userId = log.userId;

    const verb = `${BOLD_ON}${pad(method, METHOD_WIDTH)}${WEIGHT_OFF}`;
    const code = `${BOLD_ON}${status}${WEIGHT_OFF}`;

    const line =
      `${paint(pad('HTTP', CONTEXT_WIDTH), severe ? '' : '\x1b[36m', back)}` +
      `${paint(verb, severe ? '' : (METHOD_COLOR[method] ?? ''), back)}` +
      `${pad(url, URL_WIDTH)}` +
      `${paint(code, statusColor(status), back)} ` +
      `${pad(duration === undefined ? '' : `${duration.toFixed(1)}ms`, DURATION_WIDTH)}` +
      `${shortId}` +
      `${userId === undefined || userId === null ? '' : ` ${DIM_ON}user=${userId}${WEIGHT_OFF}`}`;

    return `${back}${line}${RESET}`;
  }

  const context = asString(log.context);
  const tag = asString(log.tag);
  const label = paint(pad(context, CONTEXT_WIDTH), severe ? '' : '\x1b[36m', back);
  const message = paintTag(asString(log[messageKey]), tag, severe ? '' : (TAG_COLOR[tag] ?? ''), back);

  const line = `${label}${message}${shortId.length > 0 ? ` ${shortId}` : ''}`;
  return `${back}${line}${RESET}`;
}

/** @param {{ destination?: number | NodeJS.WritableStream }} [options] */
export function buildPrettyStream({ destination = 1 } = {}) {
  return pretty({
    colorize: true,
    translateTime: 'SYS:HH:MM:ss.l',
    ignore: CONSUMED_FIELDS,
    singleLine: true,
    // Ghi đồng bộ: dòng FATAL trước process.exit(1) không bị mất trong buffer.
    sync: true,
    destination,
    customPrettifiers: {
      /**
       * Nhãn level dài khác nhau (INFO / ERROR) làm lệch các cột phía sau; pad để thẳng.
       * INFO dùng xanh lá ở đây dù thân dòng trung tính: nhãn là chỗ duy nhất level
       * vẫn cần nhìn thấy ngay.
       */
      level: (_value, _key, _log, extras) => {
        const label = String(extras.label).toLowerCase();
        const color = LEVEL_COLOR[label];
        const shown = color === undefined || color.length === 0 ? '\x1b[32m' : color;
        return `${shown}${pad(label.toUpperCase(), LEVEL_WIDTH)}${RESET}`;
      },
    },
    messageFormat: formatMessage,
  });
}
