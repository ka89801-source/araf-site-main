'use strict';

// LCS by paragraph, with original line numbers. Bound the matrix before allocating it.
function differences(documents) {
  const lines = text => text.replace(/\r\n?/g,'\n').split('\n');
  const original = lines(documents[0]);
  return documents.slice(1).map((text,i) => {
    const next=lines(text), n=original.length, m=next.length;
    if ((n+1)*(m+1)>2500000) throw new RangeError('قسّم المقارنة إلى أجزاء أصغر لكثرة الأسطر.');
    const width=m+1, scores=new Uint16Array((n+1)*width);
    for(let a=n-1;a>=0;a--) for(let b=m-1;b>=0;b--) {
      const k=a*width+b;
      scores[k]=original[a]===next[b] ? scores[k+width+1]+1 : Math.max(scores[k+width],scores[k+1]);
    }
    const changes=[];
    let a=0,b=0;
    while(a<n || b<m){
      if(a<n && b<m && original[a]===next[b]) { a++; b++; continue; }
      const start=a, target=b;
      while(a<n || b<m){
        if(a<n && b<m && original[a]===next[b]) break;
        const k=a*width+b;
        if(b===m || (a<n && scores[k+width]>=scores[k+1])) a++; else b++;
      }
      changes.push({line:start+1,target:target+1,before:original.slice(start,a).join('\n'),
        after:next.slice(target,b).join('\n'),kind:a===start?'إضافة':b===target?'حذف':'تعديل'});
    }
    return {version:i+2,changes};
  });
}

// Ordinary monthly wage scenarios only. Never infer termination grounds from a label.
function calculate(input) {
  if(!input) return [];
  const {basis,months,wage,leaveDays,leaveWage,monthDays}=input;
  const money=x=>Number.isFinite(x)&&x>0&&x<=1e7;
  const rows=[];
  if(money(wage)&&Number.isFinite(months)&&months>0&&months<=1200&&['full','resignation'].includes(basis)){
    const factor=basis==='full'||months>=120?1:months<24?0:months<=60?1/3:2/3;
    const gross=wage*(Math.min(months,60)/24+Math.max(0,months-60)/12);
    rows.push({label:'مكافأة نهاية الخدمة',amount:Math.round(gross*factor*100)/100,
      detail:months+' شهرًا، أجر '+wage+' ريال، نصف شهر لكل سنة من أول خمس سنوات وشهر لكل سنة تالية، '+ (basis==='full'?'على أساس الاستحقاق الكامل':'على أساس الاستقالة العادية')+' ('+ (factor===1?'كامل':factor===0?'دون مكافأة':factor<0.5?'الثلث':'الثلثان')+')'});
  }
  if(money(leaveWage)&&Number.isFinite(leaveDays)&&leaveDays>0&&leaveDays<=3650&&Number.isInteger(monthDays)&&monthDays>=28&&monthDays<=31){
    rows.push({label:'بدل رصيد الإجازة عند انتهاء العمل',amount:Math.round(leaveWage*leaveDays*100/monthDays)/100,
      detail:leaveWage+' ÷ '+monthDays+' × '+leaveDays+' يومًا'});
  }
  return rows;
}
module.exports={differences,calculate};
