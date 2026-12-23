'use strict';
const {createHmac,createHash,randomUUID}=require('node:crypto');
const {waitUntil}=require('@vercel/functions');
const {Worker}=require('node:worker_threads');
const {buildNotice}=require('./intake-email.cjs');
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
function fields(kind,body){
  const support=kind==='support';
  const phone=field(support?body.phone:body.customer_phone,10);
  if(!/^05\d{8}$/.test(phone))throw new ClientError(400,'رقم الجوال غير صحيح.');
  const name=field(support?body.name:body.customer_name,120);
  if(support)return {name,phone,problem:field(body.problem,2000),status:'new'};
  const service=field(body.service_name,120);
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
function database(path,options={}){
  const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
  if(!process.env.SUPABASE_URL || !key)throw Error('configuration');
  return fetch(process.env.SUPABASE_URL.replace(/\/$/,'')+'/rest/v1/'+path,{
    ...options,redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json',...options.headers}
  });
}

// Read the API contract, never customer rows. Only the file capability is public.
let snapshot;
function capabilities(){
  const now=Date.now();
  if(snapshot && snapshot.until>now)return snapshot.pending;
  const pending=database('',{headers:{Accept:'application/openapi+json'}}).then(async response=>{
    if(!response.ok)throw Error('metadata');
    const {definitions,paths}=await response.json();
    if(!paths || !definitions?.service_requests?.properties)throw Error('metadata');
    const uploads=!!(paths['/rpc/aaraf_admit'] && paths['/rpc/aaraf_submit']);
    const profiles={};
    for(const table of ['service_requests','support_tickets']){
      profiles[table]=definitions[table]?.properties?.id?.format==='uuid';
    }
    return {uploads:uploads || (profiles.service_requests && !!process.env.RESEND_API_KEY),profiles};
  });
  snapshot={until:now+60000,pending};
  pending.catch(()=>{if(snapshot?.pending===pending)snapshot=undefined;});
  return pending;
}
async function rpc(name,params){
  const response=await database('rpc/'+name,{method:'POST',body:JSON.stringify(params)});
  if(!response.ok){
    const code=(await response.json().catch(()=>null))?.code;
    const category=response.status===404 && code==='PGRST202' ? 'rpc_missing' :
      [401,403].includes(response.status) ? 'access' :
      response.status>=500 ? 'provider' : 'database';
    throw Object.assign(Error('database'),{category});
  }
  const text=await response.text();
  return text?JSON.parse(text):null;
}
// Scheduled outbox retries load only the claimed record. Private files stay
// in the authenticated operations workflow when the intake RPCs are installed.
async function noticeRecord(job){
  const [table,columns]=job.kind==='service'
    ? ['service_requests','customer_name,customer_phone,service_type,service_name,price,payment_status,source,details,attachments']
    : ['support_tickets','name,phone,problem'];
  const result=await database(table+'?id=eq.'+encodeURIComponent(job.id)+'&select=id,'+columns+'&limit=1');
  if(!result.ok)throw Error('notice lookup');
  const [row]=await result.json();
  if(!row || String(row.id)!==String(job.id))throw Error('notice missing');
  return row;
}
async function notify(token=null,record=null){
  const job=await rpc('aaraf_claim_notice',{p_token:token});
  if(!job)return false;
  const sent=await sendNotice(job,record);
  await rpc('aaraf_finish_notice',{p_token:job.token,p_lease:job.lease,p_sent:sent});
  return true;
}
async function sendNotice(job,record,files=[]){
  let sent=false;
  try{
    if(!process.env.RESEND_API_KEY)throw Error('configuration');
    const recipients=[process.env.SUPPORT_EMAIL || 'ka89801@gmail.com'];
    if(job.kind==='service')recipients.push(process.env.PARTNER_EMAIL || 'bandaralbeshri@outlook.com');
    const message=buildNotice(job,record || await noticeRecord(job),files);
    const response=await fetch('https://api.resend.com/emails',{method:'POST',redirect:'error',signal:AbortSignal.timeout(files.length?12000:5500),
      headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':'aaraf-intake/'+job.token},
      body:JSON.stringify({from:'Araf <orders@araf.online>',to:[...new Set(recipients)],...message})});
    const receipt=response.ok && await response.json();
    sent=typeof receipt?.id==='string' && !!receipt.id.trim();
  }catch{/* Never log the message, attachments or provider response. */}
  if(!sent)console.warn('aaraf.notice.unsent');
  return sent;
}
// Compatibility with the original UUID tables when the intake RPCs have
// not been installed. Never switch write paths on a timeout or an ambiguous POST.
const traffic=new Map();
let missingUntil=0;
async function admit(actor){
  if(Date.now()>=missingUntil){
    try{
      if(!await rpc('aaraf_admit',{p_actor:actor}))throw new ClientError(429,'أعد المحاولة بعد دقيقة.');
      return false;
    }catch(error){
      if(error.category!=='rpc_missing')throw error;
      missingUntil=Date.now()+60000;
    }
  }
  const now=Date.now();
  if(traffic.size>=1000)for(const [key,item] of traffic)if(item.until<=now)traffic.delete(key);
  const item=traffic.get(actor);
  if(!item || item.until<=now){
    if(traffic.size>=5000)throw new ClientError(429,'أعد المحاولة بعد دقيقة.');
    traffic.set(actor,{until:now+60000,hits:1});
  }else if(++item.hits>3)throw new ClientError(429,'أعد المحاولة بعد دقيقة.');
  return true;
}

function orderId(kind,token){
  // The browser cannot select or probe existing operational record IDs.
  const bytes=createHmac('sha256',process.env.SUPABASE_SERVICE_ROLE_KEY)
    .update('aaraf-intake-v1/'+kind+'/'+token.toLowerCase()).digest().subarray(0,16);
  bytes[6]=(bytes[6]&15)|64;
  bytes[8]=(bytes[8]&63)|128;
  const h=bytes.toString('hex');
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}
async function saveDirect(kind,token,record,metadata){
  const table=kind==='service'?'service_requests':'support_tickets';
  const {profiles}=metadata;
  if(!profiles[table])throw Error('unsupported receipt column');
  const id=orderId(kind,token);
  const response=await database(table+'?select=id',{method:'POST',
    headers:{Prefer:'return=representation'},body:JSON.stringify({...record,id})});
  const data=await response.json();
  if(response.ok){
    if(!Array.isArray(data) || data.length!==1 || data[0].id!==id)throw Error('missing receipt');
    return {id,replayed:false};
  }
  if(response.status!==409 || data?.code!=='23505')throw Error('insert failed');
  // Check only this submission. Never update an order or reset its workflow on replay.
  const keys=kind==='service'?['customer_name','customer_phone','service_name','details','attachments']:['name','phone','problem'];
  const check=await database(table+'?id=eq.'+id+'&select=id,'+keys.join(',')+'&limit=1');
  if(!check.ok)throw Error('receipt lookup');
  const [row]=await check.json();
  if(row?.id!==id)throw Error('unrelated constraint');
  if(keys.some(k=>k==='attachments'
    ? JSON.stringify(row[k]??[])!==JSON.stringify(record[k])
    : row[k]!==record[k]))return {conflict:true};
  return {id,replayed:true};
}

const fileProblems={
  name:'اسم الملف طويل أو يحتوي على رموز غير مسموحة. اختصر الاسم وأعد اختياره.',
  size:'يتجاوز مجموع المرفقات ٢ ميغابايت. اختر نسخة أصغر.',
  format:'اختر ملف PDF أو DOCX أو صورة JPG أو PNG.',
  encrypted:'ملف PDF محمي بكلمة مرور. اختر نسخة غير محمية.',
  pages:'يتجاوز ملف PDF الحد المسموح وهو ٣٠٠ صفحة.',
  active:'يحتوي ملف PDF على إجراءات أو عناصر مضمنة غير مدعومة. اختر نسخة ثابتة.',
  linkedWord:'يحتوي مستند Word على ارتباطات خارجية. صدّره إلى PDF وأرفق النسخة الجديدة.',
  wordContent:'يحتوي مستند Word على عناصر غير مدعومة. صدّره إلى PDF وأرفق النسخة الجديدة.',
  imageType:'صيغة الصورة لا تطابق امتدادها أو أنها متعددة الإطارات. صدّرها بصيغة JPG أو PNG.',
  pixels:'دقة الصورة أكبر من ٢٥ مليون بكسل. اختر نسخة بأبعاد أصغر.',
  invalid:'تعذّرت قراءة محتوى الملف. أعد تصديره بصيغته الأصلية أو اختر نسخة أخرى.'
};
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
      worker.once('message',message=>{
        if(message.files)return finish(null,message.files);
        if(message.unavailable)return finish(Error('validator unavailable'));
        const reason=fileProblems[message.reason] || fileProblems.invalid;
        finish(new ClientError(422,'المرفق رقم '+message.index+' — '+reason));
      });
      worker.once('error',()=>finish(Error('validator')));
      worker.once('exit',()=>finish(Error('validator exit')));
    });
  }finally{validating--;}
}
function handler(kind){
  return async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    if(req.method==='OPTIONS')return res.status(204).end();
    if(kind==='service' && req.method==='GET' && req.query?.capabilities==='1'){
      try{
        const {uploads}=await capabilities();
        return res.status(200).json({attachments:uploads});
      }catch{return res.status(503).json({attachments:null});}
    }
    if(req.method!=='POST')return res.status(405).json({success:false,error:'طريقة غير مدعومة.'});
    const origin=req.headers.origin;
    if(origin && !['https://araf.online','https://www.araf.online','https://araf-site-main.vercel.app',
      process.env.VERCEL_URL && 'https://'+process.env.VERCEL_URL,process.env.VERCEL_BRANCH_URL && 'https://'+process.env.VERCEL_BRANCH_URL].includes(origin))
      return res.status(403).json({success:false,error:'تعذّر قبول الطلب من هذا الموقع.'});
    let stage='configuration';
    const started=performance.now(), measures=[];
    let previous=started;
    function mark(name){
      const now=performance.now();
      measures.push(name+';dur='+Math.round(now-previous));
      previous=now;
      res.setHeader('Server-Timing',measures.join(', '));
    }
    try{
      const body=req.body;
      if(!body || typeof body!=='object' || typeof body.submission_id!=='string' || !UUID.test(body.submission_id))
        throw new ClientError(400,'حدّث صفحة النموذج وأعد الإرسال.');
      const record=fields(kind,body), token=body.submission_id;
      if(!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY)throw Error('configuration');
      const actor=createHmac('sha256',process.env.SUPABASE_SERVICE_ROLE_KEY).update(String(req.headers['x-vercel-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim()).digest('hex');
      stage='admit';
      // Fetch only the public API contract in parallel with admission. No
      // file parsing or order write happens before the limiter has passed.
      const metadata=capabilities().catch(()=>null);
      const direct=await admit(actor);
      mark('admit');
      stage='files';
      const items=kind==='service'?(body.attachments??[]):[];
      if(direct && items?.length && !process.env.RESEND_API_KEY){
        throw new ClientError(503,'تعذّر استقبال المرفقات حاليًا. لم يُرسل الطلب، حاول مجددًا لاحقًا.');
      }
      const files=await readFiles(items);
      mark('files');
      if(kind==='service')record.attachments=files.map(f=>f.name);
      const fingerprint=direct?null:createHash('sha256').update(JSON.stringify([kind,record,files])).digest('hex');
      stage='save';
      const contract=direct?await metadata:null;
      if(direct && !contract)throw Error('metadata');
      mark('schema');
      const saved=direct?await saveDirect(kind,token,record,contract):await rpc('aaraf_submit',{p_token:token,p_kind:kind,p_fingerprint:fingerprint,p_fields:record,p_files:files});
      if(saved?.conflict)throw new ClientError(409,'تغيرت بيانات الطلب. افتح النموذج من جديد.');
      if(!saved?.id)throw Error('missing receipt');
      mark('save');
      let emailSent;
      const background=process.env.VERCEL==='1';
      if(direct){
        // A transport failure can happen after insertion. Reuse the same
        // provider key on file retries without ever overwriting the order.
        if(!saved.replayed || files.length){
          const delivery=sendNotice({kind,id:saved.id,token:saved.id},record,files);
          // Without a private file store the email is the only copy of the
          // bytes. In that case confirmation must still wait for acceptance.
          if(background && !files.length)waitUntil(delivery);
          else emailSent=await delivery;
        }
        if(files.length && !emailSent){
          return res.status(503).json({success:false,request:{id:saved.id},
            error:'حُفظ الطلب، ولم يتأكد إرسال المرفقات. أعد الإرسال بنفس البيانات والملفات لإكماله دون تكرار الطلب.'});
        }
      }else{
        const delivery=notify(token,record).catch(()=>console.warn('aaraf.notice.deferred'));
        if(background)waitUntil(delivery);
        else await delivery;
      }
      mark('notice');
      return res.status(200).json({success:true,request:{id:saved.id},replayed:saved.replayed===true,email_sent:emailSent});
    }catch(error){
      if(stage==='files')mark('validation');
      if(error instanceof ClientError)return res.status(error.status).json({success:false,error:error.message});
      const incident=randomUUID().slice(0,8);
      const category=error.category || (error.name==='TimeoutError'?'timeout':'unavailable');
      console.error('aaraf.intake.unavailable',{kind,incident,stage,category});
      if(process.env.VERCEL_ENV==='preview' && req.headers['x-aaraf-check']==='intake')
        res.setHeader('X-Aaraf-Intake',stage+'-'+category);
      const message=stage==='save' ? 'تعذّر تأكيد الحفظ. أعد الإرسال بنفس البيانات لتجنب التكرار.' :
        'تعذّر استلام الطلب حاليًا. بياناتك باقية في النموذج، حاول مرة أخرى.';
      return res.status(503).json({success:false,error:message+' (مرجع '+incident+')'});
    }
  };
}
module.exports={handler,notify};
