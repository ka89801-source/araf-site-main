'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright-core');

const root = path.resolve(__dirname, '..');
const host = 'araf-site-main-git-dev-aaraf-ai-v1-ka89801-sources-projects.vercel.app';
const options = {skip: !process.env.AARAF_CHROMIUM && 'Set AARAF_CHROMIUM for browser tests'};

async function openBrowser(t) {
  const browser = await chromium.launch({executablePath:process.env.AARAF_CHROMIUM, args:['--no-sandbox','--disable-gpu']});
  t.after(() => browser.close());
  return browser;
}

async function fixture(browser, width, reducedMotion = 'no-preference') {
  const page = await browser.newPage({viewport:{width,height:844},hasTouch:width < 600,isMobile:width < 600,reducedMotion});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(7000);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== host) return route.abort();
    if (url.search==='?capabilities=1') return route.fulfill({json:{attachments:true}});
    return route.fulfill({path:path.join(root,url.pathname)});
  });
  return {page,errors};
}

test('team fragment stays in position through delayed scripts, portraits and page load', options, async t => {
  const browser = await openBrowser(t);
  for (const width of [390,768,1366]) {
    const {page,errors} = await fixture(browser,width);
    const roster = Promise.withResolvers();
    const comments = Promise.withResolvers();
    await page.route('**/lawyers/roster.js', async route => {await roster.promise; await route.fallback();});
    await page.route('https://cdn.jsdelivr.net/**', async route => {await comments.promise; await route.abort();});
    await page.addInitScript(() => {
      window.positions = [];
      function sample() {
        if (document.querySelector('.wl-hero') && getComputedStyle(document.body).opacity === '1') {
          window.positions.push(scrollY);
        }
        requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    });
    await page.goto('https://' + host + '/home.html#lawyers',{waitUntil:'commit'});
    const team = page.locator('#lawyers');
    await page.waitForFunction(() => document.readyState === 'interactive' && window.positions.length >= 3);
    const before = await team.boundingBox();
    assert.ok(before && before.y >= 0 && before.y < 300);
    roster.resolve();
    await team.locator('img').first().waitFor();
    await team.locator('img').evaluateAll(images => Promise.all(images.map(i => i.decode())));
    comments.resolve();
    await page.waitForLoadState('load');
    await page.waitForTimeout(450);
    const positions = await page.evaluate(() => window.positions);
    assert.ok(Math.min(...positions) > 0, 'no frame at the top before opening the strip');
    assert.ok(Math.max(...positions) - Math.min(...positions) <= 1, 'no second scroll on load');
    const after = await team.boundingBox();
    assert.ok(Math.abs(before.y - after.y) <= 1 && after.y + after.height <= 844);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('a failed roster does not leave a placeholder or disable the home page', options, async t => {
  const browser = await openBrowser(t);
  const {page,errors} = await fixture(browser,390);
  await page.route('**/lawyers/roster.js', route => route.abort());
  await page.goto('https://' + host + '/home.html#lawyers');
  assert.equal(await page.locator('#lawyers').isVisible(),false);
  assert.equal(await page.evaluate(() => scrollY),0);
  await page.locator('#legalProblemButton').click();
  assert.ok(await page.locator('#homeOrderModal').isVisible());
  await page.locator('#homeAttachments').waitFor({state:'visible'});
  assert.match(await page.locator('label[for=homeAttachments]').textContent(),/PDF/);
  assert.deepEqual(errors, []);
});

test('both welcome lines are readable in sequence and the home title appears before the comments SDK', options, async t => {
  const browser = await openBrowser(t);
  await Promise.all(['no-preference','reduce'].map(async motion => {
    const {page,errors} = await fixture(browser,390,motion);
    const comments = Promise.withResolvers();
    await page.route('https://cdn.jsdelivr.net/**', async route => {
      await comments.promise;
      await route.fulfill({contentType:'text/javascript',body:
        'window.supabase={createClient(){window.commentsReady=true;return null}}'});
    });
    await page.goto('https://' + host + '/index.html');
    await page.waitForFunction(() => !document.body.classList.contains('swap') &&
      Array.from(document.querySelectorAll('.tagline .w')).every(el => getComputedStyle(el).opacity === '1') &&
      document.querySelector('.tagline') && getComputedStyle(document.querySelector('.subline')).opacity === '0');
    await page.waitForFunction(() => document.querySelector('.subline') &&
      getComputedStyle(document.querySelector('.subline')).opacity === '1' &&
      getComputedStyle(document.querySelector('.tagline')).opacity === '0');
    await page.waitForURL('**/home.html',{waitUntil:'commit'});
    await page.waitForFunction(() => document.querySelector('.wl-hero-title') &&
      getComputedStyle(document.querySelector('.wl-hero-title')).opacity === '1');
    assert.equal(await page.evaluate(() => scrollY),0);
    comments.resolve();
    await page.waitForLoadState('load');
    assert.ok(await page.evaluate(() => window.commentsReady));
    assert.deepEqual(errors, []);
  }));
});

test('one touch opens the legal problem form even before parsing finishes or when analytics fails', options, async t => {
  const browser = await openBrowser(t);
  for (const mode of ['normal','loading','analytics']) {
    await t.test(mode,async () => {
      const {page,errors} = await fixture(browser,390,mode==='loading'?'reduce':'no-preference');
      const hold = Promise.withResolvers();
      try {
        if(mode==='loading'){
          const html = require('node:fs').readFileSync(path.join(root,'home.html'),'utf8');
          await page.route('**/home.html', route => route.fulfill({contentType:'text/html',
            body:html.replace('<section class="wl-team"', '<script src="/delay.js"></script><section class="wl-team"')}));
          await page.route('**/delay.js',async route => {await hold.promise;await route.fulfill({body:''});});
        }
        await page.goto('https://'+host+'/home.html',{waitUntil:mode==='loading'?'commit':'load'});
        if(mode==='analytics') await page.evaluate(()=>{
          const push = dataLayer.push.bind(dataLayer);
          dataLayer.push = e => {if(e.event==='legal_problem_start')throw Error('analytics unavailable');return push(e)};
        });
        await page.locator('#legalProblemButton').tap();
        hold.resolve();
        await page.waitForLoadState();
        assert.ok(await page.locator('#homeOrderModal').isVisible());
  await page.locator('#homeAttachments').waitFor({state:'visible'});
  assert.match(await page.locator('label[for=homeAttachments]').textContent(),/PDF/);
        assert.equal(await page.evaluate(()=>document.activeElement.id),'homeDetails');
        assert.equal(await page.evaluate(()=>dataLayer.filter(e=>e.event==='service_form_open').length),1);
        assert.deepEqual(errors,[]);
      } finally {hold.resolve();await page.close();}
    });
  }
});

test('legal pages share styles and internal navigation skips the landing animation', options, async t => {
  const browser=await openBrowser(t);
  for(const width of [320,390,1366]){
    const {page,errors}=await fixture(browser,width,'reduce');
    const base='https://'+host+'/';
    const visits=[];
    page.on('framenavigated',f=>{if(f===page.mainFrame())visits.push(new URL(f.url()).pathname);});
    const follow=async (selector,file)=>{
      await Promise.all([page.waitForURL(base+file+'.html'),page.locator(selector).first().evaluate(a=>a.click())]);
    };
    let styles;
    for(const file of ['terms','privacy']){
      await page.goto(base+file+'.html');
      assert.doesNotMatch(await page.locator('main').innerText(),/مسودة|تنتظر اعتماد/);
      const layout=await page.evaluate(()=>{
        const card=getComputedStyle(document.querySelector('.terms-card'));
        return [card.borderRadius,card.padding,card.backgroundColor,getComputedStyle(document.querySelector('h1')).fontFamily];
      });
      assert.notEqual(layout[0],'0px');
      if(styles)assert.deepEqual(layout,styles);
      styles=layout;
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await follow('.back-link','home');
    }
    for(const file of ['services','cases']){
      await follow('a[href="'+file+'.html"]',file);
      await follow('[data-previous-page]','home');
      await follow('a[href="choose-service.html"]','choose-service');
      await follow('a[href="'+file+'.html"]',file);
      await follow('[data-previous-page]','choose-service');
      await follow('.brand','home');
    }
    for(const file of ['home','about','all-services','choose-service','services','cases']){
      await page.goto(base+file+'.html');
      assert.equal(await page.locator('.brand-sub,.wl-brand-tag').first().evaluate(e=>getComputedStyle(e).letterSpacing),'normal');
    }
    assert.ok(!visits.some(url=>['/','/index.html','/platform'].includes(url)));
    assert.deepEqual(errors,[]);
    await page.close();
  }
});

test('WhatsApp follows page and dialog state, browse opens both service groups', options, async t => {
  const browser=await openBrowser(t);
  for(const width of [390,1366]){
    const {page,errors}=await fixture(browser,width);
    const visit=file=>page.goto('https://'+host+'/'+file+'.html');
    const link=page.locator('#arafWhatsapp');
    const press=async selector=>{
      const control=page.locator(selector).first();
      if(width<600)await control.tap();else await control.click();
    };
    for(const file of ['index','about','privacy','terms','choose-service','login','payment','services','cases','home']){
      await visit(file);
      assert.equal(await link.count(),1,file);
      assert.equal(await link.isVisible(),true,file);
      assert.equal(new URL(await link.getAttribute('href')).pathname,'/966536448868');
      assert.ok(await link.evaluate(el=>{
        const box=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
      }),file);
      if(file==='cases'||file==='services'){
        await press('button.order-btn[onclick^="openOrder"]');
        assert.equal(await link.isVisible(),false);
        await press('#orderModal [onclick="closeOrder()"]');
        assert.equal(await link.isVisible(),true);
      }
    }
    await press('#legalProblemButton');
    assert.equal(await link.isVisible(),false);
    await press('.home-order-close');
    assert.equal(await link.isVisible(),true);
    await press('.wl-hero-actions a[href="all-services.html"]');
    await page.waitForURL('**/all-services.html');
    assert.equal(await link.isVisible(),true);
    assert.equal(await page.locator('[data-filter="all"].active').count(),1);
    for(const group of ['direct','case']){
      const cards=page.locator('.service-card[data-group="'+group+'"]:visible');
      assert.ok(await cards.count()>0);
      await press('.service-card[data-group="'+group+'"] .request-btn');
      assert.equal(await link.isVisible(),false);
      await press('#orderModal [onclick="closeOrder()"]');
      assert.equal(await link.isVisible(),true);
    }
    await visit('free-assistant');
    assert.equal(await link.count(),0);
    assert.deepEqual(errors,[]);
    await page.close();
  }
});

test('home support opens from the menu and card, retries through support only, and custom quotes stay separate',options,async t=>{
  const browser=await openBrowser(t);
  for(const width of [320,390,1366]){
    const {page,errors}=await fixture(browser,width,'reduce');
    const calls=[];
    await page.route('**/api/support',route=>{
      calls.push(route.request().postDataJSON());
      if(calls.length===1)return route.fulfill({status:503,json:{error:'حاول مرة أخرى'}});
      return route.fulfill({json:{success:true,request:{id:'test'}}});
    });
    const press=async selector=>width<600?page.tap(selector):page.click(selector);
    await page.goto('https://'+host+'/home.html');
    await press('#wlMenuBtn');
    await press('#wlPagesDropdown [data-open-support]');
    assert.equal(await page.getAttribute('#wlMenuBtn','aria-expanded'),'false');
    assert.equal(await page.isVisible('#supportModal'),true);
    assert.equal(await page.isVisible('#arafWhatsapp'),false);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#supportModal',{state:'hidden'});
    await press('#support .support-btn');
    await page.fill('#supportName','اختبار');
    await page.fill('#supportPhone','+966500000000');
    await page.fill('#supportProblem','اختبار محلي');
    await press('#supportSubmit');
    await page.locator('#supportMsg.error').waitFor();
    assert.equal(await page.inputValue('#supportProblem'),'اختبار محلي');
    await press('#supportSubmit');
    await page.locator('#supportMsg').filter({hasText:'بنجاح'}).waitFor();
    assert.equal(calls.length,2);
    assert.deepEqual(calls[0],calls[1]);
    assert.equal(calls[0].phone,'0500000000');
    assert.equal(calls[0].problem,'اختبار محلي');
    await press('#supportModal button.home-order-close');
    assert.equal(await page.isVisible('#arafWhatsapp'),true);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.goto('https://'+host+'/all-services.html');
    for(const selector of ['.custom-link.primary','.custom-link.secondary']){
      await press(selector);
      assert.equal(await page.innerText('#selectedPrice'),'السعر يحدد بعد المراجعة');
      assert.equal(await page.innerText('#footerPrice'),'يحدد بعد المراجعة');
      const styles=await page.locator('.order-total > *').evaluateAll(nodes=>nodes.map(n=>{
        const s=getComputedStyle(n);
        return [s.fontSize,s.fontWeight,s.fontFamily,s.color];
      }));
      assert.deepEqual(styles[0],styles[1]);
      assert.ok(await page.locator('.selected-service').evaluate(el=>el.scrollWidth<=el.clientWidth));
      await press('#orderModal [onclick="closeOrder()"]');
    }
    await press('.service-card .request-btn');
    assert.equal(await page.innerText('#priceLabel'),'المبلغ المستحق:');
    assert.match(await page.innerText('#selectedPrice'),/ر\.س/);
    assert.deepEqual(errors,[]);
    await page.close();
  }
});
