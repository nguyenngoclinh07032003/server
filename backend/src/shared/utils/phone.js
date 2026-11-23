// SĐT Việt Nam lưu dạng 0xxxxxxxxx; tìm khách theo cả dạng 0… và +84… (văn phòng / khách có thể nhập kiểu nào cũng được).
export function phoneVariants(phone) {
  // value: SĐT dạng chuỗi, bỏ khoảng trắng 2 đầu; null/undefined thành chuỗi rỗng.
  const value = String(phone ?? '').trim();
  // local: nếu bắt đầu bằng "+84" thì đổi về dạng "0..." (vd. +84912... -> 0912...).
  const local = value.startsWith('+84') ? `0${value.slice(3)}` : value;
  // Dạng "0..." -> trả cả 2 cách viết [0912..., +84912...]; dạng khác -> chỉ trả chính nó.
  return local.startsWith('0') ? [local, `+84${local.slice(1)}`] : [local];
}
