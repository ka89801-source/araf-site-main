// Public customers use the guest order forms. Never look up a customer by phone here.
module.exports = (_req, res) => res.status(410).json({success:false,error:'أُوقف تسجيل الدخول القديم. يمكنك طلب الخدمة مباشرة.'});
