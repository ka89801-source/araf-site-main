'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {decideCase,researchProfile}=require('../api/_case-decision');
const fact=(key,question,extra={})=>({key,question,alternative:'',state:'missing',impact:'critical',issue:key,reason:'',choices:[],...extra});
const plan=(open_facts,extra={})=>({action:'answer',factual_basis:'described',open_facts,user_requests_finish:false,...extra});
const item=(history=[],interactive=true)=>({history,interactive});
const history=(topic,question,answer,skipped=false)=>({kind:'clarification',topic,question,answer,skipped});
test('critical fact overrides premature answer',()=>assert.equal(decideCase(plan([fact('end','من أنهى العقد؟')]),item()).route,'ask'));
test('one skipped question does not block other material facts',()=>assert.equal(decideCase(plan([fact('end','من أنهى العقد؟'),fact('date','متى انتهى العقد؟')]),item([history('end','من أنهى العقد؟','',true)])).clarification.topic,'date'));
test('unknown fact is not asked again',()=>assert.equal(decideCase(plan([fact('end','من أنهى العقد؟')]),item([history('end','من أنهى العقد؟','لا أعرف')])).conditional,true));
test('repeated question has alternative',()=>assert.equal(decideCase(plan([fact('end','من أنهى العقد؟',{alternative:'هل وصلك إشعار إنهاء من الشركة؟'})]),item([history('end','من أنهى العقد؟','وصلني خطاب')])).clarification.question,'هل وصلك إشعار إنهاء من الشركة؟'));
test('repeated question does not block another issue',()=>assert.equal(decideCase(plan([fact('end','من أنهى العقد؟'),fact('date','متى؟')]),item([history('end','من أنهى العقد؟','وصلني خطاب')])).clarification.topic,'date'));
test('minor facts never delay completion',()=>assert.deepEqual(decideCase(plan([fact('city','ما المدينة؟',{impact:'minor'})]),item()),{route:'analyze',conditional:false,unresolved:[]}));
test('label alone with no proposed facts requires repair',()=>assert.equal(decideCase(plan([],{factual_basis:'label_only'}),item()).route,'repair_plan'));
test('explicit finish returns conditional answer',()=>assert.equal(decideCase(plan([fact('end','من أنهى العقد؟')],{user_requests_finish:true}),item()).conditional,true));
test('noninteractive request receives conditional analysis',()=>assert.equal(decideCase(plan([fact('end','من أنهى العقد؟')]),item([],false)).conditional,true));
test('social turn remains social',()=>assert.equal(decideCase({action:'conversation'},item()).route,'conversation'));
test('malformed actionable question triggers repair',()=>assert.equal(decideCase(plan([fact('end','')]),item()).route,'repair_plan'));
test('complex profile has increased budget',()=>assert.ok(researchProfile({complexity:'complex'}).maxToolCalls>researchProfile({complexity:'simple'}).maxToolCalls));

test('unknown and declined variants close only their fact despite a changed key',()=>{
  for(const reply of ['ما أدري','لا أعلم','أفضل عدم الإفصاح','لا أرغب بالإفصاح']){
    const d=decideCase(plan([fact('changed','هل يمكنك توضيح تاريخ استلام إشعار الإنهاء؟'),fact('different','كيف حسب الأجر؟')]),
      item([history('date','ما هو تاريخ استلام إشعار الإنهاء؟',reply)]));
    assert.equal(d.clarification.topic,'different');
  }
});
test('a subsequent correction permits a question resolving a real conflict',()=>{
  const d=decideCase(plan([fact('date','أي تاريخ يخص تسليم الإشعار؟',{state:'conflict'})]),
    item([history('date','متى وصلت الرسالة؟','لا أعرف'),history('date','هل ظهر التاريخ؟','تاريخان مختلفان')]));
  assert.equal(d.route,'ask');
});
test('technical history ceiling does not imply factual readiness',()=>{
  assert.equal(decideCase(plan([fact('why','ما السبب؟')]),{history:[],interactive:true,totalTurns:36}).conditional,true);
});

test('a compound proposed question yields only its first question without unrelated options',()=>{
  const res=decideCase(plan([fact('ending','كيف انتهت العلاقة؟ ومتى حدث ذلك؟',{choices:['أمس','اليوم']})]),item());
  assert.equal(res.clarification.question,'كيف انتهت العلاقة؟');
  assert.deepEqual(res.clarification.choices,[]);
});

test('unknown sender does not preclude asking who received the same notice',()=>{
  const first='من الطرف الذي أرسل إشعار إنهاء عقد العمل؟';
  const second='من الطرف الذي تسلم إشعار إنهاء عقد العمل؟';
  const res=decideCase(plan([fact('recipient',second)]),item([history('sender',first,'لا أعرف')]));
  assert.equal(res.clarification?.question,second);
});
test('intake skips a settled documentary fact but can reconcile a real conflict',()=>{
  const established={known_facts:[{key:'notice',source:'document',fact:'وصل الإشعار'}]};
  const ask=fact('notice','هل وصلك الإشعار؟');
  const res=decideCase(plan([ask,fact('amount','كم المبلغ؟')],established),item());
  assert.equal(res.clarification?.topic,'amount');
  assert.equal(decideCase(plan([{...ask,state:'conflict'}],established),item()).route,'ask');
});
test('the research handoff preserves the reason why an unanswered fact is closed',()=>{
  const data=plan([fact('date','متى؟')]);
  for(const [answer,state] of [['ما أدري','unknown'],['لا أريد الإفصاح','declined']]){
    const result=decideCase(data,item([history('date','متى؟',answer)]));
    assert.equal(result.unresolved[0].state,state);
  }
});

test('a stale ask decision containing only settled or minor facts does not waste a repair turn',()=>{
  const p=plan([fact('salary','كم راتبك؟'),fact('city','ما المدينة؟',{impact:'minor'})],
    {action:'ask',known_facts:[{key:'salary',fact:'الأجر مذكور في العقد',source:'document'}]});
  assert.deepEqual(decideCase(p,item()),{route:'analyze',conditional:false,unresolved:[]});
});
test('invalid known facts request a bounded planning repair instead of crashing',()=>{
  for(const known_facts of [{},[null]]) assert.equal(decideCase(plan([],{known_facts}),item()).route,'repair_plan');
});
