'use strict';
// Runs in a bounded worker after the platform validator has inspected the archive.
const {parentPort,workerData}=require('node:worker_threads');
const {SaxesParser}=require('saxes');
const zip=require('yauzl');
async function word(bytes){
  const archive=await new Promise((resolve,reject)=>zip.fromBuffer(bytes,{lazyEntries:true},(e,z)=>e?reject(e):resolve(z)));
  try {
    for await(const entry of archive.eachEntry()){
      if(entry.fileName!=='word/document.xml')continue;
      const stream=await new Promise((resolve,reject)=>archive.openReadStream(entry,(e,s)=>e?reject(e):resolve(s)));
      const xml=new SaxesParser({xmlns:true});
      let body=false,content=false,text='';
      xml.on('opentag',t=>{
        if(t.local==='body')body=true;
        if(body&&t.local==='t')content=true;
        if(body&&['tab','br','cr'].includes(t.local))text+=t.local==='tab'?'\t':'\n';
      });
      xml.on('text',value=>{if(content)text+=value;});
      xml.on('closetag',t=>{
        if(t.local==='t')content=false;
        if(t.local==='p')text+='\n';
        if(t.local==='body')body=false;
      });
      stream.setEncoding('utf8');
      for await(const chunk of stream)xml.write(chunk);
      xml.close();return text;
    }
  }finally{archive.close();}
}
async function extract({mime,data}){
  const bytes=Buffer.from(data,'base64');
  if(mime==='application/pdf'){
    const pages=[];
    const result=await require('pdf-parse/lib/pdf-parse.js')({data:new Uint8Array(bytes),isEvalSupported:false,verbosity:0},{max:50,pagerender:async page=>{
      const {items}=await page.getTextContent({normalizeWhitespace:true});
      let y, text='';
      for(const item of items){
        text+=(y===item.transform[5]?' ':'\n')+item.str;
        y=item.transform[5];
      }
      pages.push(text.trim());return '';
    }});
    if(result.numpages!==pages.length||pages.some(s=>!s))throw Error('pdf');
    return {text:pages.map((s,i)=>'【صفحة '+(i+1)+'】\n'+s).join('\n\n')};
  }
  if(mime.startsWith('image/')){
    const image=await require('sharp')(bytes,{limitInputPixels:12000000}).rotate()
      .resize(2000,2000,{fit:'inside',withoutEnlargement:true}).flatten({background:'#fff'}).jpeg({quality:90}).toBuffer();
    return {image:image.toString('base64')};
  }
  return {text:await word(bytes)};
}
extract(workerData).then(result=>parentPort.postMessage(result),()=>parentPort.postMessage({invalid:true}));
