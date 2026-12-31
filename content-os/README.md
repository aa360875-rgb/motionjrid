# Content OS علي تك

نظام محتوى شخصي يشتغل على حاسبتك: فكرة، فحص تكرار، هوك وسكربت، مراجعة، ونشر.

## التشغيل

**Windows:** انقر نقرتين على `start.bat`. يفتح المتصفح وحده. خلي النافذة السودة مفتوحة وأنت تشتغل.

**أو يدوياً:**

يحتاج Node 22.18 أو أحدث.

```bash
cd content-os
npm install
npm start          # http://localhost:4310
```

حتى تشتغل اقتراحات Claude، انسخ `.env.example` إلى `.env` وحط `ANTHROPIC_API_KEY`. بدونه كل شي يشتغل باليد.

| الأمر | الوظيفة |
|---|---|
| `npm test` | اختبارات القواعد |
| `npm run typecheck` | فحص الأنواع |
| `npm run backup` | نسخة احتياطية مفحوصة داخل `data/backups/` |

بياناتك بملف `data/content-os.db`، وما ينرفع على GitHub. انسخ مجلد `data/backups` لمكان ثاني بنفسك.

## الهوية داخل الواجهة

- **60 / 30 / 10:** خلفية Bone Ceramic، والشريط الجانبي Substrate، و Lime مسار واحد فقط.
- **النقطة:** نقطة حرف الـ i بالشعار يطلع منها مسار يوصل للقسم اللي بيه خطوتك الجاية. ماكو Lime بمكان ثاني.
- **زاوية 45°:** نفس زوايا حروف الشعار، بالأزرار وبخطوط الربط بين الهوك والأقسام.
- **الخط:** ثمانية إذا منصّب على الحاسبة، وإلا IBM Plex Sans Arabic. اللاتيني Poppins مثل ورقة الهوية.
- **Fiber Gray** للحدود. النص الثانوي الصغير أغمق منه (`#4A5751`) لأن الأصلي ضعيف القراءة على Bone.

الشعار بصيغة SVG داخل `brand/`، مرسوم من الصورة. إذا عندك الملف الأصلي استعمله بدله.

التصميم الكامل والمراحل الجاية: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## الواجهة
- **اليوم:** خطوتك الجاية وأسبوعك.
- **الأغلفة:** اضغط على أي غلاف حتى تغيّر نصه وتصميمه وتنزله PNG بحجم 1080×1920.
- **السحب:** اسحب غلاف الموضوع على المرحلة الثانية بشريط المراحل. «منشورة» ما تنوصل بالسحب، بس بتأكيد النشر من الطابور.
- **اللقطات:** بالاستوديو، تشوف السكربت كشريط لقطات. المدة تقديرية حسب سرعة حچيك اللي تكتبها.
- **الكيبورد:** `Ctrl+K` يفتح البحث. **الليلي:** من أسفل القائمة.

## Hosted version

`npm run build:hosted` folds the whole app into one page, `dist/hosted/index.html`, for publishing as a claude.ai artifact. The page runs the same routes as the server (`server/routes.ts`) on SQLite compiled to JavaScript, and `web/src/hosted/` supplies what a browser lacks:

| Computer version | Hosted version |
|---|---|
| Database file on disk | Compressed copy in the page's `db` store, last 5 earlier copies kept |
| `ANTHROPIC_API_KEY` | The viewer's own Claude account (`sample`) |
| RSS sources | Web search by Claude |
| Browser download | `downloads` capability |

It needs these capabilities declared: `db`, `sample` (with `webSearch`), `downloads`. The two versions do not share data.
