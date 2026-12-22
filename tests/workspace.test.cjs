'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const handler=require('../api/free-ask');
const {calculate,differences}=require('../lib/workspace/compute.cjs');
const {word,read}=require('../lib/workspace/documents.cjs');
const {prepare}=require('../lib/workspace/services.cjs');
const bad=message=>{throw Error(message);};
const examples={
  consult:'ما حقوقي بعد إنهاء عقد العمل؟',case:'عامِل توقف راتبه وترك العمل، أريد دراسة القضية',
  judgment:'حلل أسباب حكم برفض مطالبة لعدم الإثبات',research:'ابحث عن المادة ٨٤ من نظام العمل',
  contract:'صغ عقد توريد لمدة عام',review:'راجع شرط الإنهاء لصالح المشتري',compare:'قارن الأجل من مصلحة المشتري',
  pleading:'حرر مذكرة جوابية',letter:'اكتب مطالبة بقيمة التوريد',labor:'احسب مكافأتي عن ست سنوات براتب ٦٠٠٠',
  evidence:'افحص اختلاف تاريخ التسليم بين الوثيقتين',translate:'ترجم بنود التوريد إلى الإنجليزية'
};
async function invoke(t,body,outputs){
  const calls=[];
  const key=process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY='test';
  t.after(()=>key===undefined?delete process.env.OPENAI_API_KEY:process.env.OPENAI_API_KEY=key);
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');
    calls.push(JSON.parse(opts.body));
    return Response.json({status:'completed',output_text:JSON.stringify(outputs.shift())});
  });
  const res={setHeader(){},status(n){this.code=n;return this;},json(value){this.data=value;}};
  await handler({method:'POST',headers:{'x-forwarded-for':randomUUID()},body},res);
  return {calls,...res};
}
for(const [service,query] of Object.entries(examples)){
  test('workspace integration '+service,async t=>{
    const documents=['البند الأول\nالتسليم خلال شهر','البند الأول\nالتسليم خلال شهرين'];
    const spec=prepare({service,documents},bad);
    const plan={action:'answer',open_facts:[],mantuq_scope:service==='translate'?'both':'none',
      payroll:{basis:'full',months:72,wage:6000}};
    const response={answer:spec.draft?'':'خلاصة',source_urls:[],legal_references:[],title:'نتيجة الاختبار'};
    for(const [k,v] of Object.entries(spec.shapes))response[k]=v.type==='array'?[{excerpt:'التسليم خلال شهر',clause:'البند الأول',effect:'أثر',fact:'دليل'}]:'الناتج '+k;
    const {calls,code,data}=await invoke(t,{service,query,documents},[plan,response]);
    assert.equal(code,200);assert.equal(data.service,service);
    assert.equal(calls.length,2);assert.ok(!calls[0].tools);
    for(const k of Object.keys(spec.fields))assert.ok(calls[1].text.format.schema.required.includes(k));
    if(service==='translate')assert.equal(calls[1].tools,undefined);
    if(service==='research')assert.equal(calls[1].tools[0].type,'web_search');
    if(service==='labor')assert.equal(data.calculations[0].amount,21000);
    if(service==='compare')assert.equal(data.differences[0].changes[0].line,2);
    if(spec.draft)assert.match(data.content,/الناتج draft/);
    if(service==='review')assert.match(data.content,/أثر/);
  });
}
test('appeal clarification never requests research',async t=>{
  const {data,calls}=await invoke(t,{service:'pleading',query:'صغ لائحة اعتراضية',interactive:true},[
    {action:'ask',open_facts:[{key:'judgment',impact:'critical',state:'missing',question:'ما منطوق الحكم؟'}]}]);
  assert.equal(data.kind,'clarification');assert.equal(calls.length,1);assert.ok(!calls[0].tools);
});
test('limits, untrusted service and missing original',()=>{
  for(const row of [{service:'constructor'},{service:'compare',documents:['عقد']},{documents:['س'.repeat(60001)]},{documents:['']}]){
    assert.throws(()=>handler._test.inputCase({...row,query:'نص'}));
  }
});
test('diff preserves numbers, moves, inserts and deletes against original',()=>{
  const [a,b]=differences(['a\n1\nb','a\n2\nb\nc','b']);
  assert.deepEqual(a.changes.map(x=>x.kind),['تعديل','إضافة']);
  assert.equal(b.changes[0].before,'a\n1');
  assert.deepEqual(differences(['أ','أ'])[0].changes,[]);
  assert.throws(()=>differences(['x\n'.repeat(2000),'x\n'.repeat(2000)]));
});
test('monthly pay boundaries, fractional service and unresolved facts',()=>{
  for(const [months,result] of [[18,0],[24,2000],[60,5000],[66,12000],[120,45000]]){
    assert.equal(calculate({months,basis:'resignation',wage:6000})[0].amount,result);
  }
  assert.deepEqual(calculate({months:48,wage:3000,basis:'unknown'}),[]);
  assert.equal(calculate({leaveDays:5.5,leaveWage:6000,monthDays:30})[0].amount,1100);
});
test('round-trip multilingual Word, text PDF, image ingestion and rejection',async()=>{
  const readOne=(name,b)=>read({name,data:Buffer.from(b).toString('base64')},AbortSignal.timeout(20000),
    async image=>{assert.ok(image.startsWith('/9j'));return 'اختبار الصورة';},bad);
  const body='البند الأول & <نص>\nDelivery 2026';
  assert.equal((await readOne('test.docx',word(body))).text,body);
  assert.equal((await readOne('test.txt',body)).text,body);
  const pdf=await require('pdf-lib').PDFDocument.create();
  pdf.addPage().drawText('Original clause');pdf.addPage().drawText('Page two');
  const text=(await readOne('test.pdf',await pdf.save({useObjectStreams:false}))).text;
  assert.match(text,/Original clause[^]*صفحة 2[^]*Page two/);
  assert.ok((await readOne('test.png',readFileSync(require.resolve('../free-assistant-mark.png')))).ocr);
  await assert.rejects(readOne('test.pdf','fake'));
  await assert.rejects(readOne('test.docx','fake'));
});
test('shared quota reserves across workers, releases unused capacity and expires',async()=>{
  const {PGlite}=require('@electric-sql/pglite');
  const db=new PGlite();
  try{
    await db.exec('create role anon;create role authenticated;create role service_role;');
    await db.exec(readFileSync(require.resolve('../db/assistant-quota.sql'),'utf8'));
    const reserve=async(c,f,id=randomUUID(),settle=false)=>(await db.query('select public.aaraf_ai_reserve($1,$2,$3,$4) as r',[id,c,f,settle])).rows[0].r;
    const id=randomUUID();
    await reserve(4,4,id);await reserve(1,1,id,true);
    await db.exec('insert into public.aaraf_ai_usage(token,calls,full_texts) select gen_random_uuid(),4,case when i<=3 then 4 else 0 end from generate_series(1,37) i');
    assert.deepEqual(await reserve(4,4),{calls:1,full:0});
    assert.equal((await reserve(1,0)).calls,0);
    await db.exec("update public.aaraf_ai_usage set recorded=now()-interval '25 hours'");
    assert.equal((await reserve(4,4)).full,4);
  }finally{await db.close();}
});

test('missing judgment cannot go to analysis or tools',async t=>{
  const {calls,data}=await invoke(t,{query:'حلل الحكم',service:'judgment',interactive:true},
    [{action:'answer',has_source:false,open_facts:[],mantuq_scope:'both'}]);
  assert.equal(data.kind,'clarification');
  assert.equal(calls.length,1);
  assert.ok(!calls[0].tools);
});
test('draft source tokens, hyperlinks and numbering survive transport',async t=>{
  const draft='8. Page <1> https://example.com/a\n9. Term';
  const {data}=await invoke(t,{service:'translate',query:'حرر النص '+draft},
    [{action:'answer',has_source:true,open_facts:[],mantuq_scope:'none'},{answer:'',draft}]);
  assert.equal(data.draftText,draft);
});
test('cost uses only approved rates with complete usage data',()=>{
  const phase={calls:1,metered:1,input:100,cached:50,output:25};
  const metrics={plan:phase,research:phase};
  const rates={input:4,cached:1,output:10};
  const models=[process.env.AARAF_AI_PLAN_MODEL||'gpt-6.1-terra',process.env.AARAF_AI_MODEL||'gpt-6.2-sol'];
  const card=JSON.stringify(Object.fromEntries(models.map(m=>[m,rates])));
  assert.equal(handler._test.tokenCost(metrics,card),0.001);
  assert.equal(handler._test.tokenCost(metrics,'{}'),null);
  assert.equal(handler._test.tokenCost(metrics,'bad'),null);
  assert.equal(handler._test.tokenCost({...metrics,plan:{...phase,metered:0}},card),null);
});
test('internal agreement headings survive statutory citation checks',async t=>{
  const {data}=await invoke(t,{service:'contract',query:'أعد عقد توريد'},
    [{action:'answer',open_facts:[],mantuq_scope:'none'},
      {answer:'',draft:'المادة (١): التسليم خلال شهر.\nالمادة 2: السداد عند الاستلام.\nوفق المادة 117 من نظام العمل.'}]);
  assert.match(data.draftText,/البند \(١\): التسليم/);
  assert.match(data.draftText,/السداد/);
  assert.doesNotMatch(data.draftText,/117/);
  assert.match(data.referenceNote,/حُذفت/);
});
