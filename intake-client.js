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
  // Warm the API on form interaction without sending any field or file.
  let warmUntil=0;
  document.addEventListener('focusin',event=>{
    if(Date.now()<warmUntil || !event.target.closest?.('#homeOrderForm,#orderForm,#customerName,#customerPhone,#caseDetails,#caseAttachments,#supportForm'))return;
    warmUntil=Date.now()+60000;
    fetch('/api/create-service-request?capabilities=1',{cache:'no-store'}).catch(()=>{});
  });
  async function fileDigest(file,index){
    let bytes,digest;
    try{
      bytes=new Uint8Array(await file.arrayBuffer());
      digest=await crypto.subtle.digest('SHA-256',bytes);
    }catch{throw Error('تعذّرت قراءة المرفق رقم '+(index+1)+'. احفظه على جهازك ثم أعد اختياره.');}
    const name=window.AarafFields.attachmentName(file.name,bytes,index);
    if(!name){
      const hint=/\.(?:heic|heif|webp)$/i.test(file.name)
        ? 'صدّر الصورة بصيغة JPG أو PNG ثم أعد اختيارها.'
        : 'اختر ملف PDF أو DOCX أو صورة JPG أو PNG.';
      throw Error('المرفق رقم '+(index+1)+' — '+hint);
    }
    return {name,digest:encode(new Uint8Array(digest))};
  }
  async function submit(endpoint,fields,selection,button,{reuseReceipt=false}={}){
    // Reject incomplete fields locally before even reading a large document.
    const payload={...fields,...window.AarafFields.validate(fields,endpoint==='/api/support')};
    const files=Array.from(selection||[]);
    if(files.length>3)throw Error('يمكنك إرفاق ثلاثة ملفات كحد أقصى.');
    for(const [index,file] of files.entries()){
      const label='المرفق رقم '+(index+1)+' — ';
      if(!file.size)throw Error(label+'الملف فارغ، اختر نسخة أخرى.');
    }
    if(files.reduce((n,f)=>n+f.size,0)>2*1024*1024)throw Error('يتجاوز مجموع المرفقات ٢ ميغابايت. اختر نسخة أصغر أو قلّل عدد الملفات.');
    if(files.length)button.textContent='جارٍ تجهيز المرفقات…';
    if(endpoint==='/api/create-service-request')payload.attachments=await Promise.all(files.map(fileDigest));
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([endpoint,payload])));
    const key='aaraf.pending.'+encode(new Uint8Array(digest));
    const token=read(key)||crypto.randomUUID();
    write(key,token);
    const response=await new Promise((resolve,reject)=>{
      const xhr=new XMLHttpRequest();
      xhr.open('POST',endpoint);xhr.timeout=55000;
      xhr.upload.onprogress=e=>{
        if(files.length && e.lengthComputable)button.textContent=e.loaded===e.total?'جارٍ فحص المرفقات وحفظ الطلب…':'رفع المرفقات '+Math.floor(e.loaded*100/e.total)+'٪';
      };
      xhr.onerror=xhr.onabort=xhr.ontimeout=()=>reject(Error('تعذر تأكيد الاستلام. أعد الإرسال بنفس البيانات.'));
      xhr.onload=()=>resolve(new Response(xhr.responseText,{status:xhr.status}));
      const order={...payload,submission_id:token};
      if(files.length){
        delete order.attachments;
        order.file_names=payload.attachments.map(f=>f.name);
        const form=new FormData();
        form.append('order',JSON.stringify(order));
        files.forEach(file=>form.append('file',file,'upload'));
        xhr.send(form);
      }else{
        xhr.setRequestHeader('Content-Type','application/json');
        xhr.send(JSON.stringify(order));
      }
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
  return {submit,track};
})();
