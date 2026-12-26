'use strict';
const catalog = require('../legal-library/catalog.json');
const {sourceURL} = require('./_legal-verification');
const words = value => String(value).normalize('NFKC').replace(/[أآإ]/gu,'ا')
  .replace(/[\u064b-\u065f]/gu,'').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value+'T00:00:00Z');
  return Number.isFinite(+date) && date.toISOString().slice(0,10) === value;
}
function retrieveArticles(topics, eventDate, entries=catalog) {
  if (!isDate(eventDate)) return [];
  const query = new Set(words(topics.join(' ')));
  const ranked = [];
  const duplicates = new Set();
  const seen = new Set();
  for (const row of entries) {
    if (row.status !== 'reviewed' || !row.version || !row.text || !isDate(row.last_verified_at) ||
        !isDate(row.effective_from) || eventDate < row.effective_from ||
        (row.effective_to !== null && (!isDate(row.effective_to) || eventDate >= row.effective_to)) ||
        !sourceURL(row.source_url,['uqn.gov.sa','boe.gov.sa'])) continue;
    const key = row.law_id+'|'+row.article_number;
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
    const keywords = new Set(words([...row.topics,row.law_name,row.article_number].join(' ')));
    keywords.delete('نظام');
    const score = [...query].filter(w => keywords.has(w)).length;
    if (score) ranked.push({key,score,row});
  }
  return ranked.filter(r => !duplicates.has(r.key)).sort((a,b)=>b.score-a.score).slice(0,3)
    .map(({row})=>({law:row.law_name,article:row.article_number,text:row.text.slice(0,1500),
      version:row.version,source:row.source_url,effective_from:row.effective_from,effective_to:row.effective_to,
      related:row.related_articles}));
}
module.exports = {retrieveArticles};
