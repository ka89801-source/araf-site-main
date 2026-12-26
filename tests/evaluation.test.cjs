'use strict';
const {test}=require('node:test'), assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const cases=name=>fs.readFileSync(path.join(__dirname,'../evaluation',name+'.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
test('disjoint benchmark splits contain 100 distinct synthetic cases in the requested proportions',()=>{
  const dev=cases('development'),held=cases('heldout'),rows=[...dev,...held];
  assert.equal(dev.length,20);assert.equal(held.length,80);
  assert.equal(new Set(rows.map(r=>r.id)).size,100);assert.equal(new Set(rows.map(r=>r.initial)).size,100);
  const totals={};
  for(const row of rows){
    totals[row.domain]=(totals[row.domain]||0)+1;
    assert.ok(row.accept.length && row.fatal.length && row.candidate_official_sources.length);
    assert.equal(row.legal_review,'pending');assert.ok(!row.reviewed_authorities.length);
  }
  assert.deepEqual(totals,{labor:25,family:25,civil:20,commercial:15,procedure:15});
});
