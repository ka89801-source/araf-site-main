'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {retrieveArticles}=require('../api/_legal-library');
const entry=require('../legal-library/catalog.json')[0];
const reviewed={...entry,status:'reviewed',effective_from:'2025-01-01',last_verified_at:'2026-10-01'};
test('pending review, missing date and invalid date always fall back to live search',()=>{
  for(const date of ['','2026-02-31','2025-04-01']) assert.deepEqual(retrieveArticles(['تعويض'],date),[]);
});
test('retrieval selects only an applicable, unambiguous reviewed version',()=>{
  const old={...reviewed,version:'old',effective_from:'2020-01-01',effective_to:'2025-01-01'};
  assert.equal(retrieveArticles(['تعويض'],'2024-06-01',[reviewed,old])[0].version,'old');
  assert.equal(retrieveArticles(['تعويض'],'2025-01-01',[reviewed,old])[0].version,reviewed.version);
  assert.deepEqual(retrieveArticles(['تعويض'],'2025-05-01',[reviewed,reviewed]),[]);
  assert.deepEqual(retrieveArticles(['تعويض'],'2025-05-01',[{...reviewed,source_url:'https://example.org/'}]),[]);
});
