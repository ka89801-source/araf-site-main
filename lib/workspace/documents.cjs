'use strict';
const {Worker}=require('node:worker_threads');
let busy=0;
function job(path,workerData,signal){
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const w=new Worker(path,{workerData,resourceLimits:{maxOldGenerationSizeMb:112}});
    const timer=setTimeout(stop,9000);
    function stop(){finish(null);}
    function finish(value){
      clearTimeout(timer);
      signal.removeEventListener('abort',stop);
      void w.terminate().catch(()=>{});
      if(!value||value.invalid)reject(Error('document'));
      else resolve(value);
    }
    signal.addEventListener('abort',stop,{once:true});
    w.once('error',stop);w.once('exit',stop);w.once('message',finish);
  });
}
async function read(file,signal,recognize,bad){
  if(!file||typeof file.name!=='string'||typeof file.data!=='string'||file.data.length>2796204)bad('حجم المرفق يتجاوز ٢ ميغابايت.');
  if(busy>=3)bad('تجري قراءة مستندات أخرى. أعد المحاولة بعد قليل.');
  let result;
  busy++;
  try{
    if(/\.txt$/i.test(file.name)){
      const bytes=Buffer.from(file.data,'base64');
      if(bytes.toString('base64')!==file.data)throw Error();
      result={text:new TextDecoder('utf8',{fatal:true}).decode(bytes)};
    }else{
      const validated=await job(require.resolve('../attachments.cjs'),[{name:file.name,data:file.data}],signal);
      result=await job(require.resolve('./read.cjs'),validated.files[0],signal);
    }
  }catch{bad('تعذّر استخراج النص. أرسل ملفًا سليمًا دون روابط خارجية أو محتوى نشط. لصفحات PDF الممسوحة أرفق صورًا واضحة.');}
  finally{busy--;}
  const text=(result.image?await recognize(result.image):result.text)?.trim();
  if(!text||text.includes('\0')||text.length>60000||!/[\p{L}\p{N}]/u.test(text))bad('تعذرت قراءة النص بوضوح أو تجاوز ٦٠ ألف حرف. قسّم الملف أو الصق النص.');
  return {text,ocr:Boolean(result.image)};
}
function word(text){
  const {strToU8,zipSync}=require('fflate');
  const paragraphs=text.split(/\r?\n/).map(line=>{
    const rtl=!/^[^\p{L}]*[a-z]/iu.test(line);
    const value=line.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g,'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
    return '<w:p><w:pPr>'+(rtl?'<w:bidi/>':'')+'<w:spacing w:after="100"/><w:jc w:val="'+(rtl?'right':'left')+'"/></w:pPr><w:r><w:rPr><w:rFonts w:cs="Arial" w:ascii="Arial"/><w:sz w:val="24"/><w:szCs w:val="26"/>'+(rtl?'<w:rtl/>':'')+'</w:rPr><w:t xml:space="preserve">'+value+'</w:t></w:r></w:p>';
  });
  return zipSync({
    '[Content_Types].xml':strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels':strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml':strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'+paragraphs.join('')+'</w:body></w:document>')
  });
}
module.exports={read,word};
