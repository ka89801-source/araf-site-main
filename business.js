'use strict';
(() => {
  const byId = id => document.getElementById(id);
  const start = byId('businessStart');
  const band = byId('araf-business-band');
  const monthlyPrice = Number(band.querySelector('.abb-price strong').textContent);
  const conditions = byId('businessConditions');
  const dialog = byId('businessDialog');
  const form = byId('businessForm');
  const success = byId('businessSuccess');
  const error = byId('businessError');
  const submit = form.querySelector('[type=submit]');
  const fields = form.querySelector('.business-fields');
  const optional = byId('businessOptional');
  const viewport = window.visualViewport;

  document.querySelector('#wlPagesDropdown a[href="#business"]').addEventListener('click', () => {
    if (byId('wlMenuBtn').getAttribute('aria-expanded') === 'true') byId('wlMenuBtn').click();
  });
  if ('IntersectionObserver' in window && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    band.classList.add('abb-js');
    const reveal = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.intersectionRatio >= 0.3)) return;
      band.classList.add('abb-in');
      reveal.disconnect();
    }, {threshold:0.3});
    reveal.observe(band);
  }

  // Observe only the strip occupied by the fixed contact button, including safe-area insets.
  const contact = byId('arafWhatsapp');
  if (contact && 'IntersectionObserver' in window) {
    const layout = band.querySelector('.abb-inner');
    let observer;
    function watchContact() {
      observer?.disconnect();
      const box = contact.getBoundingClientRect();
      const top = Math.max(0, Math.floor(box.top) - 16);
      const bottom = Math.max(0, innerHeight - Math.ceil(box.bottom) - 16);
      observer = new IntersectionObserver(([entry]) => {
        contact.classList.toggle('business-near', entry.isIntersecting);
        contact.classList.toggle('business-overlap',
          entry.isIntersecting && entry.boundingClientRect.right + 12 > box.left);
      }, {rootMargin: '-' + top + 'px 0px -' + bottom + 'px 0px'});
      observer.observe(layout);
    }
    watchContact();
    window.addEventListener('resize', watchContact);
  }

  // Keep the submit row outside the scrollable fields when the keyboard opens.
  function fitDialog() {
    if (!dialog.open || !viewport) return;
    dialog.style.setProperty('--biz-center', (viewport.offsetTop + viewport.height / 2) + 'px');
    dialog.style.setProperty('--biz-height', viewport.height + 'px');
    keepFieldVisible();
  }

  function keepFieldVisible() {
    const active = document.activeElement;
    if (fields.contains(active)) {
      const area = fields.getBoundingClientRect();
      const rect = active.getBoundingClientRect();
      if (rect.bottom > area.bottom) fields.scrollTop += rect.bottom - area.bottom + 10;
      else if (rect.top < area.top) fields.scrollTop -= area.top - rect.top + 10;
    }
  }

  // Some mobile browsers resize the scroll area after the viewport event.
  if ('ResizeObserver' in window) new ResizeObserver(keepFieldVisible).observe(fields);
  fields.addEventListener('focusin', keepFieldVisible);
  start.addEventListener('click', () => {
    const event = new CustomEvent('araf:subscribe', {
      bubbles:true, cancelable:true,
      detail:{product:'araf-business', plan:start.dataset.plan, price:monthlyPrice, currency:'SAR', period:'monthly'}
    });
    if (!start.dispatchEvent(event) || dialog.open) return;
    dialog.showModal();
    fitDialog();
    viewport?.addEventListener('resize', fitDialog);
    viewport?.addEventListener('scroll', fitDialog);
  });
  dialog.addEventListener('close', () => {
    viewport?.removeEventListener('resize', fitDialog);
    viewport?.removeEventListener('scroll', fitDialog);
    if (!success.hidden) {
      success.hidden = true;
      form.hidden = false;
      optional.open = false;
      conditions.open = false;
      fields.scrollTop = 0;
    }
    start.focus({preventScroll:true});
  });
  dialog.addEventListener('click', event => {
    if (event.target.closest('button[type=button]')) dialog.close();
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right ||
        event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  });

  function mobile(value) {
    return value.replace(/[٠-٩۰-۹]/g, d => '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹'.indexOf(d) % 10)
      .replace(/[\s()-]/g,'').replace(/^(?:\+|00)?966(?=5)/,'0');
  }

  form.addEventListener('invalid', event => {
    if (optional.contains(event.target)) optional.open = true;
  }, true);
  form.addEventListener('input', () => { error.textContent = ''; });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled || form.hidden) return;
    const values = Object.fromEntries(new FormData(form));
    for (const key of Object.keys(values)) values[key] = values[key].trim();
    values.customer_phone = mobile(values.customer_phone);
    const invalid = [
      ['customer_name', !/\p{L}/u.test(values.customer_name), 'أدخل اسم مقدم الطلب.'],
      ['organization', !/[\p{L}\p{N}]/u.test(values.organization), 'أدخل اسم الشركة أو المنشأة أو المتجر.'],
      ['customer_phone', !/^05\d{8}$/.test(values.customer_phone), 'أدخل رقم جوال سعودي صحيحًا يبدأ بـ 05.'],
      ['email', values.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(values.email), 'تحقق من البريد الإلكتروني.']
    ].find(([,bad]) => bad);
    if (invalid) {
      const input = form.elements.namedItem(invalid[0]);
      if (optional.contains(input)) optional.open = true;
      error.textContent = invalid[2];
      input.focus();
      return;
    }

    const label = submit.textContent;
    submit.disabled = true;
    submit.textContent = 'جارٍ إرسال الطلب…';
    fields.inert = true;
    error.textContent = '';
    try {
      const response = await AarafIntake.submit('/api/create-service-request', {
        ...values, service_name:'طلب اشتراك أعراف للأعمال', price:monthlyPrice
      }, [], submit, {reuseReceipt:true});
      const result = await response.json();
      if (!response.ok || !result.success || !result.request?.id) {
        error.textContent = result.error || 'تعذّر تأكيد استلام الطلب. أعد المحاولة بنفس البيانات.';
        return;
      }
      form.reset();
      form.hidden = true;
      success.hidden = false;
      if (dialog.open) success.focus();
    } catch {
      error.textContent = 'تعذّر تأكيد استلام الطلب. بياناتك محفوظة في النموذج، أعد المحاولة بنفس البيانات.';
    } finally {
      fields.inert = false;
      submit.disabled = false;
      submit.textContent = label;
    }
  });
})();
