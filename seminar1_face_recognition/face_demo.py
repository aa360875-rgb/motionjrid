"""
Seminar 1 - Face Recognition with ConvNeXt : LIVE DEMO
======================================================

Try the trained model on your own photos, in a web page that opens in Colab
(and on your phone through the public gradio.live link it prints).

  * Verify (1:1)   : two photos -> same person or not, with the cosine similarity
  * Identify (1:N) : one photo  -> the 5 closest people in the LFW gallery (5,749 people)
  * Enroll         : add yourself (photo + name) to the gallery, then identify yourself

Run in Google Colab (GPU runtime), in the same folder as face_recognition_convnext.py:

    %run face_demo.py

Where the model comes from:
  1. trained weights from the main script, if they are still in this Colab session
     (/content/seminar1_outputs/checkpoints/convnext_t_final_weights.pt), or a file
     you upload / point to with  --weights path/to/file.pt
  2. otherwise the demo trains ConvNeXt-T by itself first (~20 min on a T4:
     1000 identities x 30 images, 15 epochs; resumable). Add "standard" for the
     full-size model (~75 min) or "quick" for a faster, weaker one (~10 min).

Other options:   %run face_demo.py train      -> retrain even if weights exist
                 %run face_demo.py --no-ui    -> only the self-test, no web page
"""
import os
import sys
import glob
import time
import importlib.util

_ARGV = [a.replace("\u2014", "--").replace("\u2013", "--") for a in sys.argv[1:]]
_WORDS = {a.lstrip("-").lower() for a in _ARGV}


def _arg_value(flag):
    for i, a in enumerate(_ARGV):
        if a == flag and i + 1 < len(_ARGV):
            return _ARGV[i + 1]
        if a.startswith(flag + "="):
            return a.split("=", 1)[1]
    return None


# ------------------------------------------------------------------------------------
# 1. load the main seminar script as a module (its main() does NOT run)
# ------------------------------------------------------------------------------------
def _find_main_script():
    here = os.path.dirname(os.path.abspath(__file__)) if "__file__" in globals() else os.getcwd()
    cands = []
    for d in dict.fromkeys([os.getcwd(), here, "/content"]):
        cands += sorted(glob.glob(os.path.join(d, "face_recognition_convnext*.py")))
    return cands[0] if cands else None


_MAIN = _find_main_script()
if _MAIN is None:
    raise SystemExit("face_recognition_convnext.py was not found next to face_demo.py.\n"
                     "Upload it to the same Colab folder (Files panel -> Upload) and run again.")
print(f"[demo] using model code from {_MAIN}")
_spec = importlib.util.spec_from_file_location("fr", _MAIN)
fr = importlib.util.module_from_spec(_spec)
sys.modules["fr"] = fr
_spec.loader.exec_module(fr)

np, torch, F, cv2, Image, plt = fr.np, fr.torch, fr.F, fr.cv2, fr.Image, fr.plt
from PIL import ImageOps, ImageDraw  # noqa: E402

CFG = fr.CFG
DEMO_SIZES = {"quick": (12, 500, 30), "standard": (30, 2000, 40), "full": (40, 0, 0)}
_user_size = next((w for w in DEMO_SIZES if w in _WORDS), None) or os.environ.get("FR_PRESET")
if _user_size is None:                                             # demo default (~20 min on T4)
    CFG.update(NUM_TRAIN_IDS=1000, MAX_IMGS_PER_ID=30)
    if _arg_value("--epochs") is None:
        CFG["EPOCHS"] = 15
SHOW = fr.IN_NOTEBOOK


def log(*a):
    fr.log(*a)


# ------------------------------------------------------------------------------------
# 2. model: find trained weights, or train ConvNeXt-T now
# ------------------------------------------------------------------------------------
EXP = dict(name="ConvNeXt-T", backbone="convnext_tiny.fb_in1k", loss="arcface+triplet")


def find_weights():
    explicit = _arg_value("--weights") or os.environ.get("FR_WEIGHTS")
    if explicit:
        if os.path.isfile(explicit):
            return explicit
        log(f"[demo] --weights file not found: {explicit}")
    roots = [fr.CKPT_DIR, "/content/drive/MyDrive/seminar1_outputs/checkpoints", "/content", os.getcwd()]
    names = ["convnext_t_final_weights.pt", "convnext_t_demo_final_weights.pt", "convnext_t.pt", "convnext_t_demo.pt"]
    for name in names:
        for r in roots:
            if r and os.path.isdir(r):
                hits = glob.glob(os.path.join(r, name)) or glob.glob(os.path.join(r, "**", name), recursive=True)
                if hits:
                    return hits[0]
    return None


def build_model(pretrained):
    m = fr.FaceEmbeddingNet(EXP["backbone"], CFG["EMB_DIM"], CFG["IMG_SIZE"], CFG["HEAD"],
                            pretrained, CFG["DROP_PATH"])
    return m.to(fr.DEVICE).to(memory_format=torch.channels_last).eval()


def load_weights(path):
    sd = torch.load(path, map_location=fr.DEVICE, weights_only=False)
    info = ""
    if isinstance(sd, dict) and "model" in sd and isinstance(sd["model"], dict):
        info = f" (checkpoint after {sd.get('epoch', -1) + 1} epochs)"
        sd = sd["model"]
    model = build_model(pretrained=False)
    model.load_state_dict(sd)
    log(f"[demo] loaded trained weights: {path}{info}")
    return model.eval()


def train_model(lfw_bench):
    if fr.DEVICE.type != "cuda" and not os.environ.get("DEMO_ALLOW_CPU"):
        raise SystemExit("No GPU and no trained weights. In Colab: Runtime -> Change runtime type -> T4 GPU, "
                         "then run again (or upload convnext_t_final_weights.pt and use --weights).")
    log(f"[demo] no trained weights found -> training ConvNeXt-T now: {CFG['EPOCHS']} epochs, "
        f"{CFG['NUM_TRAIN_IDS'] or 'all'} identities x <= {CFG['MAX_IMGS_PER_ID'] or 'all'} images")
    dl = fr.kaggle_download(CFG["KAGGLE_TRAIN"], CFG["TRAIN_DIR"])
    if dl is None:
        raise SystemExit("Training data could not be downloaded from Kaggle.")
    root = fr.find_class_root(dl) or fr.find_class_root(fr.maybe_extract_archives(dl))
    classes, files = fr.index_class_folders(root)
    rng = np.random.RandomState(CFG["SEED"])
    counts = np.array([len(f) for f in files])
    cand = [c for c in np.argsort(-counts, kind="stable") if counts[c] >= CFG["MIN_IMGS_PER_ID"]]
    if CFG["NUM_TRAIN_IDS"]:
        cand = cand[:CFG["NUM_TRAIN_IDS"]]
    paths, labels = [], []
    for new, c in enumerate(cand):
        fl = files[c]
        if CFG["MAX_IMGS_PER_ID"] and len(fl) > CFG["MAX_IMGS_PER_ID"]:
            fl = [fl[k] for k in sorted(rng.choice(len(fl), CFG["MAX_IMGS_PER_ID"], replace=False))]
        paths += fl
        labels += [new] * len(fl)
    log(f"[demo] training on {len(cand)} identities / {len(paths)} images")
    exp = dict(EXP, name="ConvNeXt-T demo")
    fr.seed_everything(CFG["SEED"])
    monitors = {"lfw": lfw_bench} if lfw_bench else {}
    model, _, ttime = fr.train_experiment(exp, dict(paths=paths, labels=np.array(labels)), monitors)
    out = os.path.join(fr.CKPT_DIR, "convnext_t_demo_final_weights.pt")
    torch.save(model.state_dict(), out)
    log(f"[demo] training done in {ttime / 60:.1f} min -> weights saved: {out}\n"
        f"[demo] download that file to keep it; next time upload it and run: %run face_demo.py --weights <file>")
    return model.eval()


# ------------------------------------------------------------------------------------
# 3. face detection + alignment for any photo (phone photos, screenshots, webcam)
# ------------------------------------------------------------------------------------
ALIGNER = None


def read_rgb(path_or_array):
    if path_or_array is None:
        return None
    if isinstance(path_or_array, np.ndarray):
        im = Image.fromarray(path_or_array)
    else:
        im = Image.open(path_or_array)
    im = ImageOps.exif_transpose(im).convert("RGB")
    w, h = im.size
    s = 1280 / max(w, h)
    if s < 1:
        im = im.resize((int(w * s), int(h * s)), Image.BILINEAR)
    return np.asarray(im)


def detect_align(img):
    """Largest face -> 112x112 aligned crop (same ArcFace template as training).
    Returns (crop, annotated_image, detection_prob) or (None, img, 0)."""
    if ALIGNER.method == "mtcnn":
        boxes, probs, lms = ALIGNER.mtcnn.detect(img, landmarks=True)
        if boxes is None or len(boxes) == 0:
            return None, img, 0.0
        boxes = np.asarray(boxes, np.float32)
        lms = np.asarray(lms, np.float32)
        j = int(np.argmax((boxes[:, 2] - boxes[:, 0]) * (boxes[:, 3] - boxes[:, 1])))
        crop = ALIGNER.warp(img, lms[j])
        if crop is None:
            return None, img, 0.0
        box, lm, prob = boxes[j], lms[j], float(probs[j])
    else:
        crops, meta = ALIGNER.align_batch([img])
        if not meta[0]["ok"]:
            return None, img, 0.0
        crop, box, lm, prob = crops[0], np.array(meta[0]["box"]), None, 1.0
    ann = Image.fromarray(img.copy())
    d = ImageDraw.Draw(ann)
    t = max(2, img.shape[1] // 200)
    d.rectangle([float(v) for v in box], outline=(37, 99, 235), width=t)
    if lm is not None:
        for x, y in lm:
            d.ellipse([x - t * 1.5, y - t * 1.5, x + t * 1.5, y + t * 1.5], fill=(16, 185, 129))
    return crop, np.asarray(ann), prob


@torch.no_grad()
def embed_crops(crops):
    return fr.embed_array(MODEL, np.stack(crops).astype(np.uint8))


def big(crop, size=224):
    return cv2.resize(crop, (size, size), interpolation=cv2.INTER_CUBIC)


def framed(crop, color, size=224, pad=8):
    out = np.full((size + 2 * pad, size + 2 * pad, 3), color, np.uint8)
    out[pad:pad + size, pad:pad + size] = big(crop, size)
    return out


# ------------------------------------------------------------------------------------
# 4. LFW gallery + decision threshold from the official LFW pairs
# ------------------------------------------------------------------------------------
def prepare_lfw():
    raw_dl = fr.kaggle_download(CFG["KAGGLE_RAW_LFW"], CFG["RAW_LFW_DIR"])
    if raw_dl is None:
        log("[demo] raw LFW not available -> identification gallery disabled")
        return None
    return fr.prepare_raw_lfw(raw_dl, ALIGNER)


def calibrate(raw):
    """Threshold = mean of the 10-fold best thresholds on the LFW pairs (same as the report)."""
    if raw and raw.get("pair_bench"):
        m, _ = fr.eval_pair_bench(MODEL, raw["pair_bench"])
        log(f"[demo] sanity check on LFW pairs ({len(raw['pair_bench']['labels'])} pairs): "
            f"accuracy {m['acc'] * 100:.2f}%  |  threshold {m['thr']:.3f}  |  FAR {m['far'] * 100:.2f}%  "
            f"FRR {m['frr'] * 100:.2f}%")
        return float(m["thr"]), m
    log("[demo] no LFW pairs -> using the threshold from the report (0.29)")
    return 0.29, None


class Gallery:
    def __init__(self, raw):
        self.names, self.cents, self.thumbs = [], np.zeros((0, CFG["EMB_DIM"]), np.float32), []
        self.n_lfw, self.counts = 0, []
        if raw is None:
            return
        log("[demo] embedding the LFW gallery ...")
        emb = fr.embed_array(MODEL, raw["aligned"])
        labels = raw["labels"]
        cents, thumbs = [], []
        for ci, name in enumerate(raw["classes"]):
            idx = np.where(labels == ci)[0]
            c = emb[idx].mean(0)
            cents.append(c / (np.linalg.norm(c) + 1e-9))
            thumbs.append(idx[0])
        self.names = [n.replace("_", " ") for n in raw["classes"]]
        self.cents = np.stack(cents).astype(np.float32)
        self.thumbs = [raw["aligned"][i] for i in thumbs]
        self.n_lfw = len(self.names)
        self.counts = np.bincount(labels, minlength=len(self.names)).tolist()
        log(f"[demo] gallery ready: {self.n_lfw} people / {len(labels)} photos")

    def enroll(self, name, emb, crop):
        if name in self.names[self.n_lfw:]:
            i = self.names.index(name, self.n_lfw)
            c = self.cents[i] * self.counts[i] + emb
            self.counts[i] += 1
            self.cents[i] = c / (np.linalg.norm(c) + 1e-9)
        else:
            self.names.append(name)
            self.cents = np.vstack([self.cents, emb[None]])
            self.thumbs.append(crop)
            self.counts.append(1)
        return len(self.names) - self.n_lfw

    def search(self, emb, k=5):
        if not len(self.names):
            return []
        s = self.cents @ emb
        top = np.argsort(-s)[:k]
        return [(self.names[i], float(s[i]), self.thumbs[i], i >= self.n_lfw) for i in top]


# ------------------------------------------------------------------------------------
# 5. the three actions (used by the web page and by the self-test)
# ------------------------------------------------------------------------------------
def verdict(score):
    band = 0.05
    if score >= THR + band:
        return "SAME", "✅ نفس الشخص"
    if score >= THR:
        return "SAME?", "🟡 غالباً نفس الشخص (قريب من الحد)"
    if score >= THR - band:
        return "DIFF?", "🟡 غالباً شخصين مختلفين (قريب من الحد)"
    return "DIFF", "❌ شخصين مختلفين"


def do_verify(a, b):
    ia, ib = read_rgb(a), read_rgb(b)
    if ia is None or ib is None:
        return None, "<div dir='rtl'>ارفع صورتين أولاً.</div>"
    ca, _, pa = detect_align(ia)
    cb, _, pb = detect_align(ib)
    miss = [n for n, c in (("الأولى", ca), ("الثانية", cb)) if c is None]
    if miss:
        return None, f"<div dir='rtl'>⚠️ ما لگيت وجه بالصورة {' و'.join(miss)}. جرّب صورة أوضح والوجه مقابل الكاميرا.</div>"
    t0 = time.time()
    ea, eb = embed_crops([ca, cb])
    score = float(ea @ eb)
    ms = (time.time() - t0) * 1000
    code, text = verdict(score)
    color = (16, 185, 129) if code.startswith("SAME") else (220, 38, 38)
    pair = np.concatenate([framed(ca, color), np.full((240, 12, 3), 255, np.uint8), framed(cb, color)], 1)
    md = (f"<div dir='rtl' style='font-size:1.15em'><h2>{text}</h2>"
          f"<b>درجة التشابه (cosine similarity):</b> {score:.3f}<br>"
          f"<b>الحد (threshold) المحسوب من LFW:</b> {THR:.3f} &nbsp;→ إذا التشابه ≥ الحد = نفس الشخص<br>"
          f"<b>ثقة كشف الوجه (MTCNN):</b> {pa * 100:.1f}% و {pb * 100:.1f}%<br>"
          f"<b>الوقت:</b> {ms:.0f} ms</div>")
    return pair, md


def do_identify(a):
    img = read_rgb(a)
    if img is None:
        return None, [], "<div dir='rtl'>ارفع صورة أولاً.</div>"
    crop, ann, p = detect_align(img)
    if crop is None:
        return img, [], "<div dir='rtl'>⚠️ ما لگيت وجه بالصورة.</div>"
    e = embed_crops([crop])[0]
    res = GALLERY.search(e, 5)
    if not res:
        return ann, [], "<div dir='rtl'>المعرض فارغ: سجّل أشخاص من تبويب التسجيل.</div>"
    items = [(big(t, 160), f"{i + 1}. {n}{' (مسجّل)' if mine else ''} : {s:.3f}")
             for i, (n, s, t, mine) in enumerate(res)]
    n0, s0 = res[0][0], res[0][1]
    if s0 >= THR:
        head = f"✅ هذا الشخص هو: <b>{n0}</b>"
    else:
        head = f"❓ شخص غير معروف: أقرب واحد ({n0}) تشابهه {s0:.3f} وهو أقل من الحد {THR:.3f}"
    md = (f"<div dir='rtl' style='font-size:1.15em'><h2>{head}</h2>"
          f"بحثنا بين <b>{len(GALLERY.names)}</b> شخص (LFW + المسجّلين). "
          f"تحت: أقرب 5 أشخاص ودرجة التشابه.</div>")
    return ann, items, md


def do_enroll(a, name):
    name = (name or "").strip()
    img = read_rgb(a)
    if img is None or not name:
        return None, "<div dir='rtl'>ارفع صورة واكتب الاسم.</div>"
    crop, ann, _ = detect_align(img)
    if crop is None:
        return img, "<div dir='rtl'>⚠️ ما لگيت وجه بالصورة.</div>"
    n = GALLERY.enroll(name, embed_crops([crop])[0], crop)
    return ann, (f"<div dir='rtl' style='font-size:1.15em'>✅ تم تسجيل <b>{name}</b>. "
                 f"عدد المسجّلين: {n}. هسه روح لتبويب <b>منو هذا؟</b> وارفع صورة ثانية إلك.</div>")


# ------------------------------------------------------------------------------------
# 6. self-test on real LFW photos (shows that it works before the web page opens)
# ------------------------------------------------------------------------------------
def pick_examples(raw):
    if raw is None:
        return []
    paths, labels, classes = raw["paths"], raw["labels"], raw["classes"]
    by = {c: [paths[i] for i in np.where(labels == k)[0]] for k, c in enumerate(classes)}
    big_ids = sorted(by, key=lambda c: -len(by[c]))
    ex = []
    a = big_ids[0]
    ex.append(("same person", by[a][0], by[a][5 % len(by[a])]))
    b = big_ids[1] if len(big_ids) > 1 else a
    ex.append(("different people", by[a][1 % len(by[a])], by[b][0]))
    if "Serena_Williams" in by and "Venus_Williams" in by:
        ex.append(("hard: sisters", by["Serena_Williams"][0], by["Venus_Williams"][0]))
    if "Colin_Powell" in by and len(by["Colin_Powell"]) > 3:
        ex.append(("same person", by["Colin_Powell"][0], by["Colin_Powell"][3]))
    out_dir = os.path.join(os.getcwd(), "face_demo_examples")
    os.makedirs(out_dir, exist_ok=True)
    res = []
    for title, p, q in ex:
        pair = []
        for src in (p, q):
            dst = os.path.join(out_dir, os.path.basename(src))
            if not os.path.exists(dst):
                Image.open(src).convert("RGB").save(dst, quality=95)
            pair.append(dst)
        res.append((title, pair[0], pair[1]))
    return res


def self_test(examples):
    if not examples:
        return
    log("\n[demo] self-test on LFW photos:")
    fig, axes = plt.subplots(1, len(examples), figsize=(4.2 * len(examples), 2.9))
    axes = np.atleast_1d(axes)
    for ax, (title, p, q) in zip(axes, examples):
        ca, _, _ = detect_align(read_rgb(p))
        cb, _, _ = detect_align(read_rgb(q))
        if ca is None or cb is None:
            ax.axis("off")
            continue
        ea, eb = embed_crops([ca, cb])
        s = float(ea @ eb)
        code, _ = verdict(s)
        same = code.startswith("SAME")
        log(f"   {title:18s} {os.path.basename(p):28s} vs {os.path.basename(q):28s} "
            f"similarity={s:.3f} -> {'SAME person' if same else 'DIFFERENT people'}")
        ax.imshow(np.concatenate([big(ca, 160), big(cb, 160)], 1))
        ax.set_title(f"{title}\nsim={s:.3f} -> {'SAME' if same else 'DIFFERENT'}",
                     color="#059669" if same else "#dc2626", fontsize=10)
        ax.axis("off")
    fig.suptitle(f"ConvNeXt-T face verification (threshold {THR:.3f})", fontsize=11)
    fig.tight_layout()
    path = os.path.join(fr.OUT_DIR, "demo_selftest.png")
    fig.savefig(path, dpi=120, bbox_inches="tight")
    if SHOW:
        from IPython.display import display
        display(fig)
    plt.close(fig)
    log(f"[demo] self-test figure: {path}")


# ------------------------------------------------------------------------------------
# 7. web page (Gradio)
# ------------------------------------------------------------------------------------
def build_ui(examples):
    if importlib.util.find_spec("gradio") is None:
        fr._pip_install("gradio")
    import gradio as gr

    intro = (f"<div dir='rtl'><h1>التعرّف على الوجوه باستخدام ConvNeXt</h1>"
             f"موديل ConvNeXt-T يحوّل كل وجه إلى بصمة من {CFG['EMB_DIM']} رقم، ويقارن البصمات بـ cosine similarity. "
             f"الحد (threshold) = <b>{THR:.3f}</b>"
             + (f" ، ودقة الموديل على LFW = <b>{METRICS['acc'] * 100:.2f}%</b>" if METRICS else "")
             + ". ارفع صورة من الموبايل، أو صوّر بالكاميرا.</div>")
    with gr.Blocks(title="Face Recognition - ConvNeXt") as demo:
        gr.HTML(intro)
        with gr.Tab("1) نفس الشخص؟ (Verification 1:1)"):
            with gr.Row():
                a = gr.Image(type="filepath", label="الصورة الأولى", sources=["upload", "webcam", "clipboard"])
                b = gr.Image(type="filepath", label="الصورة الثانية", sources=["upload", "webcam", "clipboard"])
            btn = gr.Button("قارن الوجهين", variant="primary")
            with gr.Row():
                pair = gr.Image(label="الوجوه بعد الكشف والمحاذاة (112×112)", interactive=False)
                res = gr.HTML()
            btn.click(do_verify, [a, b], [pair, res])
            if examples:
                gr.Examples([[p, q] for _, p, q in examples], [a, b], label="أمثلة من LFW (اضغط على مثال)")
        with gr.Tab("2) منو هذا؟ (Identification 1:N)"):
            with gr.Row():
                q = gr.Image(type="filepath", label="صورة الشخص", sources=["upload", "webcam", "clipboard"])
                det = gr.Image(label="الوجه المكتشف", interactive=False)
            btn2 = gr.Button("ابحث بالمعرض", variant="primary")
            res2 = gr.HTML()
            gal = gr.Gallery(label="أقرب 5 أشخاص", columns=5, height=260)
            btn2.click(do_identify, [q], [det, gal, res2])
            if examples:
                gr.Examples([[p] for _, p, _ in examples], [q], label="أمثلة")
        with gr.Tab("3) سجّل نفسك (Enroll)"):
            gr.HTML("<div dir='rtl'>ارفع صورة إلك واكتب اسمك، بعدين روح لتبويب <b>منو هذا؟</b> "
                    "وارفع صورة ثانية إلك، وشوف إذا الموديل يعرفك.</div>")
            with gr.Row():
                e_img = gr.Image(type="filepath", label="صورتك", sources=["upload", "webcam", "clipboard"])
                e_out = gr.Image(label="الوجه المكتشف", interactive=False)
            name = gr.Textbox(label="الاسم", placeholder="مثلاً: Ali")
            btn3 = gr.Button("سجّل", variant="primary")
            res3 = gr.HTML()
            btn3.click(do_enroll, [e_img, name], [e_out, res3])
    return demo


# ------------------------------------------------------------------------------------
# 8. run
# ------------------------------------------------------------------------------------
def run():
    global ALIGNER, MODEL, THR, METRICS, GALLERY
    t0 = time.time()
    fr.setup_dirs()
    fr.seed_everything(CFG["SEED"])
    log(f"[demo] device: {torch.cuda.get_device_name(0) if fr.DEVICE.type == 'cuda' else 'CPU'}")
    ALIGNER = fr.FaceAligner(fr.DEVICE)
    raw = prepare_lfw()
    w = None if "train" in _WORDS else find_weights()
    MODEL = load_weights(w) if w else train_model(raw.get("pair_bench") if raw else None)
    THR, METRICS = calibrate(raw)
    GALLERY = Gallery(raw)
    examples = pick_examples(raw)
    self_test(examples)
    log(f"[demo] ready in {(time.time() - t0) / 60:.1f} min")
    if "no-ui" in _WORDS:
        return
    demo = build_ui(examples)
    log("[demo] opening the web page. Use the public https://....gradio.live link to open it on your phone.")
    demo.launch(share=fr.IN_COLAB or "share" in _WORDS, debug=False, inline=SHOW, quiet=True,
                server_port=int(os.environ.get("DEMO_PORT", "7860")))


ALIGNER = MODEL = GALLERY = METRICS = None
THR = 0.29
if __name__ == "__main__":
    run()
