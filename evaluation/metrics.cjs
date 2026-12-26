'use strict';
// Read sanitized aaraf.metrics records from stdin. Optional JSON tariff file, per million tokens.
const fs=require('node:fs');
const tariffs=process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2],'utf8')) : {};
const rows=fs.readFileSync(0,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line.replace(/^.*aaraf\.metrics\s*/,'')));
const sessions=new Map(), outcomes={};
function percentiles(values) {
  const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);
  const at=q=>sorted.length ? sorted[Math.ceil(q*sorted.length)-1] : null;
  return {n:sorted.length,p50:at(.5),p95:at(.95)};
}
for (const r of rows) {
  outcomes[r.outcome]=(outcomes[r.outcome]||0)+1;
  if (!r.session) continue;
  const s=sessions.get(r.session)||{finished:false,cost:0,metered:true,ms:0};
  s.finished ||= r.outcome==='answer';
  s.ms+=r.totalMs;
  for(const phase of ['plan','research']){
    const c=r[phase], t=tariffs[phase];
    if (!c.calls) continue;
    if (c.metered!==c.calls || !t || !['input','cached','output','webPerCall'].every(k=>Number.isFinite(t[k]))) s.metered=false;
    else s.cost+=((c.input-c.cached)*t.input+c.cached*t.cached+c.output*t.output)/1e6+c.tools*t.webPerCall;
  }
  sessions.set(r.session,s);
}
const all=[...sessions.values()], finished=all.filter(s=>s.finished);
const total=k=>rows.reduce((n,r)=>n+(r[k]||0),0);
console.log(JSON.stringify({requests:rows.length,outcomes,planMs:percentiles(rows.filter(r=>r.plan.calls).map(r=>r.plan.ms)),
  researchMs:percentiles(rows.filter(r=>r.research.calls).map(r=>r.research.ms)),verifyMs:percentiles(rows.filter(r=>r.outcome==='answer').map(r=>r.verifyMs)),
  firstQuestionMs:percentiles(rows.map(r=>r.firstQuestionMs)),totalMs:percentiles(rows.map(r=>r.totalMs)),
  sessions:all.length,completionRate:all.length?finished.length/all.length:null,matchedRate:total('referenceCount')?total('matched')/total('referenceCount'):null,
  corrections:total('correction'),sessionServiceMs:percentiles(finished.map(s=>s.ms)),completedSessionCost:percentiles(finished.filter(s=>s.metered).map(s=>s.cost))},null,2));
