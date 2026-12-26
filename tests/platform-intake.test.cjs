'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),{randomUUID}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const sharp=require('sharp'),{PDFDocument,PDFName}=require('pdf-lib'),{zipSync,strToU8}=require('fflate');
const {validateFiles}=require('../lib/attachments.cjs');
const {handler,notify}=require('../lib/intake.cjs');
let lastMail,db,mailFails=false,posts=0,breakSave=false;
const previous={...process.env};
const fetchOriginal=global.fetch;
const uuid1=randomUUID(),uuid2=randomUUID();
const asFile=(name,b)=>({name,data:Buffer.from(b).toString('base64')});
let samples=[];
before(async()=>{
  db=new PGlite();
  await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table service_requests(id bigserial primary key,customer_name text,customer_phone text,service_name text,service_type text,price int,details text,payment_status text,source text,attachments jsonb,status text,priority text);
    create table support_tickets(id bigserial primary key,name text,phone text,problem text,status text);`);
  await db.exec(fs.readFileSync(require.resolve('../db/intake.sql'),'utf8'));
  process.env.SUPABASE_URL='https://db.test';process.env.SUPABASE_SERVICE_ROLE_KEY='test';process.env.RESEND_API_KEY='test';
  global.fetch=async(url,o)=>{
    if(url==='https://api.resend.com/emails'){posts++;assert.ok(o.headers['Idempotency-Key']);lastMail=JSON.parse(o.body);if(mailFails)throw Error('offline');return Response.json({id:'test'});}
    const rpc=new URL(url);assert.equal(rpc.hostname,'db.test');
    if(rpc.pathname==='/rest/v1/service_requests'){
      const id=rpc.searchParams.get('id').slice(3);
      return Response.json((await db.query('select * from service_requests where id=$1',[id])).rows);
    }
    const name=rpc.pathname.split('/').at(-1);assert.match(name,/^aaraf_(?:submit|admit|claim_notice|finish_notice)$/);
    if(breakSave && name==='aaraf_submit')return new Response('',{status:500});
    const entries=Object.entries(JSON.parse(o.body));
    const sql='select public.'+name+'('+entries.map(([k],i)=>k+' => $'+(i+1)).join(',')+') as result';
    const args=entries.map(([,v])=>v && typeof v==='object'?JSON.stringify(v):v);
    const data=await db.query(sql,args);return Response.json(data.rows[0].result??null);
  };
  const pdf=await PDFDocument.create();pdf.addPage();
  const png=await sharp({create:{width:12,height:13,channels:3,background:'white'}}).png().toBuffer();
  const word=zipSync({'[Content_Types].xml':strToU8('<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels':strToU8('<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),'word/document.xml':strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>')});
  samples=[asFile('اختبار.pdf',await pdf.save()),asFile('مستند.docx',word),asFile('صورة.png',png)];
});
after(async()=>{global.fetch=fetchOriginal;for(const key of ['SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY','RESEND_API_KEY']){
  if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];}await db?.close();});
const order=()=>({submission_id:randomUUID(),customer_name:'عميل تجريبي',customer_phone:'0501234567',service_name:'مراجعة عقد',details:'اختبار محلي',attachments:[]});
async function send(kind,body){
  const res={setHeader(){},status(n){this.code=n;return this;},json(d){this.data=d;}};
  await handler(kind)({headers:{},method:'POST',body,socket:{remoteAddress:randomUUID()}},res);
  return res;
}
test('atomic multi-format upload, scoped staff retrieval, anonymous denial, replay and conflict',async()=>{
  const request={...order(),attachments:samples};const beforePosts=posts;
  const [a,b]=await Promise.all([send('service',request),send('service',request)]);
  assert.equal(a.code,200);assert.equal(b.code,200);assert.equal(a.data.request.id,b.data.request.id);
  assert.notEqual(a.data.replayed,b.data.replayed);assert.equal(posts,beforePosts+1);
  assert.match(lastMail.html,/0501234567/);
  assert.match(lastMail.html,/اختبار.pdf/);
  assert.equal(lastMail.attachments,undefined);
  assert.equal((await send('service',{...request,details:'تغيير'})).code,409);
  await db.query('insert into aaraf_intake.readers values($1,$2)',[request.submission_id,uuid1]);
  try {
    await db.exec('set role anon');
    await assert.rejects(db.query('select * from public.aaraf_order_files($1,1)',[a.data.request.id]));
    await db.exec('set role authenticated');
    for(const [user,allowed] of [[uuid2,false],[uuid1,true]]){
      await db.query("select set_config('request.jwt.claim.sub',$1,false)",[user]);
      const list=await db.query('select * from public.aaraf_order_files($1,null)',[a.data.request.id]);
      assert.equal(list.rows.length,allowed?3:0);assert.ok(list.rows.every(r=>r.content===null));
      if(allowed)for(let i=0;i<3;i++){
        const r=await db.query('select * from public.aaraf_order_files($1,$2)',[a.data.request.id,i+1]);
        assert.equal(r.rows[0].content.replace(/\s/g,''),samples[i].data);
      }
    }
    await assert.rejects(db.exec('select * from aaraf_intake.documents'));
  }finally{await db.exec('reset role');}
});
test('optional files, file type validation, safe rollback and deferred notifications',async()=>{
  const r=order(),n=posts;
  for(const bad of [['just-a-name'],[asFile('a.pdf','not a pdf')],Array(4).fill(samples[0]),[asFile('a.jpg',Buffer.alloc(2097153))]]){
    const denied=await send('service',{...r,attachments:bad});assert.ok([400,422].includes(denied.code));
  }
  assert.equal((await db.query('select count(*)::int as n from aaraf_intake.receipts where token=$1',[r.submission_id])).rows[0].n,0);
  const jpg=await sharp(Buffer.from(samples[2].data,'base64')).jpeg().toBuffer();
  assert.equal((await validateFiles([asFile('صورة.jpg',jpg)]))[0].mime,'image/jpeg');
  const active=await PDFDocument.create();active.addPage();active.catalog.set(PDFName.of('OpenAction'),active.context.obj({S:'JavaScript'}));
  await assert.rejects(validateFiles([asFile('نشط.pdf',await active.save())]));
  mailFails=true;
  try{assert.equal((await send('service',r)).code,200);}finally{mailFails=false;}
  await db.query("update aaraf_intake.receipts set retry_at=now() where token=$1",[r.submission_id]);
  assert.equal(await notify(r.submission_id),true);assert.equal(await notify(r.submission_id),false);assert.equal(posts,n+2);assert.match(lastMail.html,/مراجعة عقد/);
  // Force a column constraint failure after the operational insert. The entire transaction must roll back.
  await assert.rejects(db.query('select public.aaraf_submit($1,$2,$3,$4,$5)',[randomUUID(),'digest','service',JSON.stringify({customer_name:'rollback'}),JSON.stringify([{name:'bad',mime:'x',data:''}])]));
  assert.equal((await db.query("select * from service_requests where customer_name='rollback'")).rows.length,0);
});
test('support persistence precedes success, email failure and retries never duplicate the ticket',async()=>{
  const ticket={submission_id:randomUUID(),name:'اختبار',phone:'0501234567',problem:'تذكرة محلية'};
  breakSave=true;try{assert.equal((await send('support',ticket)).code,503);}finally{breakSave=false;}
  mailFails=true;try{assert.equal((await send('support',ticket)).code,200);}finally{mailFails=false;}
  assert.equal((await send('support',ticket)).data.replayed,true);
  assert.equal((await db.query('select count(*)::int as n from support_tickets')).rows[0].n,1);
  assert.equal((await send('support',{...ticket,phone:'xx'})).code,400);
});
test('shared limiter counts requests across workers',async()=>{
  for(const expected of [true,true,true,false]){
    assert.equal((await db.query("select public.aaraf_admit('same-identity') as ok")).rows[0].ok,expected);
  }
});

test('legal problem intake requires a description and creates an unpriced, attributable order', async () => {
  const payload = {...order(), service_name:'لدي مشكلة قانونية', service_type:'مراجعة عقد', price:300, source:'direct_services'};
  for (const details of [undefined, '   ', 'ع'.repeat(3001)]) {
    assert.equal((await send('service', {...payload, details})).code, 400);
  }
  const saved = await send('service', payload);
  assert.equal(saved.code, 200);
  const row = (await db.query('select service_name,service_type,price,source,payment_status,details from service_requests where id=$1', [saved.data.request.id])).rows[0];
  assert.deepEqual(row, {service_name:payload.service_name, service_type:payload.service_name, price:null,
    source:'legal_problem', payment_status:'pending_quote', details:payload.details});
});

test('homepage legal problem journeys reach the operational table once after a lost acknowledgement', {
  skip: !process.env.AARAF_CHROMIUM && 'Set AARAF_CHROMIUM to run the browser integration'
}, async () => {
  const {chromium} = require('playwright-core');
  const path = require('node:path');
  const browser = await chromium.launch({executablePath:process.env.AARAF_CHROMIUM, args:['--no-sandbox','--disable-gpu','--disable-dev-shm-usage']});
  try {
    for (const width of [360,768,1366]) {
      const page = await browser.newPage({viewport:{width,height:800}, hasTouch:width<600, isMobile:width<600, reducedMotion:'reduce'});
      const draft = 'اختبار وصف مختلف بعرض ' + width;
      const details = draft + ' بعد التعديل';
      const errors = [];
      let attempts = 0;
      page.on('pageerror', e => errors.push(e.message));
      page.on('dialog', d => d.dismiss());
      await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'test.local') return route.abort();
        if (url.search==='?capabilities=1') return route.fulfill({json:{attachments:true}});
        if (url.pathname === '/api/create-service-request') {
          const req=route.request();
          const body=req.headers()['content-type'].startsWith('multipart/')
            ? await require('../lib/intake-upload.cjs').readUpload({headers:req.headers(),body:req.postDataBuffer()})
            : req.postDataJSON();
          const result = await send('service',body);
          if (++attempts === 1) return route.abort();
          return route.fulfill({status:result.code, json:result.data});
        }
        return route.fulfill({path:path.join(__dirname,'..',url.pathname)});
      });
      await page.goto('https://test.local/home.html');
      assert.equal(await page.locator('#paths .wl-section-eyebrow').evaluate(e=>getComputedStyle(e).letterSpacing),'normal');
      const start = page.getByRole('button', {name:'لدي مشكلة قانونية'});
      const form = page.locator('#homeOrderModal');
      const description = page.locator('#homeDetails');
      assert.equal(await page.locator('.wl-hero textarea').count(), 0);
      assert.equal(await page.locator('.wl-hero-actions a').count(), 2);
      assert.equal(await page.locator('.wl-hero-actions .wl-btn-outline-light').count(), 2);
      await page.waitForFunction(() => window.dataLayer.some(d => d.event === 'legal_problem_view'));
      const box = await start.boundingBox();
      const servicesBox = await page.locator('.wl-hero-actions a[href="all-services.html"]').boundingBox();
      assert.equal(box.height, servicesBox.height);
      assert.ok(box.y >= 0 && box.y + box.height <= 800, 'primary action in first viewport');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if(width<600) await start.tap(); else await start.click();
      assert.equal(await description.isVisible(), true);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'homeDetails');
      assert.equal(await form.locator('.home-order-price').isVisible(), false);
      assert.equal(await form.locator('#homeSelectedService').isVisible(), false);
      await description.fill(draft);
      await form.locator('.home-order-close').click();
      assert.equal(await form.isVisible(), false);
      if(width<600) await start.tap(); else await start.click();
      assert.equal(await description.inputValue(), draft);
      await page.locator('#homeFullName').fill('اسم تجريبي');
      await page.locator('#homePhone').fill('0501234567');
      const submit = form.locator('[type=submit]');
      await description.fill('   ');
      await submit.click();
      assert.equal(attempts, 0);
      await description.fill(details);
      const attached=width===360;
      if(attached)await page.locator('#homeAttachments').setInputFiles({
        name:'\u2067فاتورة #📄 '+ 'ع'.repeat(170)+'.pdf\u2069',mimeType:'application/pdf',
        buffer:Buffer.from(samples[0].data,'base64')
      });
      await submit.click();
      await page.waitForFunction(() => !document.querySelector('.home-order-submit').disabled);
      assert.equal(await form.isVisible(), true);
      assert.equal(await page.locator('#homeDetails').inputValue(), details);
      await submit.click();
      await page.locator('#homeOrderSuccess.show').waitFor();
      assert.equal(attempts, 2);
      assert.equal(await description.inputValue(), '');
      const rows = await db.query('select price,source,payment_status,attachments from service_requests where details=$1', [details]);
      assert.deepEqual(rows.rows, [{price:null,source:'legal_problem',payment_status:'pending_quote',
        attachments:attached?['فاتورة '+'ع'.repeat(49)+'.pdf']:[]}]);
      const events = await page.evaluate(() => window.dataLayer.filter(d => d.service_id === 'legal_problem'));
      for (const name of ['legal_problem_view','legal_problem_interaction','service_request_submitted']) {
        assert.equal(events.filter(e => e.event === name).length, 1);
      }
      assert.equal(events.filter(e => e.event === 'legal_problem_start').length, 2);
      assert.equal(events.filter(e => e.event === 'service_form_open').length, 2);
      for (const event of events) {
        assert.deepEqual(Object.keys(event).filter(k => !['event','service_id','service_name','service_value','currency','event_id'].includes(k)), []);
        assert.equal(event.service_value, null);
        assert.doesNotMatch(JSON.stringify(event), /0501234567|اسم تجريبي|اختبار وصف|فاتورة/);
      }
      await page.locator('#homeOrderSuccess button').click();
      await page.locator('.wl-price-btn').first().evaluate(b => b.click());
      assert.equal(await form.locator('#homeSelectedService').isVisible(), true);
      assert.equal(await form.locator('.home-order-grid input, .home-order-grid textarea').first().getAttribute('id'), 'homeFullName');
      assert.match(await form.locator('.home-order-price').innerText(), /300/);
      assert.equal(await page.locator('#homeDetails').inputValue(), '');
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally { await browser.close(); }
});

test('retired business form cannot create a new order from an old page', async () => {
  const before = posts;
  const payload = {...order(),service_name:'طلب اشتراك أعراف للأعمال',organization:'متجر تجريبي'};
  assert.equal((await send('service',payload)).code,400);
  assert.equal(posts,before);
  const home = fs.readFileSync(require.resolve('../home.html'),'utf8');
  assert.doesNotMatch(home,/أعراف للأعمال|#business|businessDialog|business\.js|araf-business-band/);
  assert.match(home,/نخبة من المحامين والمستشارين <em>في خدمتك<\/em>/);
});

test('ordinary camera JPEG and PDF page destinations preserve their exact bytes',async()=>{
  const camera=await sharp({create:{width:4032,height:3024,channels:3,background:'white'}}).jpeg().toBuffer();
  const doc=await PDFDocument.create(),page=doc.addPage();
  const view=doc.context.obj([page.ref,'XYZ',null,null,1]);
  const files=[asFile('صورة.JPG',camera)];
  doc.catalog.set(PDFName.of('OpenAction'),view);
  files.push(asFile('صفحة.pdf',await doc.save()));
  doc.catalog.set(PDFName.of('OpenAction'),doc.context.obj({S:'GoTo',D:view}));
  files.push(asFile('عرض.pdf',await doc.save()));
  assert.deepEqual((await validateFiles(files)).map(f=>f.data),files.map(f=>f.data));
  doc.catalog.set(PDFName.of('OpenAction'),doc.context.obj({S:'GoTo',D:view,Next:{S:'Launch'}}));
  await assert.rejects(validateFiles([asFile('unsafe.pdf',await doc.save())]),/active/);
  await assert.rejects(validateFiles([asFile('truncated.jpg',camera.subarray(0,-8))]));
  await assert.rejects(validateFiles([asFile('fake.png',camera)]),/imageType/);
});

test('supported documents with unusual or missing extensions still undergo full content checks',async()=>{
  const input=samples.map((f,i)=>({...f,name:['\u2066ملف.PD\u200fF\u2069','وثيقة 📑','***.png'][i]}));
  const result=await validateFiles(input);
  assert.deepEqual(result.map(f=>f.name),['ملف.PDF','وثيقة.docx','attachment-3.png']);
  assert.deepEqual(result.map(f=>f.data),samples.map(f=>f.data));
  for(const file of [asFile('ملف','not-a-document'),asFile('🌟','%PDF-broken'),asFile('📎','PK\x03\x04broken'),
      {...samples[0],name:'تمويه.png'},{...samples[1],name:'تمويه.pdf'}]){
    await assert.rejects(validateFiles([file]));
  }
});
