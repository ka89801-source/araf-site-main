'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {randomUUID}=require('node:crypto');
const path=require('node:path');
const {unzipSync,strFromU8}=require('fflate');
const {chromium}=require('playwright-core');
const handler=require('../api/free-ask');
const catalog=require('../assistant-services');

test('responsive workspace • upload, compare, switch, edit, Word, print and reset',
  {skip:!process.env.AARAF_CHROMIUM,timeout:60000},async t=>{
  const browser=await chromium.launch({executablePath:process.env.AARAF_CHROMIUM,args:['--no-sandbox','--disable-gpu']});
  t.after(()=>browser.close());
  const page=await browser.newPage({reducedMotion:'reduce'});
  const errors=[],calls=[],requests=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(5000);
  const key=process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY='test';
  t.after(()=>key===undefined?delete process.env.OPENAI_API_KEY:process.env.OPENAI_API_KEY=key);
  // The only fake component is the model transport. Exercise the production request handler.
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');
    const body=JSON.parse(opts.body);
    calls.push(body);
    const plan=body.text.format.name==='aaraf_intake';
    const result=plan ? {action:'answer',open_facts:[],mantuq_scope:'none',has_source:true}
      :body.text.format.schema.properties.draft ? {answer:'',draft:'8. Delivery <10>\n٩. التسليم'}
      :{title:'فرق المدة',answer:'تغيّرت المدة.',impact:'تغيّر موعد التسليم.',negotiation:'راجع الموعد.'};
    return Response.json({status:'completed',output_text:JSON.stringify(result)});
  });
  await page.route('**/*',async r=>{
    const url=new URL(r.request().url());
    if(url.hostname!=='qa.test')return r.abort();
    if(url.pathname!=='/api/free-ask')return r.fulfill({path:path.join(__dirname,'..',url.pathname)});
    const body=r.request().postDataJSON(),headers={},chunks=[];
    requests.push(body);
    const res={code:200,status(n){this.code=n;return this;},setHeader(k,v){headers[k]=String(v);},
      json(data){headers['Content-Type']='application/json';chunks.push(Buffer.from(JSON.stringify(data)));},
      write(data){chunks.push(Buffer.from(data));},end(data){if(data)this.write(data);}};
    await handler({method:'POST',headers:{'x-forwarded-for':randomUUID(),accept:r.request().headers().accept},body},res);
    return r.fulfill({status:res.code,headers,body:Buffer.concat(chunks)});
  });
  const widths=[320,375,390,430,768,1366];
  const fit=async selector=>{
    const failures=await page.locator(selector).evaluateAll(nodes=>nodes.filter(n=>n.clientWidth&&(
      n.scrollWidth>n.clientWidth+2 || n.getBoundingClientRect().right>innerWidth+2 ||
      n.getBoundingClientRect().left< -2)).map(n=>n.id||n.className));
    assert.deepEqual(failures,[]);
  };
  await page.goto('https://qa.test/free-assistant.html');
  for(const width of widths){
    await page.setViewportSize({width,height:760});
    const ids=[];
    for(const b of await page.locator('#library .task-groups button').all()){
      await b.click();
      ids.push(...await page.locator('#library [data-service]').evaluateAll(items=>items.map(el=>el.dataset.service)));
      await fit('#gate,#library,.task-list button,.task-groups');
    }
    assert.deepEqual(ids.sort(),Object.keys(catalog).sort());
  }
  await page.setViewportSize({width:320,height:640});
  await page.locator('#library').getByText('العقود',{exact:true}).click();
  await page.click('#library [data-service="compare"]');
  await page.click('#attach');
  await fit('#uploadHelp');
  const [picker]=await Promise.all([page.waitForEvent('filechooser'),page.click('#chooseFiles')]);
  await picker.setFiles(['30','45','90'].map(day=>({name:day+'.txt',mimeType:'text/plain',buffer:Buffer.from('التسليم\n'+day)})));
  await page.locator('.file-chip').nth(2).waitFor();
  await page.locator('.file-chip button').first().click();
  assert.match(await page.innerText('#original'),/30/);
  await page.click('#reader .dismiss');
  await page.fill('#entry','قارن لصالح المشتري');
  await page.click('#send');
  await page.waitForSelector('.report');
  assert.deepEqual(await page.locator('ins').allTextContents(),['45','90']);
  assert.equal(requests.at(-1).service,'compare');
  for(const width of widths){
    await page.setViewportSize({width,height:760});
    await fit('#app,#scroll,.report,.ans-foot,.findings,.top-in,.dock');
  }
  await page.setViewportSize({width:320,height:640});
  await page.click('#taskMenu');
  await page.locator('#chooser').getByText('الصياغة',{exact:true}).click();
  await page.click('#chooser [data-service="translate"]');
  await page.fill('#entry','ترجم بند التسليم');
  await page.click('#send');
  const row=page.locator('.report').nth(1);
  await row.waitFor();
  assert.equal(requests.at(-1).documents.length,3);
  assert.equal(requests.at(-1).turns.length,1);
  assert.ok(calls.every(c=>!c.tools));
  await row.getByText('تحرير',{exact:true}).click();
  await fit('#editor,#manuscript,.edit-buttons');
  assert.equal(await page.inputValue('#manuscript'),'8. Delivery <10>\n٩. التسليم');
  await page.fill('#manuscript','Clause 8\nبند معدّل <script>');
  await page.click('#saveText');
  assert.match(await row.innerText(),/بند معدّل <script>/);
  const [download]=await Promise.all([page.waitForEvent('download'),row.getByText('Word').click()]);
  const xml=strFromU8(unzipSync(readFileSync(await download.path()))['word/document.xml']);
  assert.match(xml,/بند معدّل &lt;script&gt;/);
  assert.match(xml,/غير معتمدة/);
  await page.evaluate(()=>{window.print=()=>{};});
  await row.getByText('طباعة',{exact:true}).click();
  await page.emulateMedia({media:'print'});
  assert.equal(await page.locator('.report:visible').count(),1);
  assert.ok((await page.pdf()).length>1000);
  await page.emulateMedia({media:'screen'});
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.lawyer a').last().getAttribute('href'),'cases.html');
  await page.click('#restart');
  await page.click('[value=reset]');
  await page.waitForSelector('#library');
  assert.equal(await page.locator('.report,.file-chip').count(),0);
  assert.deepEqual(errors,[]);
});
