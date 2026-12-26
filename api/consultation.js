// Retired subscription form. The active guest forms use create-service-request.
module.exports = (_req, res) => res.status(410).json({success:false,error:'انتقل إلى صفحة الخدمات لتقديم طلبك.'});
