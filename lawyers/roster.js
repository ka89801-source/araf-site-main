import {showLawyers} from './carousel.js';

// أضف صفًا لكل محامٍ بالترتيب المطلوب. ضع الصور المعتمدة فقط في هذا المجلد.
// { name: 'الاسم الكامل', photo: 'filename.webp' },
// لتحضير الصورة من خارج المستودع شغّل node ops/prepare-lawyer-photo.cjs INPUT filename.webp
const lawyers = [
  { name: 'المحامي سُهيل الشهري', photo: 'suhail-alshahri.webp' },
  { name: 'المحامية إشراق عبده', photo: 'ishraq-abduh.webp' },
];

const previewHost = 'araf-site-main-git-dev-aaraf-ai-v1-ka89801-sources-projects.vercel.app';
const demo = !lawyers.length && location.hostname === previewHost;

if (lawyers.length) {
  showLawyers(lawyers);
} else if (demo) {
  const names = [
    'فهد عبدالله الحربي', 'سارة ناصر العتيبي', 'سلمان أحمد الدوسري',
    'ريم خالد السبيعي', 'عمر صالح الزهراني', 'نورة سعد القحطاني',
    'فيصل علي الغامدي', 'هند ماجد المطيري', 'عبدالله حسن الشمري'
  ];
  document.querySelector('#lawyers .wl-section-desc').textContent =
    'معاينة تجريبية بأسماء افتراضية وصور مولّدة بالذكاء الاصطناعي.';
  showLawyers(names.map((name, index) => ({name, photo: 'demo-' + (index + 1) + '.webp'})));
}
