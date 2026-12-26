'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {load}=require('cheerio'),prices=require('../service-prices.js');
const root=path.join(__dirname,'..'),html=name=>fs.readFileSync(path.join(root,name),'utf8');
for(const file of fs.readdirSync(root).filter(f=>f.endsWith('.html'))){
  test(file+' inline scripts, unique ids, linked pages and static assets',()=>{
    const $=load(html(file)),ids=$('[id]').map((i,e)=>$(e).attr('id')).get();
    assert.equal(new Set(ids).size,ids.length);
    for(const el of $('script:not([src])'))if(!$(el).attr('type')?.includes('json'))new vm.Script($(el).html());
    for(const el of $('a[href],img[src],script[src],link[href]')){
      const href=$(el).attr('href')||$(el).attr('src');
      const url=new URL(href,'https://test.local/'+file);
      if(url.origin==='https://test.local')assert.ok(fs.existsSync(path.join(root,url.pathname)),href);
    }
  });
}
test('landing route and timings match production decisions',()=>{
  assert.equal(require('../vercel.json').rewrites.find(r=>r.source==='/platform').destination,'/index.html');
  for(const pair of ['300 : 800','900 : 1500','1400 : 3000'])assert.ok(html('index.html').includes(pair));
});
test('all order catalog prices and direct-service buttons agree with server catalog',()=>{
  const catalog=html('all-services.html');
  const names=new Set();
  for(const m of catalog.matchAll(/title:'([^']+)',\s*(?:[^}]{0,350}?)price:'(\d+)'/g)){
    names.add(m[1]);assert.equal(prices[m[1]],Number(m[2]),m[1]);
  }
  assert.equal(names.size,Object.values(prices).filter(p=>p>0).length);
  for(const f of ['services.html','home.html']){
    const matches=[...html(f).matchAll(/onclick="open(?:Home)?Order\('([^']+)','(\d+)'\)"/g)];
    assert.ok(matches.length>=4);
    for(const [,name,price] of matches)assert.equal(prices[name],Number(price));
  }
});
test('retired phone and subscription APIs remain closed',async()=>{
  for(const file of ['login','consultation','memo-service','najiz-service']){
    const res={status(n){this.code=n;return this;},json(x){this.result=x;}};
    await require('../api/'+file)({},res);assert.equal(res.code,410);assert.equal(res.result.success,false);
  }
});
