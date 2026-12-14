'use strict';
const {createHmac,createHash,randomUUID}=require('node:crypto');
const {Worker}=require('node:worker_threads');
const prices=require('../service-prices.js');
const UUID=/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const caseServices=new Set(['قضية نفقة','قضية حضانة','قضية زيارة أبناء','قضية عمالية','مطالبة مالية حتى 100 ألف','طلب خلع','قضية فسخ نكاح','مطالبة بأضرار مركبة']);
class ClientError extends Error {
  constructor(status,message){super(message);this.status=status;}
}
function field(value,max,optional=false){
  if(optional && value==null)return '';
  if(typeof value!=='string' || value.length>max || (!optional && !value.trim()))throw new ClientError(400,'تحقق من الحقول المطلوبة وطول النص.');
  return value.trim();
}
function businessRequest(body,name,phone,service){
  const organization=field(body.organization,160);
  const activity=field(body.activity,120,true);
  const email=field(body.email,254,true);
  const notes=field(body.notes,1500,true);
  if(!/\p{L}/u.test(name) || !/[\p{L}\p{N}]/u.test(organization) ||
      [name,organization,activity,email].some(value=>/[\p{Cc}\u2028\u2029]/u.test(value)) || notes.includes('\0'))
    throw new ClientError(400,'تحقق من اسم مقدم الطلب وبيانات المنشأة.');
  if(email && (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email) ||
      email.startsWith('.') || email.includes('..') || email.includes('.@') ||
      email.split('@')[1].split('.').some(part=>part.startsWith('-') || part.endsWith('-') || part.length>63)))
    throw new ClientError(400,'تحقق من البريد الإلكتروني.');
  if(body.attachments!=null && (!Array.isArray(body.attachments) || body.attachments.length))
    throw new ClientError(400,'طلب الاشتراك لا يقبل مرفقات.');
  // Only the server sets the monthly price and the offer recorded for staff.
  const monthlyPrice=500, months=3;
  const details=[
    'اسم المنشأة: '+organization,
    'مدة العقد: '+months+' أشهر، '+monthlyPrice+' ريال شهريًا، الإجمالي '+(monthlyPrice*months)+' ريال.',
    'شهريًا: ثلاث استشارات، مراجعة عقدين أو وثيقتين قانونيتين، ودراسة المخالفات الحكومية وإعداد اعتراضين كحد أقصى.',
    'التواصل مع العملاء المتعثرين وإعداد المطالبات المالية والخطابات والإنذارات من خلال محامي المنشأة.',
    'أولوية تنفيذ الطلبات القانونية وخصم 15% على الخدمات القانونية الإضافية.',
    'قبل التعاقد والدفع: اعتماد الحد الشهري للمطالبات والتواصل، وتوضيح المدة والإجمالي وشروط الإنهاء والحد المعتمد للعميل.',
    activity && 'النشاط التجاري: '+activity,
    email && 'البريد الإلكتروني: '+email,
    notes && 'ملاحظات واحتياجات قانونية: '+notes
  ].filter(Boolean).join('\n');
  return {customer_name:name,customer_phone:phone,service_name:service,service_type:service,
    price:monthlyPrice,details,source:'home_business_subscription',payment_status:'manual_pending',
    status:'new',priority:'normal'};
}
function fields(kind,body){
  const support=kind==='support';
  const phone=field(support?body.phone:body.customer_phone,10);
  if(!/^05\d{8}$/.test(phone))throw new ClientError(400,'رقم الجوال غير صحيح.');
  const name=field(support?body.name:body.customer_name,120);
  if(support)return {name,phone,problem:field(body.problem,2000),status:'new'};
  const service=field(body.service_name,120);
  if(service==='طلب اشتراك أعراف للأعمال')return businessRequest(body,name,phone,service);
  if(service==='لدي مشكلة قانونية'){
    return {customer_name:name,customer_phone:phone,service_name:service,service_type:service,
      price:null,details:field(body.details,3000),source:'legal_problem',
      payment_status:'pending_quote',status:'new',priority:'normal'};
  }
  if(!Object.hasOwn(prices,service))throw new ClientError(400,'الخدمة غير موجودة.');
  const custom=service==='طلب قضية غير موجودة'?'custom_case':service==='طلب خدمة غير موجودة'?'custom_service':null;
  const isCase=custom==='custom_case' || caseServices.has(service);
  return {customer_name:name,customer_phone:phone,service_name:service,service_type:isCase?'التوكيل في القضايا':(custom?'الخدمات المباشرة':service),
    price:prices[service],details:field(body.details,3000,true),source:custom || (isCase?'cases':'direct_services'),
    payment_status:custom?'pending_quote':'manual_pending',status:'new',priority:'normal'};
}
async function rpc(name,params){
  const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
  if(!process.env.SUPABASE_URL || !key)throw Error('configuration');
  const response=await fetch(process.env.SUPABASE_URL.replace(/\/$/,'')+'/rest/v1/rpc/'+name,{
    method:'POST',signal:AbortSignal.timeout(10000),headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify(params)});
  if(!response.ok)throw Error('database');
  const text=await response.text();
  return text?JSON.parse(text):null;
}
async function notify(token=null){
  const job=await rpc('aaraf_claim_notice',{p_token:token});
  if(!job)return false;
  let sent=false;
  try{
    if(!process.env.RESEND_API_KEY)throw Error('configuration');
    const recipients=[process.env.SUPPORT_EMAIL || 'ka89801@gmail.com'];
    if(job.kind==='service')recipients.push(process.env.PARTNER_EMAIL || 'bandaralbeshri@outlook.com');
    const response=await fetch('https://api.resend.com/emails',{method:'POST',signal:AbortSignal.timeout(4000),
      headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':'aaraf-intake/'+job.token},
      body:JSON.stringify({from:'Araf <orders@araf.online>',to:[...new Set(recipients)],
        subject:job.kind==='service'?'طلب خدمة جديد في أعراف':'تذكرة دعم جديدة في أعراف',
        text:'تم التسجيل برقم '+job.id+'. راجع السجل في نظام العمليات المخول.'})});
    sent=response.ok;
  }catch{/* The leased outbox row survives process or transport failure. */}
  if(!sent)console.warn('aaraf.notice.pending');
  await rpc('aaraf_finish_notice',{p_token:job.token,p_lease:job.lease,p_sent:sent});
  return true;
}
let validating=0;
async function readFiles(items){
  if(!Array.isArray(items) || items.length>3)throw new ClientError(400,'الحد الأقصى ثلاثة مرفقات.');
  if(!items.length)return [];
  if(validating>=2)throw new ClientError(429,'تجري معالجة مرفقات أخرى. أعد المحاولة.');
  validating++;
  try {
    return await new Promise((resolve,reject)=>{
      const worker=new Worker(require.resolve('./attachments.cjs'),{workerData:items,resourceLimits:{maxOldGenerationSizeMb:96}});
      const timer=setTimeout(()=>finish(new ClientError(422,'تعذّر فحص المرفقات ضمن المهلة.')),7000);
      let done=false;
      function finish(err,result){
        if(done)return;done=true;clearTimeout(timer);void worker.terminate().catch(()=>{});
        if(err)reject(err);else resolve(result);
      }
      worker.once('message',message=>message.files?finish(null,message.files):finish(new ClientError(422,'تعذّر قبول الملف. يُقبل PDF وDOCX وJPG وPNG دون محتوى نشط، حتى ٢ ميغابايت بالمجموع.')));
      worker.once('error',()=>finish(Error('validator')));
      worker.once('exit',()=>finish(Error('validator exit')));
    });
  }finally{validating--;}
}
function handler(kind){
  return async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    if(req.method==='OPTIONS')return res.status(204).end();
    if(req.method!=='POST')return res.status(405).json({success:false,error:'طريقة غير مدعومة.'});
    const origin=req.headers.origin;
    if(origin && !['https://araf.online','https://www.araf.online','https://araf-site-main.vercel.app',
      process.env.VERCEL_URL && 'https://'+process.env.VERCEL_URL,process.env.VERCEL_BRANCH_URL && 'https://'+process.env.VERCEL_BRANCH_URL].includes(origin))
      return res.status(403).json({success:false,error:'تعذّر قبول الطلب من هذا الموقع.'});
    try{
      const body=req.body;
      if(!body || typeof body!=='object' || typeof body.submission_id!=='string' || !UUID.test(body.submission_id))
        throw new ClientError(400,'حدّث صفحة النموذج وأعد الإرسال.');
      const record=fields(kind,body), token=body.submission_id;
      const actor=createHmac('sha256',process.env.SUPABASE_SERVICE_ROLE_KEY).update(String(req.headers['x-vercel-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim()).digest('hex');
      if(!await rpc('aaraf_admit',{p_actor:actor}))throw new ClientError(429,'أعد المحاولة بعد دقيقة.');
      const files=await readFiles(kind==='service'?(body.attachments??[]):[]);
      if(kind==='service')record.attachments=files.map(f=>f.name);
      const fingerprint=createHash('sha256').update(JSON.stringify([kind,record,files])).digest('hex');
      const saved=await rpc('aaraf_submit',{p_token:token,p_kind:kind,p_fingerprint:fingerprint,p_fields:record,p_files:files});
      if(saved?.conflict)throw new ClientError(409,'تغيرت بيانات الطلب. افتح النموذج من جديد.');
      if(!saved?.id)throw Error('missing receipt');
      try{await notify(token);}catch{console.warn('aaraf.notice.deferred');}
      return res.status(200).json({success:true,request:{id:saved.id},replayed:saved.replayed===true});
    }catch(error){
      if(error instanceof ClientError)return res.status(error.status).json({success:false,error:error.message});
      console.error('aaraf.intake.unavailable',{kind,incident:randomUUID()});
      return res.status(503).json({success:false,error:'تعذر تأكيد الحفظ. احتفظ بالنموذج وأعد المحاولة بنفس البيانات.'});
    }
  };
}
module.exports={handler,notify};
