// Trả phản hồi thành công theo hợp đồng API thống nhất.
// Tham số thứ hai có giá trị mặc định: status 200, code 'OK', message 'Success.', data null.
export function success(res,{status=200,code='OK',message='Success.',data=null}={}) {
  return res.status(status).json({success:true,code,message,data});
}
