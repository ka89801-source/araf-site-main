'use strict';
// Return to the actual referring service page, never the welcome screen.
document.addEventListener('DOMContentLoaded',()=>{
  const back=document.querySelector('[data-previous-page]');
  if(!back || !document.referrer)return;
  const previous=new URL(document.referrer);
  if(previous.origin!==location.origin)return;
  if(['/','/platform','/index.html'].includes(previous.pathname))back.href='home.html';
  else if(/^\/(home|all-services|choose-service|free-assistant|services|cases|about|privacy|terms)\.html$/.test(previous.pathname)
    && previous.pathname!==location.pathname){
    back.href=previous.pathname;
    // Restore scroll position and in-page state when the history entry is known.
    const nav=window.navigation;
    const entry=nav?.currentEntry && nav.entries()[nav.currentEntry.index-1];
    if(entry?.url && new URL(entry.url).pathname===previous.pathname){
      back.addEventListener('click',event=>{
        if(event.button!==0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)return;
        if(nav.entries()[nav.currentEntry.index-1]?.key!==entry.key)return;
        event.preventDefault();
        history.back();
      });
    }
  }
});
window.AarafIntake=(()=>{
  const memory=new Map();
  function read(key){try{return sessionStorage.getItem(key)||memory.get(key);}catch{return memory.get(key);}}
  function write(key,value){memory.set(key,value);try{sessionStorage.setItem(key,value);}catch{}}
  function forget(key){memory.delete(key);try{sessionStorage.removeItem(key);}catch{}}
  function encode(bytes){
    let binary='';
    for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    return btoa(binary);
  }
  let capability;
  async function prepareFiles(form){
    const input=form.querySelector('input[type="file"]');
    if(!input)return;
    const label=input.labels[0];
    if(!label)return;
    const original=label.dataset.caption ||= label.textContent.trim();
    if(!input.files.length){
      input.disabled=input.hidden=true;
      input.style.display='none';
      label.textContent='يمكن تقديم الطلب دون مرفقات.';
    }
    if(!capability || Date.now()>capability.until){
      const pending=fetch('/api/create-service-request?capabilities=1')
        .then(r=>r.ok?r.json():null).catch(()=>null);
      capability={until:Date.now()+60000,pending};
    }
    const available=(await capability.pending)?.attachments;
    if(input.files.length)return; // Never silently discard a selection.
    input.disabled=input.hidden=available!==true;
    input.style.display=input.hidden?'none':'';
    label.textContent=input.hidden?'يمكنك إرسال الطلب الآن دون مرفقات، وتنسيق تسليم المستندات مع المختص عند التواصل.':original;
  }
  async function submit(endpoint,fields,selection,button,{reuseReceipt=false}={}){
    const files=Array.from(selection||[]);
    if(files.length>3 || files.some(f=>!f.size || !/\.(?:pdf|docx|png|jpe?g)$/i.test(f.name)) ||
       files.reduce((n,f)=>n+f.size,0)>2*1024*1024)throw Error('يُقبل حتى ثلاثة ملفات PDF أو DOCX أو JPG أو PNG، بإجمالي ٢ ميغابايت.');
    const payload={...fields};
    if(files.length)button.textContent='جارٍ تجهيز المرفقات…';
    if(endpoint==='/api/create-service-request')payload.attachments=await Promise.all(files.map(async f=>
      ({name:f.name,data:encode(new Uint8Array(await f.arrayBuffer()))})));
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([endpoint,payload])));
    const key='aaraf.pending.'+encode(new Uint8Array(digest));
    const token=read(key)||crypto.randomUUID();
    write(key,token);
    const response=await new Promise((resolve,reject)=>{
      const xhr=new XMLHttpRequest();
      xhr.open('POST',endpoint);xhr.timeout=55000;xhr.setRequestHeader('Content-Type','application/json');
      xhr.upload.onprogress=e=>{
        if(files.length && e.lengthComputable)button.textContent=e.loaded===e.total?'جارٍ فحص المرفقات وحفظ الطلب…':'رفع المرفقات '+Math.floor(e.loaded*100/e.total)+'٪';
      };
      xhr.onerror=xhr.onabort=xhr.ontimeout=()=>reject(Error('تعذر تأكيد الاستلام. أعد الإرسال بنفس البيانات.'));
      xhr.onload=()=>resolve(new Response(xhr.responseText,{status:xhr.status}));
      xhr.send(JSON.stringify({...payload,submission_id:token}));
    });
    if(response.ok){
      const data=await response.clone().json();
      if(!data.success || !data.request?.id)throw Error('لم يصل رقم الطلب. أعد الإرسال بنفس البيانات.');
      write('aaraf.conversion.'+data.request.id,token);
      // Reuse the token on identical subscription requests in this tab.
      if(!reuseReceipt)forget(key);
    }
    return response;
  }
  function track(receipt,event){
    const key='aaraf.event.'+event.event+'.'+receipt;
    if(read(key))return;
    try{
      (window.dataLayer ||= []).push({...event,event_id:'request-'+(read('aaraf.conversion.'+receipt)||crypto.randomUUID())});
      write(key,'1');
    }catch{/* Analytics cannot undo a confirmed receipt. */}
  }
  return {submit,track,prepareFiles};
})();
