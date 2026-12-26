'use strict';
const zip=require('yauzl');
const {SaxesParser}=require('saxes');
const {attachmentName}=require('../intake-fields.js');
const MAX_BYTES=2*1024*1024;
const mime={pdf:'application/pdf',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg'};
class InvalidFile extends Error {}
function requireFile(ok,reason='invalid'){if(!ok)throw new InvalidFile(reason);}
async function validatePdf(bytes){
  const {PDFDocument,PDFName,PDFDict,PDFRawStream,PDFArray,PDFNumber,PDFNull}=require('pdf-lib');
  requireFile(bytes.subarray(0,5).toString()==='%PDF-' && /%%EOF\s*$/.test(bytes.subarray(-512).toString('latin1')));
  let doc;
  try{doc=await PDFDocument.load(bytes,{throwOnInvalidObject:true,updateMetadata:false});}
  catch(error){if(error.name==='EncryptedPDFError'||/encrypted/i.test(error.message))throw new InvalidFile('encrypted');throw error;}
  requireFile(doc.getPageCount()>0);
  requireFile(doc.getPageCount()<=300,'pages');
  // A default view in a PDF exported for reading is not executable.
  // Only accept an explicit destination pointing at one of this document's pages.
  function isPageView(value){
    const lookup=v=>doc.context.lookup(v);
    let dest=lookup(value);
    if(dest instanceof PDFDict){
      if(dest.keys().some(k=>!['Type','S','D'].includes(k.decodeText())))return false;
      if(lookup(dest.get(PDFName.of('S')))?.toString()!=='/GoTo')return false;
      dest=lookup(dest.get(PDFName.of('D')));
    }
    if(!(dest instanceof PDFArray) || dest.size()<2 || dest.size()>6)return false;
    const [page,view,...args]=dest.asArray();
    const mode=lookup(view);
    if(!(mode instanceof PDFName) || !doc.getPages().some(p=>p.ref===page))return false;
    const counts={Fit:0,FitB:0,FitV:1,FitH:1,FitBV:1,FitBH:1,XYZ:3,FitR:4};
    return counts[mode.decodeText()]===args.length &&
      args.every(arg=>lookup(arg) instanceof PDFNumber || lookup(arg)===PDFNull);
  }
  const blocked=new Set(['JavaScript','JS','Launch','OpenAction','AA','EmbeddedFile','EmbeddedFiles','Filespec','RichMedia','XFA','SubmitForm','ImportData','GoToR','GoToE','Sound','Movie','Rendition','GoTo3DView']);
  const seen=new Set();
  function inspect(obj){
    if(seen.has(obj))return;
    seen.add(obj);
    if(obj instanceof PDFName)requireFile(!blocked.has(obj.decodeText()),'active');
    if(obj instanceof PDFRawStream)inspect(obj.dict);
    if(obj instanceof PDFDict)for(const [key,value] of obj.entries()){
      if(obj===doc.catalog && key.decodeText()==='OpenAction')requireFile(isPageView(value),'active');
      else inspect(key);
      inspect(value);
    }
    if(obj instanceof PDFArray)for(const value of obj.asArray())inspect(value);
  }
  for(const [,object] of doc.context.enumerateIndirectObjects())inspect(object);
}
async function validateImage(bytes,extension){
  const sharp=require('sharp');
  const img=sharp(bytes,{failOn:'warning',limitInputPixels:25_000_000});
  let meta;
  try{meta=await img.metadata();}
  catch(error){if(/pixel limit/i.test(error.message))throw new InvalidFile('pixels');throw error;}
  requireFile(meta.format===(extension==='png'?'png':'jpeg'),'imageType');
  requireFile((meta.pages||1)===1,'imageType');
  // Decode to a small output instead of calculating full-image statistics.
  // Delivery always uses the original bytes.
  await img.resize({width:64,height:64,fit:'inside',withoutEnlargement:true}).png().toBuffer();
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
      requireFile(['xml','rels','png','jpeg','jpg'].includes(ext),'wordContent');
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
          requireFile(attr('TargetMode').toLowerCase()!=='external','linkedWord');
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
  for(const [index,item] of items.entries()){
    try{
      requireFile(typeof item?.data==='string','format');
      requireFile(item.data.length<=4*Math.ceil((MAX_BYTES-total)/3),'size');
      const bytes=Buffer.from(item.data,'base64');total+=bytes.length;
      requireFile(bytes.length>0 && total<=MAX_BYTES && bytes.toString('base64')===item.data);
      let name=attachmentName(item.name,bytes,index);
      requireFile(name,'format');
      const dot=name.lastIndexOf('.');
      const extension=name.slice(dot+1).toLowerCase();
      requireFile(Object.hasOwn(mime,extension),'format');
      if(extension==='pdf')await validatePdf(bytes);
      else if(extension==='docx')await validateWord(bytes);
      else await validateImage(bytes,extension);
      // Separate files may acquire the same name after shortening or cleanup.
      const stem=name.slice(0,dot),suffix=name.slice(dot);
      for(let n=2;files.some(f=>f.name.toLowerCase()===name.toLowerCase());n++){
        name=stem+' ('+n+')'+suffix;
      }
      files.push({name,mime:mime[extension],data:item.data});
    }catch(error){
      if(error.code==='MODULE_NOT_FOUND'||error.code==='ERR_DLOPEN_FAILED'||/Could not load the .sharp. module/i.test(error.message))throw error;
      const failure=error instanceof InvalidFile?error:new InvalidFile('invalid');
      failure.index=index+1;
      throw failure;
    }
  }
  return files;
}
module.exports={validateFiles,InvalidFile};
const {parentPort,workerData}=require('node:worker_threads');
if(parentPort)validateFiles(workerData).then(
  files=>parentPort.postMessage({files}),
  error=>parentPort.postMessage(error instanceof InvalidFile
    ? {reason:error.message,index:error.index} : {unavailable:true})
);
