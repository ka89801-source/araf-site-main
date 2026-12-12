// أضف صفًا لكل محامٍ بالترتيب المطلوب. ضع الصور المعتمدة فقط في هذا المجلد.
// { name: 'الاسم الكامل', photo: 'filename.webp' },
// لتحضير الصورة من خارج المستودع شغّل node ops/prepare-lawyer-photo.cjs INPUT filename.webp
const lawyers = [
];

if (lawyers.length) {
  import('./carousel.js').then(({showLawyers}) => showLawyers(lawyers));
}
