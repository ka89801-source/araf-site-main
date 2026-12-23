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
  if(typeof module!=='undefined' && module.exports)module.exports={mobile,validate};
  else window.AarafFields={mobile,validate};
})();
