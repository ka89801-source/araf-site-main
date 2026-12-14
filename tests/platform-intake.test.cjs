'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),{randomUUID}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const sharp=require('sharp'),{PDFDocument,PDFName}=require('pdf-lib'),{zipSync,strToU8}=require('fflate');
const {validateFiles}=require('../lib/attachments.cjs');
const {handler,notify}=require('../lib/intake.cjs');
let db,mailFails=false,posts=0,breakSave=false;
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
    if(url==='https://api.resend.com/emails'){posts++;assert.ok(o.headers['Idempotency-Key']);assert.ok(!o.body.includes('0501234567'));if(mailFails)throw Error('offline');return Response.json({id:'test'});}
    const rpc=new URL(url);assert.equal(rpc.hostname,'db.test');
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
  assert.equal(await notify(r.submission_id),true);assert.equal(await notify(r.submission_id),false);assert.equal(posts,n+2);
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
      const page = await browser.newPage({viewport:{width,height:800}, reducedMotion:'reduce'});
      const draft = 'اختبار وصف مختلف بعرض ' + width;
      const details = draft + ' بعد التعديل';
      const errors = [];
      let attempts = 0;
      page.on('pageerror', e => errors.push(e.message));
      page.on('dialog', d => d.dismiss());
      await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'test.local') return route.abort();
        if (url.pathname === '/api/create-service-request') {
          const result = await send('service', route.request().postDataJSON());
          if (++attempts === 1) return route.abort();
          return route.fulfill({status:result.code, json:result.data});
        }
        return route.fulfill({path:path.join(__dirname,'..',url.pathname)});
      });
      await page.goto('https://test.local/home.html');
      const start = page.getByRole('button', {name:'لدي مشكلة قانونية'});
      const form = page.locator('#homeOrderModal');
      const description = page.locator('#homeDetails');
      assert.equal(await page.locator('.wl-hero textarea').count(), 0);
      assert.equal(await page.locator('.wl-hero-actions a').count(), 2);
      assert.equal(await page.locator('.wl-hero-actions .wl-btn-outline-light').count(), 2);
      await page.waitForFunction(() => window.dataLayer.some(d => d.event === 'legal_problem_view'));
      const box = await start.boundingBox();
      const servicesBox = await page.locator('.wl-hero-actions a[href="#services"]').boundingBox();
      assert.equal(box.height, servicesBox.height);
      assert.ok(box.y >= 0 && box.y + box.height <= 800, 'primary action in first viewport');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await start.click();
      assert.equal(await description.isVisible(), true);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'homeDetails');
      assert.equal(await form.locator('.home-order-price').isVisible(), false);
      assert.equal(await form.locator('#homeSelectedService').isVisible(), false);
      await description.fill(draft);
      await form.locator('.home-order-close').click();
      assert.equal(await form.isVisible(), false);
      await start.click();
      assert.equal(await description.inputValue(), draft);
      await page.locator('#homeFullName').fill('اسم تجريبي');
      await page.locator('#homePhone').fill('0501234567');
      const submit = form.locator('[type=submit]');
      await description.fill('   ');
      await submit.click();
      assert.equal(attempts, 0);
      await description.fill(details);
      await submit.click();
      await page.waitForFunction(() => !document.querySelector('.home-order-submit').disabled);
      assert.equal(await form.isVisible(), true);
      assert.equal(await page.locator('#homeDetails').inputValue(), details);
      await submit.click();
      await page.locator('#homeOrderSuccess.show').waitFor();
      assert.equal(attempts, 2);
      assert.equal(await description.inputValue(), '');
      const rows = await db.query('select price,source,payment_status from service_requests where details=$1', [details]);
      assert.deepEqual(rows.rows, [{price:null,source:'legal_problem',payment_status:'pending_quote'}]);
      const events = await page.evaluate(() => window.dataLayer.filter(d => d.service_id === 'legal_problem'));
      for (const name of ['legal_problem_view','legal_problem_interaction','service_request_submitted']) {
        assert.equal(events.filter(e => e.event === name).length, 1);
      }
      assert.equal(events.filter(e => e.event === 'legal_problem_start').length, 2);
      assert.equal(events.filter(e => e.event === 'service_form_open').length, 2);
      for (const event of events) {
        assert.deepEqual(Object.keys(event).filter(k => !['event','service_id','service_name','service_value','currency','event_id'].includes(k)), []);
        assert.equal(event.service_value, null);
        assert.doesNotMatch(JSON.stringify(event), /0501234567|اسم تجريبي|اختبار وصف/);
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

const businessName = 'طلب اشتراك أعراف للأعمال';
test('business requests validate contact data and ignore client-supplied price and activation', async () => {
  const payload = {...order(), service_name:businessName, organization:'متجر تجريبي',
    price:1, service_type:'مراجعة عقد', status:'completed', payment_status:'paid', source:'direct_services'};
  for (const invalid of [
    {customer_name:'123'}, {customer_phone:'055'}, {organization:'   '}, {organization:'أ'.repeat(161)},
    {email:'bad@address'}, {email:'a@bad..com'}, {activity:'سطر\nآخر'}, {notes:'ن'.repeat(1501)}, {attachments:[samples[0]]}
  ]) assert.equal((await send('service',{...payload,...invalid})).code,400);
  breakSave = true;
  try {
    const failed = await send('service',payload);
    assert.equal(failed.code,503);
    assert.equal(failed.data.success,false);
  } finally { breakSave = false; }
  const [a,b] = await Promise.all([send('service',payload),send('service',payload)]);
  assert.equal(a.code,200);
  assert.equal(b.code,200);
  assert.equal(a.data.request.id,b.data.request.id);
  const saved = await db.query('select service_type,price,status,payment_status,source,details from service_requests where id=$1',[a.data.request.id]);
  assert.equal(saved.rows.length,1);
  const {details,...record} = saved.rows[0];
  assert.deepEqual(record,{service_type:businessName,price:500,status:'new',payment_status:'manual_pending',
    source:'home_business_subscription'});
  assert.match(details,/^اسم المنشأة: متجر تجريبي\n/);
  assert.match(details,/3 أشهر، 500 ريال شهريًا، الإجمالي 1500 ريال/);
  for (const term of ['ثلاث استشارات','عقدين أو وثيقتين','اعتراضين كحد أقصى','المتعثرين','15%','شروط الإنهاء','اعتماد الحد الشهري']) {
    assert.ok(details.includes(term));
  }
});

test('homepage business application reaches the order queue exactly once, including a lost response and retry', {
  skip: !process.env.AARAF_CHROMIUM && 'Set AARAF_CHROMIUM for browser integration'
}, async () => {
  const {chromium} = require('playwright-core');
  const path = require('node:path');
  const browser = await chromium.launch({executablePath:process.env.AARAF_CHROMIUM,args:['--no-sandbox','--disable-gpu']});
  try {
    for (const width of [320,375,390,430,640,768,1000,1366]) {
      const page = await browser.newPage({viewport:{width,height:800},reducedMotion:'reduce',isMobile:width<600,hasTouch:width<600});
      page.setDefaultTimeout(5000);
      const errors = [], requests = [], beforePosts = posts;
      const company = 'منشأة الاختبار ' + width;
      page.on('pageerror',e=>errors.push(e.message));
      await page.route('**/*',async route=>{
        const url = new URL(route.request().url());
        if (url.hostname!=='test.local') return route.abort();
        if (url.pathname==='/api/create-service-request') {
          const body = route.request().postDataJSON();
          requests.push(body);
          const result = await send('service',body);
          if (requests.length===1) return route.abort();
          return route.fulfill({status:result.code,json:result.data});
        }
        return route.fulfill({path:path.join(__dirname,'..',url.pathname)});
      });
      await page.goto('https://test.local/home.html');
      await page.locator('#wlMenuBtn').click();
      await page.locator('#wlPagesDropdown a[href="#business"]').click();
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      const start = page.getByRole('button',{name:'اطلب الاشتراك',exact:true});
      assert.equal(await page.locator('#abb-title').textContent(),'أدر أعمالك، ودع الأمور القانونية لنا.');
      assert.deepEqual(await page.locator('.abb-benefits h3').allTextContents(),[
        'اتخذ قراراتك بثقة.','وقّع عقودك وأنت مطمئن.','لا تدع مستحقاتك تضيع.','دافع عن منشأتك أمام المخالفات الحكومية.'
      ]);
      const offer = await page.locator('.abb-inner').innerText();
      assert.doesNotMatch(offer,/أشهر|1,?500|التزام سنوي/);
      for (const term of ['ثلاث استشارات','عقدين أو وثيقتين','عملائك المتعثرين','اعتراضين شهريًا','15%']) {
        assert.ok(offer.includes(term));
      }
      assert.equal(await page.locator('.abb-price strong').innerText(),'500');
      const layout = await page.locator('.abb-inner').evaluate(el=>{
        const [lead,terms,deal]=Array.from(el.children,n=>n.getBoundingClientRect());
        return {beside:terms.right<=lead.left,sidePrice:deal.right<=terms.left,
          below:deal.top>=terms.bottom,overflow:el.scrollWidth>el.clientWidth};
      });
      assert.deepEqual(layout,{beside:width>=1000,sidePrice:width>=1000,below:width<1000,overflow:false});
      await page.evaluate(()=>{
        window.plans=[];
        document.addEventListener('araf:subscribe',e=>window.plans.push(e.detail));
      });
      if (width<600) {
        await page.evaluate(()=>{
          const action=document.querySelector('.abb-deal').getBoundingClientRect();
          const contact=document.getElementById('arafWhatsapp').getBoundingClientRect();
          window.scrollBy({top:action.bottom-contact.bottom,behavior:'instant'});
        });
        const contact=page.locator('#arafWhatsapp');
        await contact.waitFor({state:'hidden'});
        await page.locator('.abb-deal').evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
        await contact.waitFor({state:'visible'});
      }
      const form = page.locator('#businessForm');
      const submit = form.locator('button[type=submit]');
      await start.click();
      assert.deepEqual(await page.evaluate(()=>window.plans),[
        {product:'araf-business',plan:'araf-business-monthly',price:500,currency:'SAR',period:'monthly'}
      ]);
      assert.match(await form.locator('#businessCost').innerText(),/500 ريال شهريًا لمدة ثلاثة أشهر، بإجمالي 1,500 ريال/);
      assert.match(await form.locator('#businessNote').innerText(),/شروط الإنهاء قبل التعاقد والدفع/);
      const terms = page.locator('#businessTerms');
      assert.equal(await terms.isVisible(),false);
      await page.locator('#businessTermsToggle').click();
      assert.equal(await terms.locator('li:visible').count(),7);
      assert.match(await terms.innerText(),/الحدّ الشهري.*قبل التعاقد/);
      await page.locator('#businessTermsToggle').click();
      assert.equal(await form.locator('input:required').count(),3);
      assert.equal(await form.locator('input[type=file]').count(),0);
      await page.fill('#businessName','صاحب الطلب');
      await page.fill('#businessOrg',company);
      await page.fill('#businessPhone','0500');
      await submit.click();
      assert.equal(requests.length,0);
      await page.keyboard.press('Escape');
      await start.click();
      assert.equal(await page.inputValue('#businessOrg'),company);
      await page.fill('#businessPhone','+٩٦٦ ٥٠ ١٢٣ ٤٥٦٧');
      await form.locator('#businessOptional summary').click();
      await page.fill('#businessActivity','تجزئة');
      await page.fill('#businessEmail','test@example.com');
      await page.fill('#businessNotes','مراجعة عقد توريد');
      if (width<600) {
        await page.setViewportSize({width,height:335});
        await page.waitForFunction(()=>{
          const area = document.querySelector('.business-fields').getBoundingClientRect();
          const input = document.querySelector('#businessNotes').getBoundingClientRect();
          const button = document.querySelector('#businessForm button').getBoundingClientRect();
          return input.top>=area.top && input.bottom<=area.bottom && button.bottom<=innerHeight;
        });
      }
      await submit.evaluate(button=>{button.click();button.click();});
      await page.locator('#businessError:not(:empty)').waitFor();
      assert.equal(requests.length,1);
      assert.equal(await page.locator('#businessSuccess').isVisible(),false);
      assert.equal(await page.inputValue('#businessNotes'),'مراجعة عقد توريد');
      await submit.click();
      await page.locator('#businessSuccess').waitFor();
      assert.equal(requests.length,2);
      assert.equal(requests[0].submission_id,requests[1].submission_id);
      assert.equal(posts,beforePosts+1);
      const {rows} = await db.query(`
        select s.*,r.created_at,r.notice from public.service_requests s
        join aaraf_intake.receipts r on r.record_id=s.id::text and r.kind='service'
        where service_name=$1 and details like $2`,[businessName,'%'+company+'%']);
      assert.equal(rows.length,1);
      const row=rows[0];
      assert.equal(row.customer_name,'صاحب الطلب');
      assert.equal(row.customer_phone,'0501234567');
      assert.equal(requests[0].price,500);
      assert.equal(row.price,500);
      assert.match(row.details,/3 أشهر، 500 ريال شهريًا، الإجمالي 1500 ريال/);
      assert.equal(row.source,'home_business_subscription');
      assert.equal(row.status,'new');
      assert.equal(row.payment_status,'manual_pending');
      assert.equal(row.notice,'sent');
      assert.ok(row.created_at);
      assert.deepEqual(row.attachments,[]);
      for(const field of [company,'تجزئة','test@example.com','مراجعة عقد توريد'])assert.ok(row.details.includes(field));
      const tracking = await page.evaluate(()=>JSON.stringify(window.dataLayer));
      assert.doesNotMatch(tracking,/0501234567|test@example|صاحب الطلب|منشأة الاختبار|مراجعة عقد توريد/);
      await page.locator('#businessSuccess button').click();
      assert.equal(await page.locator('#businessDialog').isVisible(),false);
      if (width===1366) {
        // The three required fields alone suffice. A retry after a confirmed
        // submission in the same tab must not create another order.
        for (let n=0;n<2;n++) {
          await start.click();
          await page.fill('#businessName','اسم تجريبي');
          await page.fill('#businessOrg','منشأة بلا إضافات');
          await page.fill('#businessPhone','0501234567');
          await submit.click();
          await page.locator('#businessSuccess button').click();
        }
        assert.equal(requests[2].submission_id,requests[3].submission_id);
        assert.equal(posts,beforePosts+2);
        const minimal = await db.query('select details from service_requests where details like $1',['اسم المنشأة: منشأة بلا إضافات\n%']);
        assert.equal(minimal.rows.length,1);
      }
      assert.deepEqual(errors,[]);
      await page.close();
    }
  } finally {await browser.close();}
});
