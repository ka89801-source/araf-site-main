'use strict';
const titles = {
  direct_services:'طلب خدمة مباشر جديد',
  cases:'طلب توكيل في قضية جديد',
  custom_case:'طلب توكيل في قضية غير موجودة',
  custom_service:'طلب خدمة قانونية غير موجودة',
  legal_problem:'طلب جديد — لدي مشكلة قانونية'
};
const entities={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,c=>entities[c]);

function buildNotice(job,record,files=[]){
  const service=job.kind==='service';
  const title=service
    ? (Object.hasOwn(titles,record.source)?titles[record.source]:'طلب خدمة جديد')
    : 'تذكرة دعم فني جديدة';
  const subject=service && ['direct_services','cases'].includes(record.source)
    ? title+' - '+record.service_name : title;
  const rows=service ? [
    ['اسم العميل',record.customer_name],['رقم الجوال',record.customer_phone],
    ['نوع الخدمة',record.service_type],['اسم الخدمة',record.service_name],
    ['السعر',record.price>0?record.price+' ريال':'يحدد بعد مراجعة الطلب'],
    ['حالة الدفع',record.payment_status],['المصدر',record.source]
  ] : [['الاسم',record.name],['رقم الجوال',record.phone]];
  const details=service?record.details:record.problem;
  const names=Array.isArray(record.attachments)?record.attachments:[];
  const label=files.length?'المرفقات':'المرفقات المحفوظة في نظام الطلبات';
  const html=`<div dir="rtl" lang="ar" style="font-family:Arial,Tahoma,sans-serif;line-height:1.9;color:#1B2B36;text-align:right">
    <h2 style="color:#1B3A4B">${escapeHtml(title)} من منصة أعراف</h2>
    ${rows.map(([key,value])=>`<p><strong>${key}:</strong> ${escapeHtml(value)}</p>`).join('\n')}
    <hr style="border:none;border-top:1px solid #E5E7EB;margin:18px 0">
    <p><strong>${service?'تفاصيل الطلب':'وصف المشكلة'}:</strong></p>
    <div style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:10px;padding:12px;white-space:pre-wrap;overflow-wrap:anywhere">${escapeHtml(details||'لم تُضف تفاصيل')}</div>
    ${names.length?`<p><strong>${label}:</strong><br>${names.map(escapeHtml).join('<br>')}</p>`:''}
    <p style="margin-top:18px;color:#6B7280;font-size:13px">رقم السجل: <span dir="ltr">${escapeHtml(job.id)}</span></p>
  </div>`;
  const message={subject,html};
  if(files.length)message.attachments=files.map(f=>({filename:f.name,content:f.data}));
  return message;
}
module.exports={buildNotice};
