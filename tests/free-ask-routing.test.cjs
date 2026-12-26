'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../api/free-ask.js');

let clientId = 0;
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
  const req = {method:'POST',socket:{remoteAddress:'192.0.2.'+(++clientId)},headers:{accept:'application/x-ndjson'},body};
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

const termFact = {key:'نوع العقد',issue:'طبيعة العقد',state:'missing',impact:'material',
  question:'هل عقدك محدد المدة؟',choices:['محدد','غير محدد']};
const payFact = {key:'الأجر',issue:'حساب المستحقات',state:'missing',impact:'material',
  question:'كم كان أجرك الأخير؟'};

test('intake shows only the decisive question but remembers other relevant gaps', async t=>{
  const {calls,result}=await run(t,{query:'انتهت خدمتي وأريد حساب مستحقاتي',interactive:true},
    [{decision:{action:'ask',open_facts:[{...termFact,question:''},researchFact,{...payFact,question:''}]}}]);
  assert.equal(result.question,researchFact.question);
  assert.deepEqual(result.pendingTopics,[termFact.key,payFact.key]);
  assert.equal(calls.length,1);
  assert.equal(calls[0].tools,undefined);
});

test('a partial reply cannot accidentally drop a deferred fact or start research',async t=>{
  const turns=[{kind:'clarification',question:researchFact.question,topic:researchFact.key,answer:'نعم'}];
  const {calls,result}=await run(t,{query:'أريد حساب تعويض الإنهاء',turns,interactive:true,pendingTopics:[termFact.key]},
    [{...ready,mantuq_scope:'statutes'}, {action:'ask',open_facts:[termFact]}]);
  assert.deepEqual(JSON.parse(calls[0].input).pending_topics,[termFact.key]);
  assert.deepEqual(JSON.parse(calls[1].input).repair.unaccounted_topics,[termFact.key]);
  assert.equal(result.question,termFact.question);
  assert.ok(calls.every(c=>c.text.format.name==='aaraf_intake' && !c.tools));
});

test('not knowing one fact leaves other questions open even after several replies',async t=>{
  const turns = [['كيف انتهى العقد؟','بقرار من الشركة'],['كم سنة عملت؟','ثلاث سنوات'],
    [termFact.question,'محدد'],[researchFact.question,'لا أعرف']].map(([question,answer])=>({kind:'clarification',question,answer}));
  const {calls,result}=await run(t,{query:'أريد حساب تعويضي',interactive:true,turns,pendingTopics:[payFact.key]},
    [{...ready,open_facts:[researchFact,payFact]}]);
  assert.equal(result.question,payFact.question);
  assert.equal(calls.length,1);
  assert.equal(calls[0].tools,undefined);
});

test('evidence and a narrowed request can settle multiple gaps without further questions', async t=>{
  const {calls,result}=await run(t,{query:'احسب التعويض',interactive:true,document:'العقد محدد المدة',
    turns:[{kind:'clarification',question:researchFact.question,answer:'نعم وأريد فقط معرفة أصل الحق'}],
    pendingTopics:[termFact.key,payFact.key]},
    [{...ready,factual_basis:'described',known_facts:[{key:termFact.key,fact:'محدد',source:'document'}],
      irrelevant_keys:[payFact.key]}, {answer:'شرح للمسألة.'}]);
  assert.equal(result.kind,'answer');
  assert.equal(calls.length,2);
});

test('a personal assessment with no factual basis must be reconsidered', async t=>{
  const {calls,result}=await run(t,{query:'هل أستحق الحضانة؟',interactive:true},
    [{...ready,factual_basis:'described',known_facts:[]},
     {action:'ask',open_facts:[{key:'العمر',question:'كم عمر الطفل؟',state:'missing',impact:'critical'}]}]);
  assert.equal(result.question,'كم عمر الطفل؟');
  assert.equal(calls.length,2);
});

test('mobile chat carries deferred topics through a social aside, then clears them after the report', {
  skip:!process.env.AARAF_CHROMIUM && 'Set AARAF_CHROMIUM for browser tests'
},async t=>{
  const {chromium}=require('playwright-core');
  const path=require('node:path');
  const browser=await chromium.launch({executablePath:process.env.AARAF_CHROMIUM,args:['--no-sandbox','--disable-gpu']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:'reduce'});
  page.setDefaultTimeout(6000);
  const payloads=[], errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const responses=[
    {kind:'clarification',topic:researchFact.key,question:researchFact.question,pendingTopics:[termFact.key,payFact.key]},
    {kind:'conversation',text:'أهلاً بك'},
    {kind:'clarification',topic:termFact.key,question:termFact.question,pendingTopics:[payFact.key],choices:termFact.choices},
    {kind:'clarification',topic:payFact.key,question:payFact.question,pendingTopics:[]},
    {kind:'answer',content:'<p>نتيجة اختبار المحادثة</p>',sources:[]},
    {kind:'conversation',text:'شكراً لك'}
  ];
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.hostname!=='test.local') return route.abort();
    if(url.pathname!=='/api/free-ask')return route.fulfill({path:path.join(__dirname,'..',url.pathname)});
    payloads.push(route.request().postDataJSON());
    return route.fulfill({json:responses.shift()});
  });
  await page.goto('https://test.local/free-assistant.html#chat');
  for(const reply of ['أريد حساب مستحقاتي','كيف حالك؟','نعم','محدد','خمسة آلاف','شكراً']){
    if(reply==='محدد') await page.locator('#choices .chip').first().tap();
    else {
      await page.fill('#entry',reply);
      await page.tap('#send');
    }
    await page.locator('#composer').waitFor();
  }
  assert.deepEqual(payloads.map(p=>p.pendingTopics),[[],[termFact.key,payFact.key],
    [termFact.key,payFact.key],[payFact.key],[],[]]);
  assert.deepEqual(payloads[4].turns.map(turn=>turn.answer),['نعم','محدد','خمسة آلاف']);
  assert.equal(await page.locator('.handoff a').getAttribute('href'),'cases.html');
  assert.deepEqual(errors,[]);
});

test('short intake keeps each distinct deferred topic even with a compact planner response',async t=>{
  const {calls,result}=await run(t,{query:'انتهت خدمتي',interactive:true,
    pendingTopics:['نوع العقد','الأجر','تاريخ الإنهاء']},
    [{decision:{action:'ask',next:termFact,closed:['الأجر'],deferred:['الأجر','نوع العقد','المدة','المدة']}}]);
  assert.equal(calls.length,1);
  assert.equal(calls[0].tools,undefined);
  assert.equal(result.question,termFact.question);
  assert.deepEqual(result.pendingTopics,['المدة','تاريخ الإنهاء']);
  const ask=calls[0].text.format.schema.properties.decision.anyOf[1];
  assert.ok(ask.required.includes('next'));
  assert.ok(!ask.required.includes('known_facts'));
});

test('a repeated compact question about an unknown fact is reconsidered before analysis',async t=>{
  const {result,calls}=await run(t,{interactive:true,query:'أريد حساب مستحقاتي',
    turns:[{kind:'clarification',topic:termFact.key,question:termFact.question,answer:'لا أعرف'}]},
    [termFact,payFact].map(next=>({decision:{action:'ask',next,deferred:[],closed:[]}})));
  assert.equal(result.question,payFact.question);
  assert.ok(calls.every(c=>!c.tools));
});

const separation = {
  query:'أريد المطالبة بتعويض بسبب رسائل أدت إلى انفصالنا',interactive:true,
  turns:[
    {kind:'clarification',topic:'messages',question:'هل عندك نسخة من الرسائل أو دليل آخر على ما أرسله لزوجتك؟',answer:'صورت المحادثات'},
    {kind:'clarification',topic:'divorce',question:'هل وقع الطلاق بينكما، أم أن الانفصال حتى الآن دون طلاق؟',answer:'وقع الطلاق'}
  ],
  pendingTopics:['damage']
};
const contentFact = {key:'messages',issue:'مضمون الرسائل',state:'missing',impact:'critical',
  question:'ماذا ورد في الرسائل؟',alternative:'',reason:'لتحديد طبيعة التصرف.',choices:[]};
const askPlan = (next,other) => ({decision:{action:'ask',case_start_turn:-1,use_document:false,
  next,deferred:[],closed:[],other}});

test('a distinct question about the contents of existing evidence survives a reused key',async t=>{
  const {result,calls,events}=await run(t,separation,[
    askPlan(contentFact),askPlan({...contentFact,distinct:true},null)
  ]);
  assert.equal(calls.length,2);
  const retry=JSON.parse(calls[1].input);
  assert.equal(retry.latest,'وقع الطلاق');
  assert.equal(retry.repair.reason,'repeated_topic');
  assert.equal(retry.conversation[0].answer,'صورت المحادثات');
  assert.ok(calls.every(c=>!c.tools));
  assert.deepEqual(events.filter(e=>e.event==='stage').map(e=>e.stage),['understand']);
  assert.equal(result.kind,'clarification');
  assert.equal(result.question,contentFact.question);
  assert.notEqual(result.topic,'messages');
  assert.deepEqual(result.pendingTopics,['damage']);
});

test('a repeated divorce question is blocked even when marked distinct and is not requeued',async t=>{
  const previous=separation.turns[1];
  const repeat={...contentFact,key:previous.topic,question:previous.question};
  const other={...contentFact,key:'message_content',distinct:true};
  const {result,calls}=await run(t,separation,[askPlan(repeat),askPlan({...repeat,distinct:true},other)]);
  assert.equal(result.question,other.question);
  assert.deepEqual(result.pendingTopics,['damage']);
  assert.equal(calls.length,2);
  const ask=calls[1].text.format.schema.properties.decision.anyOf[1];
  assert.ok(ask.required.includes('other'));
  assert.ok(ask.properties.next.required.includes('distinct'));
});

test('a targeted review accounts for renamed and unknown issues without losing uncertainty',async t=>{
  const plan={...ready,known_facts:[{key:'separation_status',fact:'وقع الطلاق',source:'client'}],
    research_topics:[],mantuq_scope:'none',factual_basis:'described'};
  const {result,calls}=await run(t,{...separation,pendingTopics:['divorce','damage']},[
    {decision:plan},{decision:{...plan,review:{t0:'established',t1:'unknown'}}},
    {answer:'يلزم تقدير الضرر في ضوء ما يمكن إثباته.'}
  ]);
  assert.equal(result.kind,'answer');
  assert.deepEqual(JSON.parse(calls[1].input).repair.unaccounted_topics,['divorce','damage']);
  const review=calls[1].text.format.schema.properties.decision.anyOf[2].properties.review;
  assert.deepEqual(review.required,['t0','t1']);
  assert.equal(review.additionalProperties,false);
  const analysis=JSON.parse(calls[2].input).analysis_plan;
  assert.equal(analysis.conditional,true);
  assert.deepEqual(analysis.unresolved.map(f=>[f.key,f.state]),[['damage','unknown']]);
  assert.deepEqual(analysis.known_facts,plan.known_facts);
});

test('explicitly skipped facts stay closed when a repair claims a new question',async t=>{
  const body={...separation,turns:[{...separation.turns[0],answer:'لا أعرف',skipped:true}]};
  const other={...contentFact,key:'damage',question:'ما الضرر الذي وقع عليك؟',distinct:true};
  const {result,calls}=await run(t,body,[askPlan(contentFact),askPlan({...contentFact,distinct:true},other)]);
  assert.equal(result.question,other.question);
  assert.ok(calls.every(c=>!c.tools));
});
