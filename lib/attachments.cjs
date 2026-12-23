'use strict';
const {PDFDocument,PDFName,PDFDict,PDFRawStream,PDFArray}=require('pdf-lib');
const zip=require('yauzl');
const {SaxesParser}=require('saxes');
const MAX_BYTES=2*1024*1024;
const mime={pdf:'application/pdf',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg'};
class InvalidFile extends Error {}
function requireFile(ok){if(!ok)throw new InvalidFile('يُقبل PDF وWord بصيغة DOCX وصور JPG وPNG سليمة، بحد ثلاثة ملفات ومجموع ٢ ميغابايت.');}
async function validatePdf(bytes){
  requireFile(bytes.subarray(0,5).toString()==='%PDF-' && /%%EOF\s*$/.test(bytes.subarray(-512).toString('latin1')));
  const doc=await PDFDocument.load(bytes,{throwOnInvalidObject:true,updateMetadata:false});
  requireFile(doc.getPageCount()>0 && doc.getPageCount()<=300);
  const blocked=new Set(['JavaScript','JS','Launch','OpenAction','AA','EmbeddedFile','EmbeddedFiles','Filespec','RichMedia','XFA','SubmitForm','ImportData','GoToR','GoToE','Sound','Movie','Rendition']);
  const seen=new Set();
  function inspect(obj){
    if(seen.has(obj))return;
    seen.add(obj);
    if(obj instanceof PDFName)requireFile(!blocked.has(obj.decodeText()));
    if(obj instanceof PDFRawStream)inspect(obj.dict);
    if(obj instanceof PDFDict)for(const [key,value] of obj.entries()){inspect(key);inspect(value);}
    if(obj instanceof PDFArray)for(const value of obj.asArray())inspect(value);
  }
  for(const [,object] of doc.context.enumerateIndirectObjects())inspect(object);
}
async function validateImage(bytes,extension){
  const sharp=require('sharp');
  const img=sharp(bytes,{failOn:'warning',limitInputPixels:12_000_000});
  const meta=await img.metadata();
  requireFile(meta.format===(extension==='png'?'png':'jpeg') && (meta.pages||1)===1);
  await img.stats();
  requireFile(extension==='png' ? bytes.subarray(-8).toString('hex')==='49454e44ae426082' : bytes.subarray(-2).toString('hex')==='ffd9');
}
async function validateWord(bytes){
  const archive=await new Promise((resolve,reject)=>zip.fromBuffer(bytes,{lazyEntries:true},(e,z)=>e?reject(e):resolve(z)));
  const names=new Set();let size=0,main=false,body=false,types=false,linked=false;
  try {
    requireFile(archive.entryCount<=150);
    for await (const entry of archive.eachEntry()){
      const path=entry.fileName;
      requireFile(!names.has(path) && !(entry.generalPurposeBitFlag & 1));
      names.add(path);size+=entry.uncompressedSize;
      requireFile(size<=8*1024*1024 && !/(?:^|\/)(?:embeddings|activeX|vbaProject|customUI)(?:[./]|$)/i.test(path));
      if(path.endsWith('/'))continue;
      const ext=path.split('.').pop().toLowerCase();
      requireFile(['xml','rels','png','jpeg','jpg'].includes(ext));
      const stream=await new Promise((resolve,reject)=>archive.openReadStream(entry,(e,s)=>e?reject(e):resolve(s)));
      const chunks=[];let read=0;
      for await(const chunk of stream){read+=chunk.length;requireFile(read<=entry.uncompressedSize);chunks.push(chunk);}
      const content=Buffer.concat(chunks);
      if(['png','jpeg','jpg'].includes(ext)){await validateImage(content,ext);continue;}
      const xml=new TextDecoder('utf-8',{fatal:true}).decode(content);
      requireFile(!/[\0]|<!DOCTYPE|<!ENTITY|macroEnabled|vbaProject|oleObject|attachedTemplate|altChunk|DDEAUTO|INCLUDETEXT|INCLUDEPICTURE/i.test(xml));
      const parser=new SaxesParser({xmlns:true});
      parser.on('doctype',()=>requireFile(false));
      parser.on('opentag',tag=>{
        const attr=name=>tag.attributes[name]?.value || '';
        if(ext==='rels' && tag.local==='Relationship'){
          requireFile(attr('TargetMode').toLowerCase()!=='external');
          if(path==='_rels/.rels' && attr('Type').endsWith('/officeDocument') &&
             /^\/?word\/document\.xml$/.test(attr('Target')))linked=true;
        }
        if(path==='word/document.xml' && /wordprocessingml\/2006\/main$|wordprocessingml\/main$/.test(tag.uri)){
          if(tag.local==='document')main=true;
          if(tag.local==='body')body=true;
        }
        if(path==='[Content_Types].xml' && tag.local==='Override' && attr('PartName')==='/word/document.xml' &&
          attr('ContentType')==='application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml')types=true;
      });
      parser.write(xml).close();
    }
    requireFile(main && body && linked && types);
  }finally{archive.close();}
}
async function validateFiles(items=[]){
  requireFile(Array.isArray(items) && items.length<=3);
  let total=0;
  const files=[];
  for(const item of items){
    requireFile(typeof item?.name==='string' && item.name.length<=150 && !/[\\/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(item.name));
    const extension=item.name.split('.').pop().toLowerCase();
    requireFile(Object.hasOwn(mime,extension) && typeof item.data==='string' && item.data.length<=4*Math.ceil((MAX_BYTES-total)/3));
    const bytes=Buffer.from(item.data,'base64');total+=bytes.length;
    requireFile(bytes.length>0 && total<=MAX_BYTES && bytes.toString('base64')===item.data);
    try {
      if(extension==='pdf')await validatePdf(bytes);
      else if(extension==='docx')await validateWord(bytes);
      else await validateImage(bytes,extension);
    }catch{requireFile(false);}
    files.push({name:item.name,mime:mime[extension],data:item.data});
  }
  return files;
}
module.exports={validateFiles,InvalidFile};
const {parentPort,workerData}=require('node:worker_threads');
if(parentPort)validateFiles(workerData).then(files=>parentPort.postMessage({files}),()=>parentPort.postMessage({invalid:true}));
