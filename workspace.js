'use strict';
// Tasks share only the current in-memory conversation. Starting over clears it.
const icons={
  consult:'M4 4h16v12H9l-5 4z M8 9h8 M8 12h4',
  labor:'M3 7h18v13H3z M8 7V4h8v3 M3 11l9 3 9-3 M12 12v4',
  research:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M15 15l6 6 M7 9h6 M7 12h4',
  case:'M3 5h7l2 3h9v12H3z M3 11h18',
  judgment:'M3 9l9-6 9 6H3 M6 12v6 M12 12v6 M18 12v6 M3 21h18',
  evidence:'M4 4h13v6 M4 4v16h8 M7 8h6 M7 12h3 M19 15a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0 M18 18l3 3',
  contract:'M14 4H4v16h16v-8 M10 14l1-4 8-8 3 3-8 8-4 1 M8 17h8',
  review:'M6 3h12v18H6z M9 7h6 M9 11h4 M9 15l2 2 4-4',
  compare:'M3 5h7v14H3z M14 5h7v14h-7z M5 9h3 M16 9h3 M16 13h3',
  pleading:'M5 3h10l4 4v14H5z M14 3v5h5 M8 12h8 M8 16h6',
  letter:'M3 5h18v14H3z M3 6l9 7 9-7',
  translate:'M3 6h12 M9 3v3 M6 6q1 7 7 10 M13 6q-1 7-10 11 M13 21l4-10 4 10 M15 17h4'
};
function toolIcon(id){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.classList.add('i');
  const path=document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d',icons[id]);svg.append(path);return svg;
}
function library(root){
  const tabs=element('div','','task-groups');
  const list=element('div','','task-list');
  root.append(element('h2','الأدوات القانونية'),tabs,list);
  function select(group){
    for(const b of tabs.children)b.setAttribute('aria-pressed',b.textContent===group);
    list.replaceChildren();
    for(const [id,[label,,category]] of Object.entries(aarafServices)){
      if(category!==group)continue;
      const b=button('',()=>{
        if(activeRequest||draft||reading||editing)return notice('أكمل العملية الحالية أولًا.');
        const previous=currentService;
        currentService=id;
        byId('app').querySelector('.brand-sub').textContent=label;
        if(byId('gate')&&!byId('gate').inert)enterChat();
        else{
          byId('toolbox').close();
          if(previous!==id){
            pending=null;
            message('انتقلت إلى «'+label+'». '+aarafServices[id][1]);
            setComposer(true);follow=true;keepInView();
          }
        }
      });
      b.dataset.service=id;
      b.append(toolIcon(id),element('span',label),element('span','←','task-arrow'));
      list.append(b);
    }
  }
  for(const group of new Set(Object.values(aarafServices).map(t=>t[2])))tabs.append(button(group,()=>select(group)));
  select('استشر');
}
if(byId('library'))library(byId('library'));
library(byId('chooser'));
byId('taskMenu').onclick=()=>{
  if(reading||editing)return notice('أكمل العملية الحالية أولًا.');
  byId('toolbox').showModal();
};
for(const close of document.querySelectorAll('.dismiss'))close.onclick=()=>close.closest('dialog').close();

function viewText(file,excerpt){
  byId('readerTitle').textContent=file.name;
  const original=byId('original');
  const at=excerpt?file.text.indexOf(excerpt):-1;
  original.textContent=file.text;
  if(at>=0)original.replaceChildren(file.text.slice(0,at),element('mark',excerpt),file.text.slice(at+excerpt.length));
  byId('reader').showModal();
  original.scrollTop=0;
  original.querySelector('mark')?.scrollIntoView({block:'center'});
}
function showFiles(){
  const group=byId('file-info');
  group.replaceChildren();group.hidden=!attachments.length;
  attachments.forEach((file,i)=>{
    const chip=element('div','','file-chip');
    const show=button((i+1)+' · '+file.name,()=>viewText(file));
    const remove=button('×',()=>{
      if(reading||activeRequest)return;
      attachments.splice(i,1);fileChanged=true;showFiles();
    });
    remove.setAttribute('aria-label','إزالة '+file.name);
    chip.append(show,remove);group.append(chip);
  });
}
async function upload(file){
  const data=await new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(Error('تعذّر فتح الملف.'));
    reader.onload=()=>resolve(reader.result.split(',')[1]);
    reader.readAsDataURL(file);
  });
  const response=await fetch('/api/free-ask',{method:'POST',signal:AbortSignal.timeout(110000),
    headers:{'Content-Type':'application/json'},body:JSON.stringify({operation:'extract',service:currentService,file:{name:file.name,data}})});
  const result=await response.json();
  if(!response.ok||!result.text)throw Error(result.error||'تعذّر استخراج النص.');
  return {name:file.name,text:result.text,ocr:result.ocr,size:file.size};
}
byId('attachment').onchange=async event=>{
  const files=Array.from(event.target.files);event.target.value='';
  if(!files.length||reading||activeRequest)return;
  if(files.length+attachments.length>3||files.some(f=>!f.size||f.size>2097152||!/[.](txt|docx|pdf|jpe?g|png)$/i.test(f.name)))
    return notice('حتى ثلاثة ملفات TXT أو DOCX أو PDF أو صور JPG وPNG، بحد ٢ ميغابايت للملف.');
  reading=1;byId('reading').hidden=false;byId('attach').disabled=true;
  try{
    const parsed=await Promise.allSettled(files.map(upload));
    const failures=[];
    if(currentService==='compare' && parsed.some(r=>r.status==='rejected')){
      return notice('تعذّرت قراءة إحدى النسخ. لم تُضف هذه المجموعة، راجع الملفات ثم أعد المحاولة.');
    }
    const total=attachments.reduce((n,f)=>n+f.text.length,0)+
      parsed.reduce((n,item)=>n+(item.value?.text.length||0),0);
    if(total>60000)return notice('لم تُضف المجموعة. تجاوز المجموع ٦٠ ألف حرف، قسّم المستندات ثم أعد المحاولة.');
    for(const item of parsed){
      if(item.status==='rejected'){failures.push(item.reason.message||'تعذرت قراءة الملف.');continue;}
      attachments.push(item.value);fileChanged=true;
    }
    showFiles();
    const ocr=attachments.some(f=>f.ocr);
    notice(failures[0]|| (ocr?'راجع نص الصور بالضغط على اسم الملف قبل الإرسال.':'اضغط اسم الملف لمراجعة النص المستخرج.'));
  }finally{reading=0;byId('reading').hidden=true;byId('attach').disabled=false;}
};

async function downloadWord(text){
  try{
    const res=await fetch('/api/free-ask',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({operation:'word',text})});
    if(!res.ok||!res.headers.get('content-type')?.includes('wordprocessingml'))throw Error();
    const link=element('a');link.href=URL.createObjectURL(await res.blob());link.download='أعراف.docx';
    link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  }catch{notice('تعذّر تصدير Word. يمكنك نسخ النص أو طباعته.');}
}

function editOutput(version,save){
  const dialog=byId('editor'),area=byId('manuscript'),status=byId('editStatus');
  status.textContent='';area.value=version.text;
  byId('restore').disabled=!version.previous;
  byId('restore').onclick=()=>{area.value=version.previous;};
  byId('saveText').onclick=()=>{
    if(!area.value.trim())return status.textContent='أدخل نصًا قبل الحفظ.';
    if(area.value!==version.text)save(area.value);
    dialog.close();
  };
  function selection(){
    const part=area.value.slice(area.selectionStart,area.selectionEnd).trim();
    if(!part)status.textContent='حدّد جزءًا من النص أولًا.';
    return part;
  }
  byId('copySelection').onclick=async()=>{
    const part=selection();if(!part)return;
    try{await navigator.clipboard.writeText(part);status.textContent='تم النسخ.';}
    catch{status.textContent='انسخ النص المحدّد من جهازك.';}
  };
  for(const [id,prompt] of [['improve','أعد صياغة هذه الفقرة وحدها'],['explain','اشرح هذه الفقرة']]){
    byId(id).onclick=()=>{
      const part=selection();if(!part)return;
      if(part.length>5600||editing||entry.value||byId('composer').hidden||pending)
        return status.textContent='اختر فقرة أقصر وتأكد أن حقل الرسالة فارغ ولا يوجد سؤال معلّق.';
      if(area.value!==version.text)save(area.value);
      dialog.close();entry.value=prompt+'\n«'+part+'»';resizeEntry();entry.focus();
    };
  }
  dialog.showModal();
}
function workspaceOutput({data,row,tools,body,summary,referenceText,sources,text}){
  const service=currentService;
  const version={service,text,revision:1,reviewed:false};
  const details=element('section','','findings');
  const sourceFiles=attachments.slice();
  for(const r of data.calculations||[]){
    details.append(element('h3',r.label),element('strong',r.amount.toLocaleString('ar-SA',{minimumFractionDigits:2})+' ريال'),element('p',r.detail));
  }
  for(const diff of data.differences||[]){
    details.append(element('h3','الأصل مقابل النسخة '+diff.version));
    if(!diff.changes.length)details.append(element('p','النص متطابق.'));
    for(const c of diff.changes){
      const change=element('div','','change');
      change.append(element('b',c.kind+' · السطر '+c.line+' ← '+c.target));
      if(c.before)change.append(element('del',c.before));
      if(c.after)change.append(element('ins',c.after));
      details.append(change);
    }
  }
  if(details.childElementCount)body.prepend(details);
  const paragraphs=[...body.children].filter(n=>n!==details&&!n.matches('.sources'));
  for(const node of paragraphs){
    const quote=node.textContent.match(/^«([^»]+)»$/)?.[1];
    const file=quote && sourceFiles.find(f=>f.text.includes(quote));
    if(file){
      const jump=button('عرض في الأصل',()=>viewText(file,quote));
      jump.className='jump';node.append(jump);
    }
  }
  const warning=tools.querySelector('small');
  if(service==='translate')warning.textContent='تحرير آلي · الترجمة غير معتمدة';
  const title=data.type||aarafServices[service][0];
  const copyText=()=>[title,version.text,details.innerText,
    version.revision>1 && referenceText.length?'مراجع النسخة الأصلية قبل التعديل':'',...referenceText,
    ...sources.map(s=>[s.title,s.sourceType,s.url].filter(Boolean).join(' '))].filter(Boolean).join('\n\n');
  const save=value=>{
    version.previous=version.text;version.text=value;version.revision++;
    if([...log.querySelectorAll('.report')].at(-1)===row)previousAnswer=value;
    for(const child of [...summary.children].slice(2))child.remove();
    for(const child of paragraphs)child.remove();
    const revised=element('div','','revised');
    for(const part of value.split('\n')){const line=element('p',part);line.dir='auto';revised.append(line);}
    body.querySelector('.revised')?.remove();
    body.prepend(revised);
    warning.textContent='نسخة معدلة · لم يراجعها محامٍ'+(service==='translate'?' · ترجمة غير معتمدة':'');
    row.dataset.review=warning.textContent;
    if(body.querySelector('.sources'))body.querySelector('.sources').setAttribute('data-edited','مراجع النسخة الأصلية قبل التعديل');
  };
  tools.append(button('تحرير',()=>editOutput(version,save)),button('نسخ الإجابة',async()=>{
    try{await navigator.clipboard.writeText(copyText());notice('تم نسخ الإجابة.');}
    catch{notice('تعذّر النسخ. يمكنك تحديد النص ونسخه.');}
  }),button('Word',()=>downloadWord(copyText()+'\n\n'+warning.textContent)),
  button('طباعة',()=>{row.classList.add('printing');window.print();}));
  row.dataset.review=warning.textContent;
  tools.lastElementChild.setAttribute('aria-label','طباعة أو حفظ بصيغة PDF');
  tools.lastElementChild.title='طباعة أو حفظ بصيغة PDF';
}
