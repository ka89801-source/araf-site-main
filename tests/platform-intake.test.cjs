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
