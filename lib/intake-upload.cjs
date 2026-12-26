'use strict';
// Keep JSON for existing tabs. New browsers send large files as binary
// multipart parts. Never store files on disk or trust a client MIME header.
const MAX_BYTES=2*1024*1024;
const MAX_BODY=MAX_BYTES+32*1024;
class UploadError extends Error {}
async function readUpload(req){
  const type=req.headers['content-type']||'';
  if(!/^multipart\/form-data\s*;/i.test(type))return req.body;
  const tooLarge='يتجاوز مجموع المرفقات ٢ ميغابايت. اختر نسخة أصغر.';
  if(Number(req.headers['content-length'])>MAX_BODY)throw new UploadError(tooLarge);
  const chunks=[];
  let size=0;
  const input=Buffer.isBuffer(req.body)?[req.body]:req;
  for await(const chunk of input){
    size+=chunk.length;
    if(size>MAX_BODY)throw new UploadError(tooLarge);
    chunks.push(chunk);
  }
  let form,order;
  try{
    form=await new Response(Buffer.concat(chunks),{headers:{'content-type':type}}).formData();
    order=JSON.parse(form.get('order'));
  }catch{throw new UploadError('تعذّرت قراءة بيانات الرفع. أعد اختيار الملف ثم حاول مجددًا.');}
  const files=form.getAll('file');
  const names=order?.file_names;
  if(!Array.isArray(names)||names.length!==files.length||!files.length||files.length>3||
     [...form.keys()].length!==files.length+1 || files.some(f=>typeof f==='string'||!f.size)){
    throw new UploadError('لم تصل جميع المرفقات كاملة. أعد اختيار الملفات.');
  }
  if(files.reduce((n,f)=>n+f.size,0)>MAX_BYTES)throw new UploadError(tooLarge);
  order.attachments=await Promise.all(files.map(async(f,i)=>({
    name:names[i],data:Buffer.from(await f.arrayBuffer()).toString('base64')
  })));
  return order;
}
module.exports={readUpload,UploadError};
