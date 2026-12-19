'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../api/free-ask.js');

async function run(t, body, replies) {
  const calls = [], events = [];
  const old = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'local-test';
  t.after(() => {
    if (old === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = old;
  });
  t.mock.method(globalThis,'fetch',async (_url,options) => {
    calls.push(JSON.parse(options.body));
    const reply = replies[calls.length - 1];
    assert.ok(reply, 'unexpected provider call');
    return Response.json({status:'completed',output_text:JSON.stringify(reply)});
  });
  const req = {method:'POST',headers:{accept:'application/x-ndjson'},body};
  const res = {setHeader(){},write(line){this.headersSent=true;events.push(JSON.parse(line));},end(){}};
  await handler(req,res);
  return {calls,events,result:events.at(-1)};
}

for (const [name,body] of Object.entries({
  initial:{query:'كيف حالك؟',interactive:true},
  noninteractive:{query:'ما اسمك؟'},
  atLimit:{query:'ما حقوقي؟',interactive:true,turns:Array.from({length:36},()=>({kind:'followup',question:'أخبرني بنكتة',answer:''}))},
  awaitingClarification:{query:'مستحقاتي',interactive:true,turns:[{kind:'clarification',question:'كم سنة عملت؟',answer:'ما أفضل مطعم؟'}]}
})) {
  test('conversational decision bypasses research: '+name,async t => {
    const {calls,events,result} = await run(t,body,[{action:'conversation',reply:'أنا مساعد أعراف القانوني.'}]);
    assert.equal(result.kind,'conversation');
    assert.deepEqual(events.filter(e=>e.event==='stage').map(e=>e.stage),['understand']);
    assert.equal(calls.length,1); assert.equal(calls[0].tools,undefined);
  });
}
test('a short case answer reaches the planner with its question, without an echo',async t=>{
  const turn={kind:'clarification',question:'كم سنة عملت؟',answer:'عشر سنوات'};
  const {calls,result} = await run(t,{query:'مستحقاتي',turns:[turn],interactive:true},
    [{action:'ask',open_facts:[{key:'ending',question:'كيف انتهى العقد؟',impact:'critical',state:'missing'}]}]);
  const input=JSON.parse(calls[0].input);
  assert.equal(input.latest,turn.answer); assert.equal(input.conversation[0].question,turn.question);
  assert.equal(result.kind,'clarification'); assert.equal(result.acknowledgment,undefined);
  assert.equal(calls.length,1);
});
test('a revised earlier fact is the current message and keeps the intervening history',async t=>{
  const turns=[{kind:'clarification',question:'كم سنة؟',answer:'اثنتان'},{kind:'clarification',question:'كيف انتهى العقد؟',answer:'بإشعار'}];
  const {calls}=await run(t,{query:'استقلت',turns,revision:'اثنتان',revisionIndex:0,interactive:true},
    [{action:'ask',open_facts:[{key:'sender',question:'من أرسل الإشعار؟',impact:'critical',state:'missing'}]}]);
  const input=JSON.parse(calls[0].input);
  assert.equal(input.latest,'اثنتان');assert.equal(input.revised_turn_index,0);assert.equal(input.conversation.length,2);
});

const ready = {action:'answer',open_facts:[],research_topics:['نظام العمل شخص_سري 12345']};
const researchFact = {key:'service.notice',issue:'أثر الإشعار',state:'missing',impact:'critical',
  question:'هل استلمت إشعار الإنهاء؟',reason:'يحدد الإجراء المتاح.'};
test('a pending question stays in intake even when a research scope is proposed',async t=>{
  const {calls,events,result} = await run(t,{query:'راجعت عقدي',interactive:true},
    [{...ready,action:'ask',open_facts:[researchFact],mantuq_scope:'statutes'}]);
  assert.equal(result.kind,'clarification');
  assert.deepEqual(events.filter(e=>e.event==='stage').map(e=>e.stage),['understand']);
  assert.equal(calls.length,1);
  assert.equal(calls[0].tools,undefined);
});
test('the final answer cannot reopen intake, even on legacy reply shapes',async t=>{
  const {calls,result}=await run(t,{query:'راجعت عقدي',interactive:true},
    [ready,{kind:'clarification',clarification:researchFact,answer:'افحص تاريخ الإشعار.'}]);
  assert.equal(result.kind,'answer');
  assert.equal(calls[1].text.format.schema.properties.clarification,undefined);
  assert.deepEqual(JSON.parse(calls[1].input).analysis_plan.research_topics,['نظام العمل']);
  assert.equal(calls[1].store,false);
});
test('late question cannot reopen a skipped fact and uses its conditional alternative',async t=>{
  const turn={kind:'clarification',topic:researchFact.key,question:researchFact.question,answer:'لا أعرف',skipped:true};
  const {result,calls} = await run(t,{query:'عقدي',turns:[turn],interactive:true},
    [ready,{kind:'clarification',clarification:researchFact,answer:'تتوقف النتيجة على إثبات الإشعار.'}]);
  assert.equal(result.kind,'answer');assert.equal(calls.length,2);
  assert.match(result.content,/تتوقف النتيجة/);
});
test('malformed planning gets exactly one repair, never an accidental analysis',async t=>{
  const {calls,result} = await run(t,{query:'حقوقي',interactive:true},[{action:'ask'},{action:'ask'}]);
  assert.equal(calls.length,2);assert.equal(result.code,'intake');
});

test('an independent followup starts new analysis without unrelated documents',async t=>{
  const {calls}=await run(t,{query:'قضيتي الأولى',document:'مرفق القضية الأولى',interactive:true,
    turns:[{kind:'followup',question:'سؤال مستقل عن الإيجار',answer:'تقرير القضية الأولى'}]},
    [{...ready,case_start_turn:0,use_document:false},{kind:'answer',answer:'تحليل الإيجار.'}]);
  const input=JSON.parse(calls[1].input);
  assert.equal(input.query,'سؤال مستقل عن الإيجار');assert.equal(input.document,'');assert.deepEqual(input.conversation,[]);
});

test('research cannot ask for a fact already established from the document',async t=>{
  const plan={...ready,known_facts:[{key:researchFact.key,fact:'يثبت المستند الإشعار',source:'document'}]};
  const {result}=await run(t,{query:'اشرح الأثر',interactive:true},[plan,
    {kind:'clarification',clarification:researchFact,answer:'يتوقف الأثر على تاريخ السريان.'}]);
  assert.equal(result.kind,'answer');
});
