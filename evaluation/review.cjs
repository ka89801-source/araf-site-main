'use strict';
// Blind transcripts from independent runs; score returned human rubrics separately.
const fs=require('node:fs'), {randomUUID,randomInt}=require('node:crypto');
const weights={result:25,sources:25,intake:20,classification:15,clarity:10,concision:5};
const [mode,input,folder]=process.argv.slice(2);
const read=p=>fs.readFileSync(p,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
const rows=read(input);
if(mode==='blind'){
  fs.mkdirSync(folder,{recursive:false});
  const key=[],pack=[];
  for(const r of rows){
    if (!r.id || !r.version || !Array.isArray(r.transcript)) throw Error('Missing transcript, case or version');
    const blind=randomUUID();
    pack.push({blind,case:r.id,transcript:r.transcript,grades:Object.fromEntries(Object.keys(weights).map(k=>[k,null])),
      fatal:null,premature:null,repeated:null,unnecessary:null,useful_questions:null,conditional_appropriate:null,
      retrieved_relevant:null,relevant_total:null,true_quote_matches:null,claimed_matches:null,evidence:null});
    key.push({blind,id:r.id,version:r.version});
  }
  for(let i=pack.length-1;i>0;i--){const j=randomInt(i+1);[pack[i],pack[j]]=[pack[j],pack[i]];}
  for(const [file,data] of [['reviews',pack],['private-key',key]])fs.writeFileSync(folder+'/'+file+'.jsonl',data.map(x=>JSON.stringify(x)).join('\n')+'\n',{mode:0o600});
} else if(mode==='score'){
  const key=new Map(read(folder).map(r=>[r.blind,r]));
  for(const r of rows){
    const identity=key.get(r.blind);
    if (!identity || typeof r.fatal!=='boolean' || !r.evidence || !Object.keys(weights).every(k=>Number.isFinite(r.grades[k]) && r.grades[k]>=0 && r.grades[k]<=1)) throw Error('Incomplete legal review');
    const score=Object.entries(weights).reduce((sum,[k,w])=>sum+w*r.grades[k],0);
    console.log(JSON.stringify({...r,...identity,score:r.fatal?0:score}));
  }
} else throw Error('Expected blind or score');
