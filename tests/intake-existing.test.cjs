'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');

function setup(t,mode='missing'){
  const path=require.resolve('../lib/intake.cjs');
  delete require.cache[path];
  const {handler}=require(path);
  const vars={SUPABASE_URL:'https://db.test',SUPABASE_SERVICE_ROLE_KEY:'local-test',RESEND_API_KEY:'local-notice'};
  for(const [k,v] of Object.entries(vars)){
    const orig=process.env[k];process.env[k]=v;
    t.after(()=>{if(orig===undefined)delete process.env[k];else process.env[k]=orig;});
  }
  const rows=new Map(),posts=[],notices=[],keys=[];
  const model={properties:{id:{format:'uuid'}}};
  t.mock.method(global,'fetch',async (url,o)=>{
    const u=new URL(url);
    if(u.host==='api.resend.com'){
      notices.push(JSON.parse(o.body));keys.push(o.headers['Idempotency-Key']);
      if(mode==='uncertain' && notices.length===1)return Response.json({});
      if(mode==='offline')throw Error('offline');
      return Response.json({id:'mail-ok'});
    }
    assert.equal(u.host,'db.test');
    if(u.pathname==='/rest/v1/')return Response.json({paths:{},definitions:{service_requests:model,support_tickets:model}});
    if(u.pathname.endsWith('/aaraf_admit')){
      if(mode==='denied')return Response.json(false);
      if(mode==='busy')return Response.json({code:'PGRST202'},{status:503});
      if(mode==='timeout')throw new Error('offline');
      return Response.json({code:'PGRST202'},{status:404});
    }
    assert.match(u.pathname,/^\/rest\/v1\/(service_requests|support_tickets)$/);
    if(o.method==='POST'){
      const row=JSON.parse(o.body);
      posts.push([u.pathname,row]);
      assert.equal(o.headers.Prefer,'return=representation');
      assert.equal(u.search,'?select=id');
      if(mode==='no-id')return Response.json([{}],{status:201});
      if(rows.has(row.id))return Response.json({code:'23505'},{status:409});
      rows.set(row.id,row);
      return Response.json([{id:row.id}],{status:201});
    }
    const id=u.searchParams.get('id').slice(3);
    assert.ok(rows.has(id));
    return Response.json([rows.get(id)]);
  });
  const order={customer_name:'تجربة',customer_phone:'0500000000',service_name:'لدي مشكلة قانونية',
    details:'اختبار محلي فقط',submission_id:randomUUID()};
  async function send(body=order,kind='service',address=randomUUID()){
    const res={setHeader(){},status(code){this.code=code;return this;},json(data){this.data=data;}};
    await handler(kind)({method:'POST',body,headers:{},socket:{remoteAddress:address}},res);
    return res;
  }
  return {send,rows,notices,order,posts,handler,keys};
}

test('existing queue confirms only a persisted UUID, concurrent replay cannot replace an order',async t=>{
  const {send,rows,notices,order,posts}=setup(t);
  const [one,two]=await Promise.all([send(),send()]);
  assert.equal(one.code,200);assert.equal(two.code,200);
  assert.notEqual(one.data.replayed,two.data.replayed);
  assert.equal(one.data.request.id,two.data.request.id);
  assert.notEqual(one.data.request.id,order.submission_id);
  assert.equal(rows.size,1);
  assert.equal(posts[0][0],'/rest/v1/service_requests');
  const record=rows.get(one.data.request.id);
  assert.equal(record.price,null);assert.equal(record.source,'legal_problem');
  record.status='assigned';
  assert.equal((await send({...order,details:'آخر'})).code,409);
  assert.equal(record.status,'assigned');
  assert.equal(notices.length,1);
  assert.ok(notices[0].html.includes(order.customer_phone));
  assert.match(notices[0].subject,/لدي مشكلة قانونية/);
  assert.match(notices[0].html,/يحدد بعد مراجعة الطلب/);
  assert.doesNotMatch(notices[0].html,/0 ريال|null ريال/);
});
test('original support and priced service tables remain separate; no silent file loss',async t=>{
  const {handler,send,rows,order,posts}=setup(t);
  const cap={setHeader(){},status(){return this;},json(data){this.data=data;}};
  await handler('service')({method:'GET',query:{capabilities:'1'},headers:{}},cap);
  assert.deepEqual(cap.data,{attachments:true});
  assert.equal((await send({...order,attachments:[{name:'x.pdf',data:'YQ=='}]})).code,422);
  assert.equal(posts.length,0);
  const ticket=await send({submission_id:order.submission_id,name:'تجربة',phone:order.customer_phone,problem:'اختبار'},'support');
  const price=await send({...order,service_name:'مراجعة عقد',price:1});
  assert.equal(ticket.code,200);assert.equal(price.code,200);
  assert.equal(posts[0][0],'/rest/v1/support_tickets');
  assert.equal(rows.get(price.data.request.id).price,require('../service-prices.js')['مراجعة عقد']);
  assert.equal(rows.size,2);
});
test('compatibility mode limits attempts from one client',async t=>{
  const {send,order}=setup(t);
  for(const code of [200,200,200,429])assert.equal((await send(order,'service','192.0.2.4')).code,code);
});
for(const mode of ['busy','timeout','denied','no-id']){
  test('no false success or unsafe retry for '+mode,async t=>{
    const {send,posts,notices}=setup(t,mode);
    const result=await send();
    assert.equal(result.code,mode==='denied'?429:503);
    assert.equal(result.data.success,false);
    assert.equal(posts.length,mode==='no-id'?1:0);
    assert.equal(notices.length,0);
  });
}

test('direct service notice matches the RTL template using trusted fields and escaped details',async t=>{
  const {send,order,notices}=setup(t);
  const result=await send({...order,service_name:'إعداد مذكرة قانونية',price:1,source:'cases',
    customer_name:'<img src=x>',details:'سطر أول\n<a> & "تفاصيل"',to:'attacker@example.test'});
  assert.equal(result.data.email_sent,true);
  const [mail]=notices;
  assert.equal(mail.subject,'طلب خدمة مباشر جديد - إعداد مذكرة قانونية');
  assert.ok(!mail.to.includes('attacker@example.test'));
  assert.doesNotMatch(mail.html,/<img|<a>/);
  let index=-1;
  for(const part of ['dir="rtl"','طلب خدمة مباشر جديد من منصة أعراف','اسم العميل:','&lt;img src=x&gt;','رقم الجوال:',order.customer_phone,
      'نوع الخدمة:','إعداد مذكرة قانونية','اسم الخدمة:','إعداد مذكرة قانونية','السعر:','500 ريال',
      'حالة الدفع:','manual_pending','المصدر:','direct_services','تفاصيل الطلب:','سطر أول\n&lt;a&gt; &amp; &quot;تفاصيل&quot;',result.data.request.id]){
    index=mail.html.indexOf(part,index+1);
    assert.notEqual(index,-1,part);
  }
});
test('court, custom requests and support tickets keep their own categories',async t=>{
  const {send,order,notices}=setup(t);
  for(const [service_name,source,title] of [['قضية حضانة','cases','طلب توكيل في قضية جديد'],
    ['طلب قضية غير موجودة','custom_case','طلب توكيل في قضية غير موجودة'],
    ['طلب خدمة غير موجودة','custom_service','طلب خدمة قانونية غير موجودة']]){
    await send({...order,service_name,submission_id:randomUUID()});
    const mail=notices.at(-1);
    assert.ok(mail.subject.includes(title));assert.ok(mail.html.includes(source));
    assert.ok(mail.html.includes(source==='cases'?'3800 ريال':'يحدد بعد مراجعة الطلب'));
  }
  await send({submission_id:randomUUID(),name:'اختبار',phone:order.customer_phone,problem:'مشكلة تقنية'},'support');
  assert.equal(notices.at(-1).to.length,1);
  assert.match(notices.at(-1).html,/مشكلة تقنية/);
  assert.doesNotMatch(notices.at(-1).html,/السعر/);
});
test('a missing mail receipt keeps files pending, retry sends exact bytes under one order and mail key',async t=>{
  const {send,order,rows,notices,keys}=setup(t,'uncertain');
  const pdf=await require('pdf-lib').PDFDocument.create();pdf.addPage().drawText('Aaraf');
  const data=Buffer.from(await pdf.save()).toString('base64');
  const request={...order,attachments:[{name:'اختبار.pdf',data}]};
  const initial=await send(request);
  assert.equal(initial.code,503);assert.equal(initial.data.success,false);assert.match(initial.data.error,/حُفظ الطلب/);
  const next=await send(request);
  assert.equal(next.data.email_sent,true);assert.equal(next.data.replayed,true);
  assert.equal(initial.data.request.id,next.data.request.id);
  assert.equal(rows.size,1);assert.deepEqual(rows.get(next.data.request.id).attachments,['اختبار.pdf']);
  assert.ok(!JSON.stringify([...rows.values()]).includes(data));
  assert.equal(keys.length,2);assert.ok(keys[0]);assert.equal(keys[0],keys[1]);
  assert.deepEqual(notices[0],notices[1]);
  assert.deepEqual(notices[1].attachments,[{filename:'اختبار.pdf',content:data}]);
  assert.equal((await send({...request,attachments:[]})).code,409);
  assert.equal(notices.length,2);
});
test('without files a mail outage does not lose the confirmed order',async t=>{
  const {send,rows}=setup(t,'offline');
  const result=await send();assert.equal(result.code,200);assert.equal(result.data.email_sent,false);
  assert.ok(rows.has(result.data.request.id));
});

test('Vercel confirms a saved order before waiting for notification; never detaches the only copy of a file',async t=>{
  const {send,order,notices,rows}=setup(t);
  const vercel=process.env.VERCEL;
  process.env.VERCEL='1';
  t.after(()=>{if(vercel===undefined)delete process.env.VERCEL;else process.env.VERCEL=vercel;});
  const origin=global.fetch;
  const release=Promise.withResolvers();
  t.after(()=>release.resolve());
  t.mock.method(global,'fetch',async(url,options)=>{
    if(url==='https://api.resend.com/emails')await release.promise;
    return origin(url,options);
  });
  const timeout=AbortSignal.timeout(2000);
  const result=await Promise.race([send(),new Promise((_,reject)=>timeout.addEventListener('abort',()=>reject(Error('waited for email'))))]);
  assert.equal(result.code,200);
  assert.ok(rows.has(result.data.request.id));
  assert.equal(result.data.email_sent,undefined);
  assert.equal(notices.length,0);
  release.resolve();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(notices.length,1);
  const pdf=await require('pdf-lib').PDFDocument.create();pdf.addPage();
  const data=Buffer.from(await pdf.save()).toString('base64');
  const withFile=await send({...order,submission_id:randomUUID(),attachments:[{name:'example.pdf',data}]});
  assert.equal(withFile.data.email_sent,true);
  assert.equal(notices[1].attachments[0].content,data);
});

test('specific attachment error identifies only the failed file and prevents partial submission',async t=>{
  const {send,order,notices,rows}=setup(t);
  const pdf=await require('pdf-lib').PDFDocument.create();pdf.addPage();
  const first={name:'ok.pdf',data:Buffer.from(await pdf.save()).toString('base64')};
  const denied=await send({...order,attachments:[first,{name:'sensitive.pdf',data:'YQ=='}]});
  assert.equal(denied.code,422);
  assert.match(denied.data.error,/المرفق رقم 2/);
  assert.doesNotMatch(denied.data.error,/sensitive/);
  assert.equal(rows.size,0);assert.equal(notices.length,0);
});

test('all supported Saudi mobile formats map to the same stored order and invalid input never starts upload processing',async t=>{
  const {send,order,rows,notices}=setup(t);
  for(const phone of ['+966500000000','\u200e+966 50 000 0000','٠٠٩٦٦٥٠٠٠٠٠٠٠٠','۰۵۰-۰۰۰-۰۰۰۰','966500000000','0500000000']){
    const result=await send({...order,customer_phone:phone});
    assert.equal(result.code,200,phone);
    assert.equal(rows.get(result.data.request.id).customer_phone,'0500000000');
  }
  assert.equal(rows.size,1);assert.equal(notices.length,1);
  for(const phone of ['05000000000','050000000','+965500000000','abcd0500000000','009660500000000','',null]){
    const result=await send({...order,customer_phone:phone,attachments:[{}]});
    assert.equal(result.code,400);
    assert.match(result.data.error,/رقم جوال/);
  }
  const ticket=await send({name:'اختبار',phone:'+966 50 000 0000',submission_id:randomUUID(),problem:'فحص'},'support');
  assert.equal(rows.get(ticket.data.request.id).phone,'0500000000');
  assert.match((await send({...order,details:'س'.repeat(3001)})).data.error,/وصف الطلب.*3000/);
});

test('mobile form with Arabic PDF name reaches storage and email unchanged via binary multipart and legacy JSON',async t=>{
  const {handler,rows,notices,order,send}=setup(t);
  const pdf=await require('pdf-lib').PDFDocument.create();
  pdf.addPage().drawText('Test Invoice');
  const bytes=Buffer.from(await pdf.save());
  const name='فاتورة - أعراف.pdf';
  const payload={...order,customer_phone:'+966500000000',service_name:'مراجعة عقد'};
  const multipart=async (fileNames,bytes)=>{
    const form=new FormData();
    form.append('order',JSON.stringify({...payload,file_names:fileNames}));
    form.append('file',new Blob([bytes]),'upload');
    const body=new Response(form);
    const req=require('node:stream').Readable.from([Buffer.from(await body.arrayBuffer())]);
    req.method='POST';req.headers={'content-type':body.headers.get('content-type')};
    const res={setHeader(){},status(code){this.code=code;return this;},json(data){this.data=data;}};
    await handler('service')(req,res);
    return res;
  };
  assert.equal((await multipart([name,'other.pdf'],bytes)).code,400);
  assert.equal((await multipart([name],Buffer.alloc(0))).code,400);
  assert.equal((await multipart([name],Buffer.alloc(2097153))).code,400);
  assert.equal(rows.size,0);
  const result=await multipart([name],bytes);
  assert.equal(result.code,200);
  assert.equal(result.data.email_sent,true);
  const row=rows.get(result.data.request.id);
  assert.equal(row.customer_phone,'0500000000');
  assert.equal(row.price,300);assert.deepEqual(row.attachments,[name]);
  assert.deepEqual(notices[0].attachments,[{filename:name,content:bytes.toString('base64')}]);
  assert.equal((await send({...payload,attachments:[{name,data:bytes.toString('base64')}]})).data.replayed,true);
  assert.equal(rows.size,1);assert.deepEqual(notices[0],notices[1]);
});

test('unsafe or long client filenames are safe, distinct and stable across mail retries',async t=>{
  const {send,order,rows,notices,keys}=setup(t,'uncertain');
  const pdf=await require('pdf-lib').PDFDocument.create();
  pdf.addPage();
  const data=Buffer.from(await pdf.save()).toString('base64');
  const prefix='../\\\u2067فاتورة 💼 <عميل> "نسخة"\r\n'+ 'عقد'.repeat(80);
  const request={...order,attachments:[prefix+'1.PDF\u2069',prefix+'2.PDF','📄#%']
    .map(name=>({name,data}))};
  assert.equal((await send(request)).code,503);
  const result=await send(request);
  assert.equal(result.code,200);
  assert.equal(result.data.replayed,true);
  assert.equal(rows.size,1);
  assert.equal(keys[0],keys[1]);
  const names=rows.get(result.data.request.id).attachments;
  assert.equal(new Set(names).size,3);
  assert.match(names[0],/^فاتورة عميل نسخة/);
  assert.match(names[1],/ \(2\)\.PDF$/);
  assert.equal(names[2],'attachment-3.pdf');
  for(const name of names){
    assert.ok(Buffer.byteLength(name)<255);
    assert.match(name,/^[\p{L}\p{N} ()-]+\.pdf$/iu);
  }
  assert.deepEqual(notices[0].attachments,names.map(filename=>({filename,content:data})));
  assert.deepEqual(notices[0],notices[1]);
});
