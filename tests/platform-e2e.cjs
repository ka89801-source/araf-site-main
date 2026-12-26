'use strict';
const path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const root=path.resolve(__dirname,'..');
const prices=require('../service-prices.js');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.AARAF_CHROMIUM, args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']});
 try{for(const width of [390,1366]){
  const p=await browser.newPage({viewport:{width,height:850},reducedMotion:'reduce'});p.setDefaultTimeout(4500);
  const errors=[],calls=[];let fail=false;
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',async d=>d.dismiss());
  await p.route('**/*',async r=>{
    const u=new URL(r.request().url());if(u.host!=='test.local')return r.abort();
    if(u.search==='?capabilities=1')return r.fulfill({json:{attachments:true}});
    if(u.pathname.startsWith('/api/')){
      const req=r.request();
      const data=await require('../lib/intake-upload.cjs').readUpload({headers:req.headers(),
        body:req.headers()['content-type'].startsWith('multipart/')?req.postDataBuffer():req.postDataJSON()});
      calls.push({path:u.pathname,data});
      if(fail){fail=false;return r.abort();}
      return r.fulfill({json:{success:true,request:{id:String(calls.length)}}});
    }
    return r.fulfill({path:path.join(root,u.pathname)});
  });
  const go=f=>p.goto('https://test.local/'+f+'.html',{waitUntil:'domcontentloaded'});
  const click=s=>p.locator(s).first().evaluate(e=>e.click());
  const fill=async(s,v)=>p.locator(s).fill(v);
  for(const [f,selector,close,submit,input,phone,details,file,success] of [
    ['home','.wl-price-btn','closeHomeOrder','#homeOrderForm [type=submit]','#homeFullName','#homePhone','#homeDetails','#homeAttachments','#homeOrderSuccess'],
    ['services','button[onclick^=openOrder]','closeOrder','#orderForm [type=submit]','#fullName','#phone','#details','#attachments','#orderSuccessModal'],
    ['cases','.order-btn','closeOrder','#submitBtn','#customerName','#customerPhone','#caseDetails','#caseAttachments','#caseSuccessModal'],
    ['all-services','.request-btn','closeOrder','#orderSubmit','#fullName','#phone','#details','#attachments','#successModal']]){
    await go(f);
    const count=await p.locator(selector).count();assert.ok(count>=4);
    for(let i=0;i<count;i++){await p.locator(selector).nth(i).evaluate(e=>e.click());await p.evaluate(name=>window[name](),close);}
    await click(selector);await fill(input,'اختبار محلي');await fill(phone,width===390?'+966 50 123 4567':'٠٥٠١٢٣٤٥٦٧');await fill(details,'بيانات وهمية');
    if(file)await p.locator(file).setInputFiles({name:'sample.pdf',mimeType:'application/pdf',buffer:Buffer.from('fixture-transport')});
    if(f==='home'){
      await fill(phone,'+966500');
      const before=calls.length;
      await click(submit);
      await p.waitForFunction(()=>!document.querySelector('#homeOrderForm [type=submit]').disabled);
      assert.equal(calls.length,before);
      assert.equal(await p.locator(file).evaluate(e=>e.files.length),1);
      await fill(phone,'+966501234567');
      fail=true;await click(submit);await p.waitForFunction(()=>!document.querySelector('#homeOrderForm [type=submit]').disabled);}
    await click(submit);await p.waitForFunction(s=>document.querySelector(s).classList.contains('show'),success);
    const data=calls.at(-1).data;assert.equal(data.customer_phone,'0501234567');assert.ok(Object.hasOwn(prices,data.service_name));assert.ok(data.submission_id);
    if(file)assert.equal(Buffer.from(data.attachments[0].data,'base64').toString(),'fixture-transport');
    if(f==='home')assert.equal(data.submission_id,calls.at(-2).data.submission_id);
    assert.equal(await p.evaluate(()=>window.dataLayer.filter(d=>d.event==='service_request_submitted').length),1);
    console.log('PASS',width,f,count,'order buttons and confirmed submission');
  }
  for(const f of ['services','cases'])for(const mode of ['custom','support']){
    await go(f);await p.evaluate(([f,m])=>window.openSupportModal(m==='support'?'support':f==='cases'?'custom-case':'custom'),[f,mode]);
    await fill('#supportName','تجربة');await fill('#supportPhone','0501234567');await fill('#supportProblem','اختبار');
    const customFiles=p.locator('#customAttachments');
    assert.equal(await customFiles.isVisible(),mode==='custom');
    if(mode==='custom')await customFiles.setInputFiles({name:'test.pdf',mimeType:'application/pdf',buffer:Buffer.from('fixture')});
    await click('#supportSubmit');await p.waitForFunction(()=>document.querySelector('#supportMsg').textContent.includes('بنجاح'));
    assert.equal(calls.at(-1).path,mode==='support'?'/api/support':'/api/create-service-request');
    assert.equal(calls.at(-1).data.attachments?.[0].name,mode==='custom'?'test.pdf':undefined);
    console.log('PASS',width,f,mode);
  }
  await go('all-services');
  await click('[data-filter="case"]');
  assert.equal(await p.locator('.service-card[data-group="direct"]:visible').count(),0);
  await click('[data-filter="all"]');
  await fill('#serviceSearch','مراجعة عقد');
  assert.equal(await p.locator('.service-card:visible').count(),1);
  await fill('#serviceSearch','xyz-absent');
  assert.ok(await p.locator('#emptyState').isVisible());
  await fill('#serviceSearch','');
  for(const which of ['openCustomCaseOrder','openCustomDirectOrder']){
    await p.evaluate(fn=>window[fn](),which);
    await fill('#fullName','تجربة');await fill('#phone','0501234567');await fill('#details','اختبار');
    await click('#orderSubmit');await p.waitForFunction(()=>document.querySelector('#successModal').classList.contains('show'));
    assert.equal(prices[calls.at(-1).data.service_name],0);await p.evaluate(()=>closeSuccess());
  }
  assert.deepEqual(errors,[]);await p.close();
 }}finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
