---
title: Face Recognition ConvNeXt-T
colorFrom: blue
colorTo: indigo
sdk: gradio
sdk_version: 6.34.0
python_version: "3.11"
app_file: app.py
pinned: false
license: mit
short_description: Face verification and identification with ConvNeXt-T
---

# التعرّف على الوجوه باستخدام ConvNeXt-T

موقع مشروع السمنار الأول. أي شخص يفتح الرابط يقدر:

- **التحقق (1:1):** يرفع صورتين ويعرف هل هما لنفس الشخص، مع قيمة التشابه.
- **التسجيل:** يضيف أشخاص (اسم + صورة) لمعرض خاص بيه.
- **التعرّف (1:N):** يرفع صورة ويطلع أقرب 5 أشخاص من اللي سجّلهم.

المسار نفس مسار التدريب بالضبط: MTCNN (5 نقاط) ← محاذاة على قالب ArcFace بحجم 112×112
← ConvNeXt-T + رأس flatten ← embedding بطول 512 ← تشابه جيب التمام بعتبة 0.291.

النتائج من تقرير السمنار: دقة LFW تساوي 96.80%، و Rank-1 على LFW تساوي 80.9%.

## الملفات

| الملف | شنو بيه |
|---|---|
| `app.py` | الموقع كامل (Gradio) والنموذج والمحاذاة |
| `requirements.txt` | المكتبات |
| `mtcnn_lite/` | كاشف الوجوه MTCNN، منسوخ من facenet-pytorch (رخصة MIT) |
| `convnext_t_final_weights.pt` | أوزان النموذج المدرَّب (ترفعها انت، حجمها حوالي 120 MB) |

## تشغيله على حاسبتك

```bash
pip install -r requirements.txt
python app.py
```

ثم افتح http://127.0.0.1:7860 . يشتغل على CPU، كل صورة تاخذ حوالي ثانية.

الصور والبصمات اللي يرفعها الزائر ما تنحفظ على السيرفر؛ المعرض موجود بس بجلسته.

## رفعه كموقع على Hugging Face Spaces (مجاني)

1. سوّي حساب على huggingface.co.
2. من صورتك فوق: **New Space**. الاسم مثلاً `face-recognition-convnext`، الـ SDK اختار **Gradio**
   والقالب **Blank**، الـ Hardware خليه **CPU basic (free)**، وخليه **Public**. ثم **Create Space**.
3. بصفحة الـ Space: **Files** ← **Add file** ← **Upload files**. اسحب كل محتويات هذا المجلد
   (`app.py` و `requirements.txt` و `README.md` ومجلد `mtcnn_lite`) ويّاها ملف الأوزان
   `convnext_t_final_weights.pt`، ثم **Commit changes to main**.
4. انتظر 3 إلى 5 دقايق لحد ما تصير الحالة **Running**. الرابط يصير:
   `https://huggingface.co/spaces/<اسم-حسابك>/face-recognition-convnext`

الـ Space المجاني ينام إذا محد فتحه 48 ساعة، وأول زيارة بعدها تصحّيه خلال دقيقة تقريباً.
