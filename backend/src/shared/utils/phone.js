// SĐT Việt Nam lưu dạng 0xxxxxxxxx; tìm khách theo cả dạng 0… và +84… (văn phòng / khách có thể nhập kiểu nào cũng được).
export function phoneVariants(phone) {
  const value = String(phone ?? '').trim();
  const local = value.startsWith('+84') ? `0${value.slice(3)}` : value;
  return local.startsWith('0') ? [local, `+84${local.slice(1)}`] : [local];
}
