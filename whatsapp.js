'use strict';
(() => {
  if (document.getElementById('arafWhatsapp')) return;
  document.body.insertAdjacentHTML('beforeend', `<a
  href="https://wa.me/966536448868?text=%D9%85%D8%B1%D8%AD%D8%A8%D9%8B%D8%A7%D8%8C%20%D8%A3%D8%B1%D8%BA%D8%A8%20%D9%81%D9%8A%20%D8%A7%D9%84%D8%A7%D8%B3%D8%AA%D9%81%D8%B3%D8%A7%D8%B1%20%D8%B9%D9%86%20%D8%AE%D8%AF%D9%85%D8%A9%20%D9%82%D8%A7%D9%86%D9%88%D9%86%D9%8A%D8%A9."
  class="araf-whatsapp"
  id="arafWhatsapp"
  target="_blank"
  rel="noopener noreferrer"
  aria-label="تواصل مع أعراف عبر واتساب"
>
  <span class="araf-whatsapp-hint">
    تحتاج مساعدة؟ تواصل معنا على واتساب
  </span>
  <span class="araf-whatsapp-btn" aria-hidden="true">
    <svg viewBox="0 0 32 32">
      <path d="M16.04 3C9.44 3 4.08 8.36 4.08 14.96c0 2.1.55 4.16 1.59 5.97L4 27.04l6.26-1.64a11.9 11.9 0 0 0 5.77 1.47h.01c6.6 0 11.96-5.36 11.96-11.96C28 8.36 22.64 3 16.04 3zm0 21.86h-.01a9.86 9.86 0 0 1-5.03-1.38l-.36-.21-3.71.97.99-3.61-.23-.37a9.88 9.88 0 1 1 8.35 4.6zm5.42-7.39c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.64.07-.3-.15-1.25-.46-2.38-1.47-.88-.78-1.47-1.75-1.64-2.05-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.67-1.62-.92-2.22-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.49s1.07 2.89 1.22 3.09c.15.2 2.1 3.21 5.09 4.5.71.31 1.27.49 1.7.63.72.23 1.37.2 1.88.12.57-.08 1.76-.72 2.01-1.42.25-.7.25-1.3.17-1.42-.07-.12-.27-.2-.57-.35z"/>
    </svg>
  </span>
</a>`);
  // Only the homepage introduces the shortcut automatically.
  if (document.currentScript?.hasAttribute('data-hint')) {
    const link = document.getElementById('arafWhatsapp');
    setTimeout(() => link.classList.add('show-hint'), 1200);
    setTimeout(() => link.classList.remove('show-hint'), 6000);
  }
})();
