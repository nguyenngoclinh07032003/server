// Trả phản hồi thành công theo hợp đồng API thống nhất.
export function success(res,{status=200,code='OK',message='Thành công.',data=null}={}) {
  return res.status(status).json({success:true,code,message,data});
}
