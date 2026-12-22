"""
Face recognition with ConvNeXt-T : web app (Seminar 1)
=====================================================

The trained model from face_recognition_convnext.py, served as a website with Gradio.
Anyone who opens the link can:

  * Verify (1:1)    : two photos -> same person or not, with the cosine similarity
  * Enroll          : add people (name + photo) to their own gallery
  * Identify (1:N)  : one photo -> the closest enrolled people

Each visitor gets a private gallery that lives only in their browser session:
nothing is written to disk and nobody else can see it.

Pipeline (identical to the training script):
  MTCNN (5 landmarks) -> similarity transform to the ArcFace 112x112 template
  -> resize to 128x128 -> ConvNeXt-T + flatten embedding head -> 512-D
  -> embedding(img) + embedding(flipped img), L2-normalised -> cosine similarity

Run it anywhere:
  pip install -r requirements.txt
  python app.py                      # http://127.0.0.1:7860

It needs the trained weights next to this file: convnext_t_final_weights.pt
(from seminar1_outputs/checkpoints/ in the Colab results), or set FR_WEIGHTS=path.
"""
import os
import html

import cv2
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
import timm
import gradio as gr
from PIL import Image, ImageOps

from mtcnn_lite import MTCNN

HERE = os.path.dirname(os.path.abspath(__file__))
WEIGHTS = os.environ.get("FR_WEIGHTS", os.path.join(HERE, "convnext_t_final_weights.pt"))

# --- settings that must match the training run --------------------------------------
BACKBONE = "convnext_tiny.fb_in1k"
EMB_DIM, IMG_SIZE, ALIGN_SIZE = 512, 128, 112
HEAD_REDUCE_CH, HEAD_DROPOUT = 256, 0.2
THRESHOLD = 0.291          # best LFW threshold (10-fold) of ConvNeXt-T in the seminar report
BAND = 0.05                # +-band around the threshold reported as "uncertain"
MAX_SIDE = 1280            # big phone photos are scaled down before detection
TOP_K = 5

ARCFACE_TEMPLATE = np.array([[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366],
                             [41.5493, 92.3655], [70.7299, 92.2041]], dtype=np.float32)
MEAN = torch.tensor([0.485, 0.456, 0.406]).view(1, 3, 1, 1) * 255.0
STD = torch.tensor([0.229, 0.224, 0.225]).view(1, 3, 1, 1) * 255.0

# --- model (same classes as the training script) ------------------------------------
class EmbeddingHead(nn.Module):
    def __init__(self, in_ch, h, w, emb_dim, red_ch, dropout):
        super().__init__()
        self.kind = "flatten"
        self.reduce = nn.Sequential(nn.Conv2d(in_ch, red_ch, 1, bias=False),
                                    nn.BatchNorm2d(red_ch), nn.PReLU(red_ch))
        self.drop = nn.Dropout(dropout)
        self.fc = nn.Linear(red_ch * h * w, emb_dim, bias=False)
        self.bn = nn.BatchNorm1d(emb_dim)

    def forward(self, f):
        return self.bn(self.fc(self.drop(torch.flatten(self.reduce(f), 1))))


class FaceEmbeddingNet(nn.Module):
    def __init__(self):
        super().__init__()
        self.backbone = timm.create_model(BACKBONE, pretrained=False, num_classes=0)
        self.backbone.eval()
        c, h, w = self.backbone.forward_features(torch.zeros(1, 3, IMG_SIZE, IMG_SIZE)).shape[1:]
        self.head = EmbeddingHead(c, h, w, EMB_DIM, HEAD_REDUCE_CH, HEAD_DROPOUT)

    def forward(self, x):
        return self.head(self.backbone.forward_features(x))


def load_model(path):
    if not os.path.isfile(path):
        return None, f"ملف الأوزان غير موجود: {os.path.basename(path)}"
    sd = torch.load(path, map_location="cpu", weights_only=False)
    if isinstance(sd, dict) and isinstance(sd.get("model"), dict):
        sd = sd["model"]
    model = FaceEmbeddingNet()
    model.load_state_dict(sd)
    return model.eval(), None


MODEL, MODEL_ERROR = load_model(WEIGHTS)
DETECTOR = MTCNN(keep_all=True, min_face_size=40, thresholds=[0.6, 0.7, 0.7],
                 post_process=False, device="cpu")


# --- face pipeline --------------------------------------------------------------------
def read_rgb(path):
    if not path:
        return None
    img = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
    if max(img.size) > MAX_SIDE:
        img.thumbnail((MAX_SIDE, MAX_SIDE))
    return np.asarray(img)


def align(img):
    """Largest face -> aligned 112x112 crop, or None when no face is found."""
    with torch.inference_mode():
        boxes, _, lms = DETECTOR.detect(img, landmarks=True)
    if boxes is None or lms is None or len(boxes) == 0:
        return None
    boxes, lms = np.asarray(boxes, np.float32), np.asarray(lms, np.float32)
    j = int(np.argmax((boxes[:, 2] - boxes[:, 0]) * (boxes[:, 3] - boxes[:, 1])))
    M, _ = cv2.estimateAffinePartial2D(lms[j], ARCFACE_TEMPLATE, method=cv2.LMEDS)
    if M is None:
        return None
    return cv2.warpAffine(img, M, (ALIGN_SIZE, ALIGN_SIZE), borderValue=0.0)


@torch.inference_mode()
def embed(face):
    x = torch.from_numpy(face[None]).permute(0, 3, 1, 2).float()
    x = F.interpolate((x - MEAN) / STD, size=(IMG_SIZE, IMG_SIZE), mode="bilinear", align_corners=False)
    e = MODEL(x) + MODEL(torch.flip(x, dims=[3]))
    return F.normalize(e, dim=1)[0].numpy()


def face_from(path):
    """-> (aligned crop, embedding, error message)"""
    if MODEL is None:
        return None, None, MODEL_ERROR
    img = read_rgb(path)
    if img is None:
        return None, None, "ارفع صورة أولاً."
    face = align(img)
    if face is None:
        return None, None, "ما لقيت وجه واضح بالصورة. جرّب صورة أقرب للوجه وبإضاءة أحسن."
    return face, embed(face), None


# --- result cards (plain HTML, all user text escaped) ----------------------------------
def verdict(score):
    if score >= THRESHOLD + BAND:
        return "same", "نفس الشخص"
    if score >= THRESHOLD:
        return "maybe", "غالباً نفس الشخص (قريب من الحد)"
    if score >= THRESHOLD - BAND:
        return "maybe", "غالباً شخصين مختلفين (قريب من الحد)"
    return "diff", "شخصين مختلفين"


def gauge(score):
    pos = min(max((score + 0.2) / 1.2, 0), 1) * 100
    thr = (THRESHOLD + 0.2) / 1.2 * 100
    return (f'<div class="gauge"><span class="thr" style="left:{thr:.1f}%"></span>'
            f'<span class="val" style="left:{pos:.1f}%"></span></div>'
            f'<div class="gscale"><span>-0.2</span><span>العتبة {THRESHOLD}</span><span>1.0</span></div>')


def msg(text, kind="warn"):
    return f'<div class="card {kind}"><p>{html.escape(text)}</p></div>'


def do_verify(a, b):
    fa, ea, err = face_from(a)
    if err:
        return None, None, msg("الصورة الأولى: " + err)
    fb, eb, err = face_from(b)
    if err:
        return fa, None, msg("الصورة الثانية: " + err)
    s = float(ea @ eb)
    kind, label = verdict(s)
    out = (f'<div class="card {kind}"><h3>{label}</h3>'
           f'<p class="big" dir="ltr">{s:.3f}</p><p>تشابه جيب التمام (cosine similarity)، والعتبة {THRESHOLD}</p>'
           f'{gauge(s)}</div>')
    return fa, fb, out


def gallery_table(gal):
    if not gal:
        return '<div class="card"><p>المعرض فارغ. سجّل أول شخص من الأعلى.</p></div>'
    rows = "".join(f"<tr><td>{html.escape(n)}</td><td>{len(v)}</td></tr>" for n, v in gal.items())
    return (f'<div class="card"><table><thead><tr><th>الاسم</th><th>عدد الصور</th></tr></thead>'
            f'<tbody>{rows}</tbody></table></div>')


def do_enroll(name, path, gal):
    gal = dict(gal or {})
    name = (name or "").strip()[:60]
    if not name:
        return None, msg("اكتب الاسم أولاً."), gallery_table(gal), gal
    face, e, err = face_from(path)
    if err:
        return None, msg(err), gallery_table(gal), gal
    gal[name] = list(gal.get(name, [])) + [e.tolist()]
    n = len(gal[name])
    note = f"تمت إضافة {name}" + (f" (صار عنده {n} صور)" if n > 1 else "") + ". تقدر تضيف صور ثانية لنفس الاسم حتى يصير أدق."
    return face, msg(note, "same"), gallery_table(gal), gal


def do_identify(path, gal):
    face, e, err = face_from(path)
    if err:
        return None, msg(err)
    if not gal:
        return face, msg("المعرض فارغ. سجّل أشخاص من تبويب التسجيل أولاً.")
    names = list(gal)
    cents = np.stack([np.mean(np.asarray(gal[n], np.float32), 0) for n in names])
    cents /= np.linalg.norm(cents, axis=1, keepdims=True)
    scores = cents @ e
    order = np.argsort(-scores)[:TOP_K]
    best = float(scores[order[0]])
    if best >= THRESHOLD:
        head = f'<h3>هذا على الأغلب: <bdi>{html.escape(names[order[0]])}</bdi></h3>'
        kind = "same" if best >= THRESHOLD + BAND else "maybe"
    else:
        head = "<h3>شخص غير مسجّل</h3><p>ولا واحد من المعرض فوق العتبة.</p>"
        kind = "diff"
    rows = "".join(
        f'<tr><td>{r + 1}</td><td><bdi>{html.escape(names[i])}</bdi></td>'
        f'<td dir="ltr">{scores[i]:.3f}</td>'
        f'<td><div class="bar"><span style="width:{max(scores[i], 0) * 100:.0f}%"></span></div></td></tr>'
        for r, i in enumerate(order))
    return face, (f'<div class="card {kind}">{head}<table><thead><tr><th>#</th><th>الاسم</th>'
                  f'<th>التشابه</th><th></th></tr></thead><tbody>{rows}</tbody></table></div>')


def do_clear():
    return {}, gallery_table({}), msg("انمسح المعرض.", "same")


# --- page ---------------------------------------------------------------------------------
CSS = """
.gradio-container{direction:rtl;font-family:'Readex Pro',Tahoma,sans-serif !important;max-width:1100px !important}
.gradio-container input,.gradio-container textarea{direction:rtl}
.card{border-radius:14px;padding:16px 18px;border:1px solid var(--border-color-primary);background:var(--background-fill-secondary)}
.card h3{margin:0 0 6px;font-size:22px}
.card p{margin:4px 0}
.card.same{border-color:#16a34a;background:color-mix(in srgb,#16a34a 10%,var(--background-fill-secondary))}
.card.diff{border-color:#dc2626;background:color-mix(in srgb,#dc2626 9%,var(--background-fill-secondary))}
.card.maybe,.card.warn{border-color:#d97706;background:color-mix(in srgb,#d97706 10%,var(--background-fill-secondary))}
.card .big{font-size:40px;font-weight:700;line-height:1.1;text-align:right}
.card table{width:100%;border-collapse:collapse;margin-top:8px}
.card th,.card td{text-align:right;padding:6px 8px;border-bottom:1px solid var(--border-color-primary)}
.gauge{position:relative;height:12px;border-radius:6px;margin-top:14px;direction:ltr;
 background:linear-gradient(90deg,#dc2626 0%,#d97706 36%,#16a34a 48%,#16a34a 100%)}
.gauge .thr{position:absolute;top:-4px;width:2px;height:20px;background:var(--body-text-color)}
.gauge .val{position:absolute;top:-5px;width:22px;height:22px;margin-left:-11px;border-radius:50%;
 background:var(--background-fill-primary);border:4px solid var(--body-text-color)}
.gscale{display:flex;justify-content:space-between;direction:ltr;font-size:13px;opacity:.75;margin-top:4px}
.bar{height:10px;border-radius:5px;background:var(--border-color-primary);direction:ltr;min-width:80px}
.bar span{display:block;height:100%;border-radius:5px;background:#2563eb}
"""
HEAD = ('<link rel="preconnect" href="https://fonts.googleapis.com">'
        '<link href="https://fonts.googleapis.com/css2?family=Readex+Pro:wght@400;600;700&display=swap" rel="stylesheet">')

INTRO = f"""
# التعرّف على الوجوه باستخدام ConvNeXt-T

نموذج السمنار الأول مدرَّب على 2,000 شخص من CASIA-WebFace بخسارة ArcFace + Triplet.
دقته على LFW تساوي **96.80%**، و Rank-1 على LFW تساوي **80.9%**.

ارفع صورة أو صوّر بالكاميرا. النموذج يكشف الوجه بـ MTCNN، ويحاذيه على قالب 112×112،
ثم يحوّله إلى بصمة (embedding) بطول 512 ويقارن بتشابه جيب التمام (العتبة {THRESHOLD}).
"""
PRIVACY = ("المعرض خاص بيك وموجود بس بهذي الجلسة: الصور والبصمات ما تنحفظ على السيرفر، "
           "وتنمسح من تسد الصفحة أو تحدّثها.")


def build():
    with gr.Blocks(title="التعرّف على الوجوه | ConvNeXt-T") as demo:
        gal = gr.State({})
        gr.Markdown(INTRO, rtl=True)
        if MODEL is None:
            gr.HTML(msg(MODEL_ERROR + " ارفع convnext_t_final_weights.pt بجانب app.py ثم أعد تشغيل التطبيق.", "diff"))

        with gr.Tab("التحقق (\u20661:1\u2069)"):
            gr.Markdown("هل الصورتان لنفس الشخص؟", rtl=True)
            with gr.Row():
                a = gr.Image(type="filepath", label="الصورة الأولى", sources=["upload", "webcam", "clipboard"], height=300)
                b = gr.Image(type="filepath", label="الصورة الثانية", sources=["upload", "webcam", "clipboard"], height=300)
            vbtn = gr.Button("قارن الصورتين", variant="primary")
            with gr.Row():
                fa = gr.Image(label="الوجه الأول بعد المحاذاة", height=180, interactive=False)
                fb = gr.Image(label="الوجه الثاني بعد المحاذاة", height=180, interactive=False)
                vout = gr.HTML()
            vbtn.click(do_verify, [a, b], [fa, fb, vout])

        with gr.Tab("التسجيل"):
            gr.Markdown("سجّل أشخاص بالمعرض (اسم + صورة). كل ما تضيف صور أكثر لنفس الاسم يصير التعرّف أدق.\n\n" + PRIVACY, rtl=True)
            with gr.Row():
                with gr.Column():
                    name = gr.Textbox(label="الاسم", max_length=60, rtl=True)
                    p = gr.Image(type="filepath", label="صورة الشخص", sources=["upload", "webcam", "clipboard"], height=300)
                    with gr.Row():
                        ebtn = gr.Button("أضف للمعرض", variant="primary")
                        cbtn = gr.Button("امسح المعرض")
                with gr.Column():
                    ef = gr.Image(label="الوجه بعد المحاذاة", height=180, interactive=False)
                    eout = gr.HTML()
                    gtab = gr.HTML(gallery_table({}))
            ebtn.click(do_enroll, [name, p, gal], [ef, eout, gtab, gal])
            cbtn.click(do_clear, None, [gal, gtab, eout])

        with gr.Tab("التعرّف (\u20661:N\u2069)"):
            gr.Markdown("منو هذا الشخص من بين اللي سجّلتهم؟", rtl=True)
            with gr.Row():
                with gr.Column():
                    q = gr.Image(type="filepath", label="الصورة", sources=["upload", "webcam", "clipboard"], height=300)
                    ibtn = gr.Button("تعرّف على الوجه", variant="primary")
                with gr.Column():
                    qf = gr.Image(label="الوجه بعد المحاذاة", height=180, interactive=False)
                    iout = gr.HTML()
            ibtn.click(do_identify, [q, gal], [qf, iout])

        gr.Markdown("السمنار الأول · هندسة الحاسوب · الجامعة المستنصرية. "
                    "الكود الكامل للتدريب والتقييم في face_recognition_convnext.py.", rtl=True)
    return demo


if __name__ == "__main__":
    build().queue(max_size=32).launch(
        server_name=os.environ.get("HOST", "0.0.0.0"),
        server_port=int(os.environ.get("PORT", 7860)),
        css=CSS, head=HEAD, theme=gr.themes.Soft(),
    )
