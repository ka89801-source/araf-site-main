'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const {chromium} = require('playwright-core');

const root = path.resolve(__dirname, '..');
const roster = fs.readFileSync(path.join(root, 'lawyers/roster.js'), 'utf8');
const options = {skip: !process.env.AARAF_CHROMIUM && 'Set AARAF_CHROMIUM for browser tests'};

test('lawyers strip handles empty, single, broken and looping lists, RTL input and reduced motion', options, async () => {
  const browser = await chromium.launch({executablePath:process.env.AARAF_CHROMIUM, args:['--no-sandbox','--disable-gpu']});
  try {
    let page = await browser.newPage({viewport:{width:390,height:844}, hasTouch:true, isMobile:true});
    const errors = [];

    const tile = await sharp({create:{width:120,height:120,channels:3,background:'#234D63'}}).webp().toBuffer();
    let entries = [];
    const preview = 'araf-site-main-git-dev-aaraf-ai-v1-ka89801-sources-projects.vercel.app';
    const routeAssets = route => {
      const url = new URL(route.request().url());
      if (!['test.local', preview].includes(url.hostname)) return route.abort();
      if (url.pathname === '/lawyers/roster.js') {
        return route.fulfill({contentType:'text/javascript', body:roster.replace(/const lawyers = \[[\s\S]*?\];/, 'const lawyers = ' + JSON.stringify(entries) + ';')});
      }
      if (url.pathname === '/lawyers/broken.webp') return route.fulfill({status:404});
      if (url.pathname.startsWith('/lawyers/qa-')) return route.fulfill({contentType:'image/webp',body:tile});
      return route.fulfill({path:path.join(root, url.pathname)});
    };
    const open = async count => {
      entries = Array.from({length:count}, (_,i) => ({name:'فحص العرض ' + i, photo:'qa-' + i + '.webp'}));
      if (count) entries.push({name:'فحص',photo:'broken.webp'}, {name:'',photo:'invalid.webp'});
      await page.goto('https://test.local/home.html');
      if (count) {
        await page.waitForFunction(n => document.querySelectorAll('#lawyers ul:not([aria-hidden]) li').length === n, count);
        await page.locator('#lawyers').evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
      }
    };
    const connect = async () => {
      page.on('pageerror', error => errors.push(error.message));
      page.setDefaultTimeout(5000);
      await page.route('**/*', routeAssets);
    };
    await connect();
    let section = page.locator('#lawyers');
    let viewport = page.locator('.wl-team-window');
    let toggle = page.locator('.wl-team-toggle');
    const offset = () => page.locator('.wl-team-track').evaluate(el => new DOMMatrix(getComputedStyle(el).transform).m41);
    const waitForOffset = target => page.waitForFunction(x => {
      const matrix = new DOMMatrix(getComputedStyle(document.querySelector('.wl-team-track')).transform);
      return Math.abs(matrix.m41 - x) < 1;
    }, target);
    const moving = async () => {
      const original = await offset();
      await page.waitForFunction(x => Math.abs(new DOMMatrix(getComputedStyle(document.querySelector('.wl-team-track')).transform).m41 - x) > 1, original);
    };
    const still = async () => {
      const original = await offset();
      await page.waitForTimeout(150);
      assert.equal(await offset(), original);
    };
    await open(0);
    assert.equal(await section.isVisible(), false);
    await page.goto('https://' + preview + '/home.html#lawyers');
    const portraits = section.locator('ul:not([aria-hidden]) img');
    await portraits.first().waitFor();
    assert.equal(await portraits.count(), 9);
    await portraits.evaluateAll(images => Promise.all(images.map(image => image.decode())));
    assert.match(await section.innerText(), /أسماء افتراضية/);
    await moving();
    entries = [{name:'فحص القائمة المعتمدة',role:'مستشار عمالي',photo:'qa-1.webp'}];
    await page.reload();
    await portraits.first().waitFor();
    assert.equal(await portraits.count(), 1);
    assert.equal(await section.locator('li').innerText(), 'مستشار عمالي\nفحص القائمة المعتمدة');
    assert.doesNotMatch(await section.innerText(), /أسماء افتراضية/);
    await open(1);
    assert.equal(await section.locator('img').count(), 1);
    assert.equal(await toggle.isVisible(), false);
    await open(2);
    assert.equal(await section.locator('ul[aria-hidden=true]').count(), 1);
    await moving();
    await open(9);
    await moving();
    assert.ok(await section.evaluate(el => el.previousElementSibling.classList.contains('wl-strip-wrap') && el.nextElementSibling.id === 'services'));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const box = await viewport.boundingBox();
    const third = await section.locator('li').nth(2).boundingBox();
    assert.ok(third.x < box.x && third.x + third.width > box.x);
    await toggle.click();
    await still();
    await toggle.click();
    await moving();
    const cdp = await page.context().newCDPSession(page);
    const touch = (type,x,y) => cdp.send('Input.dispatchTouchEvent', {type, touchPoints:type==='touchEnd' ? [] : [{x,y}]});
    const y = Math.round(box.y + 60);
    const before = await offset();
    await touch('touchStart',100,y);
    await touch('touchMove',220,y);
    await touch('touchEnd');
    await waitForOffset(before + 120);
    await still();
    await moving();
    const scroll = await page.evaluate(() => scrollY);
    await touch('touchStart',180,y);
    await touch('touchMove',180,y - 85);
    await touch('touchEnd');
    await page.waitForFunction(y => scrollY > y, scroll);
    await page.close();
    page = await browser.newPage({viewport:{width:1366,height:860}, reducedMotion:'reduce'});
    await connect();
    section = page.locator('#lawyers');
    viewport = page.locator('.wl-team-window');
    toggle = page.locator('.wl-team-toggle');
    await open(9);
    await page.waitForFunction(() => document.querySelector('.wl-team-toggle').ariaLabel === 'تشغيل الحركة');
    await still();
    await section.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
    const desktop = await viewport.boundingBox();
    await page.mouse.move(desktop.x + 200, desktop.y + 60);
    await page.mouse.down();
    const start = await offset();
    await page.mouse.move(desktop.x + 340, desktop.y + 60, {steps:6});
    await waitForOffset(start + 140);
    await page.mouse.move(desktop.x + 200, desktop.y + 60);
    await page.mouse.up();
    await waitForOffset(start);
    await toggle.focus();
    for (let i = 0; i < 9; i++) await page.keyboard.press('ArrowLeft');
    await waitForOffset(start);
    await page.keyboard.press('ArrowRight');
    assert.ok(await section.evaluate(el => {
      const view = el.querySelector('.wl-team-window').getBoundingClientRect();
      const lists = el.querySelectorAll('ul');
      return lists[0].getBoundingClientRect().right >= view.right && lists[1].getBoundingClientRect().left <= view.left;
    }));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
