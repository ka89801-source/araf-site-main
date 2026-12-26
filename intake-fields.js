'use strict';
// Both the browser and the API use the same Saudi mobile and field rules.
(function(){
  function mobile(value){
    if(typeof value!=='string' || value.length>64)return '';
    const number=value
      .replace(/[٠-٩۰-۹]/g,d=>String('٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹'.indexOf(d)%10))
      .replace(/[\s()\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2010-\u2015-]/g,'');
    const match=/^(?:0|(?:\+|00)?966)(5[0-9]{8})$/.exec(number);
    return match?'0'+match[1]:'';
  }
  // Names are display metadata only. Never use the supplied name as a path.
  // Signature hints select a validator for files without a usable suffix.
  // The server still parses the actual document before accepting any bytes.
  function attachmentName(value,bytes,index){
    if(typeof value!=='string')return '';
    const clean=value.normalize('NFKC').replace(/[\p{Cf}\p{Cc}]/gu,'').trim();
    const suffix=/\.(pdf|docx|png|jpe?g)$/i.exec(clean);
    let ext=suffix?.[1];
    if(!ext){
      const starts=(...prefix)=>prefix.every((byte,i)=>bytes[i]===byte);
      if(starts(0x25,0x50,0x44,0x46,0x2d))ext='pdf';
      else if(starts(0x89,0x50,0x4e,0x47,13,10,26,10))ext='png';
      else if(starts(0xff,0xd8,0xff))ext='jpg';
      else if(starts(0x50,0x4b,3,4))ext='docx';
      else return '';
    }
    const base=suffix?clean.slice(0,suffix.index):clean;
    const safe=base.replace(/[^\p{L}\p{N}\p{M}()_-]+/gu,' ').trim();
    // Limit by code points so even four-byte characters fit in a filename.
    let stem=Array.from(safe).slice(0,56).join('').trim();
    if(!/[\p{L}\p{N}]/u.test(stem) || /^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(stem)){
      stem='attachment-'+(index+1);
    }
    return stem+'.'+ext;
  }
  function validate(body,support){
    const phone=mobile(support?body.phone:body.customer_phone);
    if(!phone)throw Error('أدخل رقم جوال سعودي صحيحًا بصيغة 05xxxxxxxx أو ‎+9665xxxxxxxx.');
    function field(value,label,max,optional=false){
      if(optional && value==null)return '';
      if(typeof value!=='string' || (!optional && !value.trim()))throw Error('أدخل '+label+'.');
      if(value.length>max)throw Error('الحد الأقصى لحقل «'+label+'» هو '+max+' حرفًا.');
      return value.trim();
    }
    const name=field(support?body.name:body.customer_name,'الاسم',120);
    if(support)return {name,phone,problem:field(body.problem,'وصف المشكلة',2000)};
    const service_name=field(body.service_name,'اسم الخدمة',120);
    return {customer_name:name,customer_phone:phone,service_name,
      details:field(body.details,'وصف الطلب',3000,service_name!=='لدي مشكلة قانونية')};
  }
  if(typeof module!=='undefined' && module.exports)module.exports={mobile,validate,attachmentName};
  else window.AarafFields={mobile,validate,attachmentName};
})();
