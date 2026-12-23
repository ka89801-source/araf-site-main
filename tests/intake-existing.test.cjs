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
  const rows=new Map(),posts=[],notices=[];
  const model={properties:{id:{format:'uuid'}}};
  t.mock.method(global,'fetch',async (url,o)=>{
    const u=new URL(url);
    if(u.host==='api.resend.com'){
      notices.push(JSON.parse(o.body));return new Response('',{status:502});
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
  return {send,rows,notices,order,posts,handler};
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
  assert.ok(!JSON.stringify(notices).includes(order.customer_phone));
});
test('original support and priced service tables remain separate; no silent file loss',async t=>{
  const {handler,send,rows,order,posts}=setup(t);
  const cap={setHeader(){},status(){return this;},json(data){this.data=data;}};
  await handler('service')({method:'GET',query:{capabilities:'1'},headers:{}},cap);
  assert.deepEqual(cap.data,{attachments:false});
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
