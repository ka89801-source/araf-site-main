'use strict';
const {EventEmitter}=require('node:events'),{test}=require('node:test'),assert=require('node:assert/strict');
const handler=require('../api/free-ask');
async function invoke(t,provider,query,abort=false) {
  const original=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='test';
  t.after(()=>original===undefined?delete process.env.OPENAI_API_KEY:process.env.OPENAI_API_KEY=original);
  const records=[];
  t.mock.method(console,'info',(...args)=>records.push(args));
  t.mock.method(console,'error',()=>{});
  let count=0;
  t.mock.method(globalThis,'fetch',async(url,options)=>{count++;return provider(options);});
  const req=Object.assign(new EventEmitter(),{method:'POST',headers:{},body:{query,interactive:true}});
  const res=Object.assign(new EventEmitter(),{setHeader(){},status(n){this.code=n;return this;},json(x){this.result=x;this.writableEnded=true;}});
  const run=handler(req,res);
  if(abort)res.emit('close');
  await run;
  const metric=records.find(r=>r[0]==='aaraf.metrics');
  assert.ok(metric);assert.ok(!JSON.stringify(records).includes(query));
  return {count,result:res.result,metrics:JSON.parse(metric[1])};
}
test('model access rejection does not trigger a repair',async t=>{
  const r=await invoke(t,async()=>Response.json({error:{code:'model_not_found'}},{status:403}),'سر اختبار الوصول');
  assert.equal(r.count,1);assert.equal(r.result.code,'model_access');
});
test('truncated intake is retried once, preserving measured token usage',async t=>{
  const r=await invoke(t,async()=>Response.json({status:'incomplete',usage:{input_tokens:20,output_tokens:12}}),'سر اختبار الحدود');
  assert.equal(r.count,2);assert.equal(r.result.code,'incomplete');assert.equal(r.metrics.plan.input,40);
});
test('provider refusal is not retried as a malformed JSON response',async t=>{
  const r=await invoke(t,async()=>Response.json({status:'completed',output:[{content:[{type:'refusal'}]}]}),'سر اختبار الرفض');
  assert.equal(r.count,1);assert.equal(r.metrics.outcome,'provider_refused');
});
test('loss of the response connection cancels ongoing calls and logs no consultation',async t=>{
  const r=await invoke(t,opts=>new Promise((resolve,reject)=>opts.signal.addEventListener('abort',()=>reject(opts.signal.reason),{once:true})),'سر اختبار الإلغاء',true);
  assert.equal(r.result,undefined);assert.equal(r.metrics.outcome,'cancelled');assert.equal(r.count,1);
});

test('distinguishes exhausted credit from temporary provider throttling',async t=>{
  for (const [code,expected] of [['insufficient_quota','quota'],['rate_limit_exceeded','busy']]) {
    await t.test(code,async t=>{
      const r=await invoke(t,async()=>Response.json({error:{code}},{status:429}),'سؤال اختبار الرصيد');
      assert.equal(r.result.code,expected);
    });
  }
});

test('failed provider execution is distinct from a content refusal',async t=>{
  const r=await invoke(t,async()=>Response.json({status:'failed',error:{code:'server_error'}}),'سؤال اختبار التعطل');
  assert.equal(r.result.code,'provider');assert.equal(r.count,1);
});
