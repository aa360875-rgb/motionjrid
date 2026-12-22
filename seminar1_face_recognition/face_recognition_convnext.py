#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
=====================================================================================
 SEMINAR 1 - Face Recognition with ConvNeXt
 From an ImageNet classifier to a face-embedding network (verification + identification)
=====================================================================================

HOW TO RUN (Google Colab)
-------------------------
 1. Runtime -> Change runtime type -> GPU (a free T4 is enough).
 2. Upload this file to Colab, then in a cell run:
    %run face_recognition_convnext.py --preset quick --drive      (first test run, ~30 min)
    %run face_recognition_convnext.py --preset standard --drive   (full seminar run, 30 epochs)
    Flags: --preset quick|standard|full   --epochs N   --drive (save to Google Drive)   --loss-ablation
 3. Everything is written to /content/seminar1_outputs :
        report.md / report.html  - the seminar report (design, loss, protocol, results)
        tables/*.csv             - accuracy, FAR/FRR, identification, ablation tables
        figures/*.png            - ROC, CMC, score histograms, confusion matrices, hard pairs ...
        /content/seminar1_outputs.zip - report + tables + figures zipped for download
 4. If Colab disconnects, just run it again: finished/partial trainings are resumed
    from checkpoints. Set SAVE_TO_DRIVE=True below to keep checkpoints on Google Drive.

KAGGLE DATA (downloaded automatically with kagglehub; public datasets need no login)
 - Training   : CASIA-WebFace, 10.5K ids / 491K imgs, aligned 112x112   yakhyokhuja/webface-112x112
 - Benchmarks : LFW, CALFW, CPLFW, AgeDB-30 (aligned 112x112 + pair lists)
                                                    yakhyokhuja/agedb-30-calfw-cplfw-lfw-aligned-112x112
 - Raw LFW    : original 250x250 "in the wild" photos (for our own detect/align step)
                                                    jessicali9530/lfw-dataset
 If Kaggle ever asks for credentials, the script asks you to upload kaggle.json
 (Kaggle -> Settings -> API -> Create New Token) or reads Colab secrets KAGGLE_USERNAME/KAGGLE_KEY.

WHAT THE SCRIPT DOES (= the seminar tasks)
 1. Face preprocessing : MTCNN face detection -> 5 landmarks -> similarity transform -> 112x112 crop
 2. Backbone           : ImageNet-pretrained ConvNeXt-T, classification head removed
 3. Embedding head     : 1x1 conv -> flatten -> FC -> BN  =>  512-D L2-normalised embedding
 4. Training loss      : ArcFace (additive angular margin) + batch-hard triplet loss
 5. Evaluation         : 10-fold verification on LFW/CALFW/CPLFW/AgeDB-30/CASIA-holdout
                         (Acc, AUC, EER, TAR@FAR, FAR/FRR) and gallery/probe identification
                         (CMC, Rank-1/5/10, open-set DIR@FAR)
 6. Ablation           : ConvNeXt-T vs ResNet-50 under exactly the same protocol
 7. Deliverables       : report, tables, hard-pair / similarity / confusion analysis
"""

# =====================================================================================
# 0. ENVIRONMENT SETUP  (installs only what is missing - never touches Colab's torch)
# =====================================================================================
import os
import sys
import subprocess
import importlib.util


def _pip_install(*pkgs):
    print("[setup] pip install", " ".join(pkgs))
    subprocess.run([sys.executable, "-m", "pip", "install", "-q", *pkgs], check=False)


_REQUIRED = {"timm": "timm", "kagglehub": "kagglehub", "cv2": "opencv-python-headless",
             "sklearn": "scikit-learn", "pandas": "pandas", "tqdm": "tqdm",
             "matplotlib": "matplotlib", "PIL": "pillow"}
_missing = [pkg for mod, pkg in _REQUIRED.items() if importlib.util.find_spec(mod) is None]
if _missing:
    _pip_install(*_missing)
if importlib.util.find_spec("facenet_pytorch") is None:
    # --no-deps: facenet-pytorch pins an old torch; its MTCNN works fine with the new one.
    _pip_install("--no-deps", "facenet-pytorch")

import json
import math
import time
import random
import re
import glob
import pickle
import tarfile
import zipfile
import warnings
from collections import defaultdict, Counter
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pandas as pd
import cv2
from PIL import Image


def _in_notebook():
    try:
        from IPython import get_ipython
        ip = get_ipython()
        return ip is not None and "IPKernelApp" in ip.config
    except Exception:
        return False


def _in_colab():
    try:
        return importlib.util.find_spec("google.colab") is not None
    except (ImportError, ValueError):
        return False


IN_NOTEBOOK = _in_notebook()
IN_COLAB = _in_colab()

import matplotlib
if not IN_NOTEBOOK:
    matplotlib.use("Agg")
import matplotlib.pyplot as plt

import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import Dataset, DataLoader, Sampler
import timm
from sklearn.metrics import roc_curve, auc as sk_auc
from sklearn.model_selection import StratifiedKFold
from sklearn.manifold import TSNE
from tqdm.auto import tqdm

warnings.filterwarnings("ignore", category=UserWarning)
warnings.filterwarnings("ignore", category=FutureWarning)

# =====================================================================================
# 1. CONFIGURATION  (edit here)
# =====================================================================================
CFG = dict(
    # ---- run size ------------------------------------------------------------------
    # "quick"    : 500 ids,  ~15K imgs, 12 epochs  -> ~25 min on a T4 (pipeline check)
    # "standard" : 2000 ids, ~80K imgs, 30 epochs  -> ~2-2.5 h on a T4 (default)
    # "full"     : all 10.5K ids / 490K imgs, 40 epochs -> many hours (Colab Pro / A100)
    PRESET="standard",
    EPOCHS=None,            # None -> preset value (12 / 30 / 40). Put a number to override.
    NUM_TRAIN_IDS=None,     # None -> preset value; 0 = all identities
    MAX_IMGS_PER_ID=None,   # None -> preset value; 0 = all images of an identity
    MIN_IMGS_PER_ID=5,      # identities with fewer images are not used for training
    HOLDOUT_IDS=500,        # CASIA identities kept out of training (val + 2nd test set)
    HOLDOUT_IMGS_PER_ID=10,

    # ---- experiments (ablation: same protocol, only the backbone changes) ------------
    EXPERIMENTS=[
        dict(name="ConvNeXt-T", backbone="convnext_tiny.fb_in1k", loss="arcface+triplet"),
        dict(name="ResNet-50", backbone="resnet50.tv2_in1k", loss="arcface+triplet"),
    ],
    # extra loss ablation on ConvNeXt-T (ArcFace only / triplet only). Doubles run time.
    RUN_LOSS_ABLATION=False,

    # ---- model ---------------------------------------------------------------------
    IMG_SIZE=128,           # aligned 112x112 faces are resized to 128 -> 4x4 final map for both nets
    EMB_DIM=512,
    HEAD="flatten",         # "flatten" (keeps face layout, ArcFace-style) or "gap"
    HEAD_REDUCE_CH=256,
    HEAD_DROPOUT=0.2,
    DROP_PATH=0.1,
    PRETRAINED=True,

    # ---- optimisation ----------------------------------------------------------------
    P=32, K=4,              # PK sampling: 32 identities x 4 images = batch 128
    LR_BACKBONE=3e-4,
    LR_HEAD=1.5e-3,
    WEIGHT_DECAY=0.05,
    ARC_WEIGHT_DECAY=5e-4,
    WARMUP_EPOCHS=1,
    MIN_LR_RATIO=0.01,
    GRAD_CLIP=5.0,
    AUGMENT=True,

    # ---- losses ----------------------------------------------------------------------
    ARC_S=64.0,
    ARC_M=0.5,
    ARC_M_WARMUP_EPOCHS=2,  # margin ramps 0 -> ARC_M (stabilises the first epochs)
    TRIPLET_MARGIN=0.3,
    TRIPLET_WEIGHT=1.0,

    # ---- evaluation ------------------------------------------------------------------
    EVAL_EVERY=2,           # monitor LFW + holdout accuracy every N epochs
    N_FOLDS=10,
    FLIP_TTA=True,          # embedding = emb(img) + emb(flipped img)

    # ---- data sources ----------------------------------------------------------------
    KAGGLE_TRAIN="yakhyokhuja/webface-112x112",
    KAGGLE_BENCH="yakhyokhuja/agedb-30-calfw-cplfw-lfw-aligned-112x112",
    KAGGLE_RAW_LFW="jessicali9530/lfw-dataset",
    TRAIN_DIR="",           # optional local folders (skip the download)
    BENCH_DIR="",
    RAW_LFW_DIR="",

    # ---- output ----------------------------------------------------------------------
    OUT_DIR="/content/seminar1_outputs" if os.path.isdir("/content") else "./seminar1_outputs",
    CACHE_DIR="/content/seminar1_cache" if os.path.isdir("/content") else "./seminar1_cache",
    SAVE_TO_DRIVE=False,    # True -> outputs + checkpoints in MyDrive/seminar1_outputs
    AUTO_DOWNLOAD_ZIP=False,
    NUM_WORKERS=None,       # None -> number of CPU cores (max 8)
    SEED=42,
)

PRESETS = {
    "quick":    dict(EPOCHS=12, NUM_TRAIN_IDS=500, MAX_IMGS_PER_ID=30),
    "standard": dict(EPOCHS=30, NUM_TRAIN_IDS=2000, MAX_IMGS_PER_ID=40),
    "full":     dict(EPOCHS=40, NUM_TRAIN_IDS=0, MAX_IMGS_PER_ID=0),
}


def _cli_args():
    """Optional command-line flags (work with %run):
         %run face_recognition_convnext.py --preset quick --drive --epochs 50 --loss-ablation
    Unknown arguments (e.g. Jupyter's '-f kernel.json') are ignored."""
    # phones often auto-correct "--" into an en/em dash: normalise it back
    argv = [re.sub(r"^[\u2012\u2013\u2014\u2015\u2212]+", "--", a) for a in sys.argv[1:]]
    out = {}
    for a in argv:                       # bare words also work: "quick", "standard", "full", "drive"
        w = a.lstrip("-").lower()
        if w in PRESETS:
            out["PRESET"] = w
        elif w == "drive":
            out["SAVE_TO_DRIVE"] = True

    def value_after(flag):
        if flag in argv:
            i = argv.index(flag)
            return argv[i + 1] if i + 1 < len(argv) else None
        for a in argv:
            if a.startswith(flag + "="):
                return a.split("=", 1)[1]
        return None

    if value_after("--preset"):
        out["PRESET"] = value_after("--preset")
    if value_after("--epochs"):
        out["EPOCHS"] = int(value_after("--epochs"))
    if "--drive" in argv:
        out["SAVE_TO_DRIVE"] = True
    if "--loss-ablation" in argv:
        out["RUN_LOSS_ABLATION"] = True
    return out


def _finalise_config(cfg):
    """Priority: command-line flags > FR_<KEY> environment variables > values in CFG > preset."""
    cli = _cli_args()
    preset = str(cli.get("PRESET", os.environ.get("FR_PRESET", cfg["PRESET"]))).strip()
    preset = (preset.split() or [""])[0].strip("'\"").lower()      # tolerate "quick %env ..." pastes
    if preset not in PRESETS:
        print(f"[config] WARNING: unknown preset '{preset}', using '{cfg['PRESET']}'. "
              f"Valid: {', '.join(PRESETS)}")
        preset = cfg["PRESET"]
    cfg["PRESET"] = preset
    for k in list(cfg):
        env = os.environ.get("FR_" + k)
        if env is not None and k != "PRESET":
            env = env.strip()
            try:
                cfg[k] = json.loads(env)
            except json.JSONDecodeError:
                low = env.split()[0].lower() if env.split() else env
                cfg[k] = True if low in ("true", "yes", "on") else False if low in ("false", "no", "off") else env
    cfg.update({k: v for k, v in cli.items() if k != "PRESET"})
    for k, v in PRESETS[preset].items():
        if cfg.get(k) is None:
            cfg[k] = v
    if cfg["NUM_WORKERS"] is None:
        cfg["NUM_WORKERS"] = max(1, min(8, os.cpu_count() or 2))
    if cfg["RUN_LOSS_ABLATION"]:
        base = cfg["EXPERIMENTS"][0]
        cfg["EXPERIMENTS"] = cfg["EXPERIMENTS"] + [
            dict(name=f"{base['name']} (ArcFace only)", backbone=base["backbone"], loss="arcface"),
            dict(name=f"{base['name']} (Triplet only)", backbone=base["backbone"], loss="triplet"),
        ]
    print(f"[config] preset={cfg['PRESET']}  epochs={cfg['EPOCHS']}  save_to_drive={cfg['SAVE_TO_DRIVE']}  "
          f"loss_ablation={cfg['RUN_LOSS_ABLATION']}")
    return cfg


CFG = _finalise_config(CFG)

DEVICE = torch.device("cuda" if torch.cuda.is_available() else "cpu")
USE_AMP = DEVICE.type == "cuda"
AMP_DTYPE = torch.bfloat16 if (USE_AMP and torch.cuda.get_device_capability()[0] >= 8) else torch.float16
IMG_EXT = (".jpg", ".jpeg", ".png", ".bmp", ".webp")
ALIGN_SIZE = 112

OUT_DIR = FIG_DIR = TAB_DIR = CKPT_DIR = None
_LOG_FILE = None


def log(*args):
    msg = " ".join(str(a) for a in args)
    print(msg, flush=True)
    if _LOG_FILE:
        with open(_LOG_FILE, "a", encoding="utf-8") as f:
            f.write(msg + "\n")


def setup_dirs():
    global OUT_DIR, FIG_DIR, TAB_DIR, CKPT_DIR, _LOG_FILE
    out = CFG["OUT_DIR"]
    if CFG["SAVE_TO_DRIVE"] and IN_COLAB:
        from google.colab import drive
        drive.mount("/content/drive")
        out = "/content/drive/MyDrive/seminar1_outputs"
    OUT_DIR = out
    FIG_DIR = os.path.join(out, "figures")
    TAB_DIR = os.path.join(out, "tables")
    CKPT_DIR = os.path.join(out, "checkpoints")
    for d in (OUT_DIR, FIG_DIR, TAB_DIR, CKPT_DIR, CFG["CACHE_DIR"]):
        os.makedirs(d, exist_ok=True)
    _LOG_FILE = os.path.join(out, "log.txt")


def seed_everything(seed):
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    torch.cuda.manual_seed_all(seed)


def slugify(s):
    return re.sub(r"[^A-Za-z0-9]+", "_", s).strip("_").lower()


def save_fig(fig, name):
    path = os.path.join(FIG_DIR, name)
    fig.savefig(path, dpi=130, bbox_inches="tight")
    if IN_NOTEBOOK:
        from IPython.display import display
        display(fig)
    plt.close(fig)
    return path


# =====================================================================================
# 2. DATA: Kaggle download + dataset discovery
# =====================================================================================
def setup_kaggle_credentials():
    """Return True if new credentials were configured (so a retry makes sense)."""
    if os.environ.get("KAGGLE_USERNAME") and os.environ.get("KAGGLE_KEY"):
        return False
    if IN_COLAB:
        try:
            from google.colab import userdata
            u, k = userdata.get("KAGGLE_USERNAME"), userdata.get("KAGGLE_KEY")
            if u and k:
                os.environ["KAGGLE_USERNAME"], os.environ["KAGGLE_KEY"] = u, k
                log("[kaggle] using Colab secrets KAGGLE_USERNAME / KAGGLE_KEY")
                return True
        except Exception:
            pass
    if IN_COLAB and IN_NOTEBOOK:
        try:
            from google.colab import files
            log("[kaggle] Please upload kaggle.json (Kaggle -> Settings -> API -> Create New Token)")
            uploaded = files.upload()
            for _, data in uploaded.items():
                creds = json.loads(data.decode("utf-8"))
                kdir = os.path.expanduser("~/.kaggle")
                os.makedirs(kdir, exist_ok=True)
                with open(os.path.join(kdir, "kaggle.json"), "w") as f:
                    json.dump(creds, f)
                os.chmod(os.path.join(kdir, "kaggle.json"), 0o600)
                os.environ["KAGGLE_USERNAME"], os.environ["KAGGLE_KEY"] = creds["username"], creds["key"]
                return True
        except Exception as e:
            log(f"[kaggle] credential upload failed: {e}")
    return False


def kaggle_download(slug, override=""):
    if override:
        if os.path.isdir(override):
            log(f"[data] using local folder for {slug}: {override}")
            return override
        log(f"[data] local folder '{override}' not found -> downloading {slug}")
    try:
        import kagglehub
    except ImportError:
        log("[data] kagglehub is not installed")
        return None
    for attempt in (1, 2):
        try:
            log(f"[data] downloading Kaggle dataset '{slug}' (cached after the first run) ...")
            path = kagglehub.dataset_download(slug)
            log(f"[data]   -> {path}")
            return path
        except Exception as e:
            log(f"[data] kagglehub failed for '{slug}': {type(e).__name__}: {e}")
            if attempt == 1 and not setup_kaggle_credentials():
                break
    return None


def maybe_extract_archives(root):
    """Extract .zip/.tar archives found inside a downloaded dataset folder (once)."""
    for arc in glob.glob(os.path.join(root, "**", "*"), recursive=True):
        low = arc.lower()
        if not (low.endswith(".zip") or low.endswith(".tar") or low.endswith(".tar.gz") or low.endswith(".tgz")):
            continue
        dest = os.path.join(CFG["CACHE_DIR"], "extracted", slugify(os.path.basename(arc)))
        if os.path.isdir(dest) and os.listdir(dest):
            continue
        log(f"[data] extracting {arc}")
        os.makedirs(dest, exist_ok=True)
        try:
            if low.endswith(".zip"):
                with zipfile.ZipFile(arc) as z:
                    z.extractall(dest)
            else:
                with tarfile.open(arc) as t:
                    t.extractall(dest)
        except Exception as e:
            log(f"[data]   extraction failed: {e}")
    return os.path.join(CFG["CACHE_DIR"], "extracted")


def _dir_has_images(path, limit=30):
    try:
        for i, e in enumerate(os.scandir(path)):
            if e.is_file() and e.name.lower().endswith(IMG_EXT):
                return True
            if i >= limit:
                break
    except OSError:
        pass
    return False


def find_class_root(root, min_classes=10, max_depth=5):
    """Find the folder whose sub-folders are identity folders (the most of them)."""
    best, best_n = None, 0
    stack = [(root, 0)]
    while stack:
        d, depth = stack.pop()
        try:
            subs = [e for e in os.scandir(d) if e.is_dir()]
        except OSError:
            continue
        if len(subs) >= min_classes:
            probe = subs[:8]
            if sum(_dir_has_images(s.path) for s in probe) >= max(1, len(probe) // 2):
                if len(subs) > best_n:
                    best, best_n = d, len(subs)
                continue
        if depth < max_depth and len(subs) <= 300:
            stack.extend((s.path, depth + 1) for s in subs)
    return best


def index_class_folders(root):
    """Return class names and, for every class, its sorted list of image paths (cached)."""
    cache = os.path.join(CFG["CACHE_DIR"], f"index_{slugify(root)[-80:]}.json")
    if os.path.exists(cache):
        with open(cache) as f:
            d = json.load(f)
        return d["classes"], [[os.path.join(root, c, x) for x in files] for c, files in zip(d["classes"], d["files"])]
    classes = sorted(e.name for e in os.scandir(root) if e.is_dir())
    files = []
    for c in tqdm(classes, desc="indexing identities", leave=False):
        files.append(sorted(e.name for e in os.scandir(os.path.join(root, c))
                            if e.is_file() and e.name.lower().endswith(IMG_EXT)))
    keep = [i for i, f in enumerate(files) if len(f) > 0]
    classes, files = [classes[i] for i in keep], [files[i] for i in keep]
    with open(cache, "w") as f:
        json.dump(dict(classes=classes, files=files), f)
    return classes, [[os.path.join(root, c, x) for x in fl] for c, fl in zip(classes, files)]


def load_images(paths, size=ALIGN_SIZE, desc="loading images"):
    """Load a list of image files into one uint8 array (N, size, size, 3)."""
    def _load(p):
        img = Image.open(p).convert("RGB")
        if img.size != (size, size):
            img = img.resize((size, size), Image.BILINEAR)
        return np.asarray(img, dtype=np.uint8)

    out = np.empty((len(paths), size, size, 3), np.uint8)
    with ThreadPoolExecutor(max_workers=16) as ex:
        for i, arr in enumerate(tqdm(ex.map(_load, paths), total=len(paths), desc=desc, leave=False)):
            out[i] = arr
    return out


def make_folds(labels, n_folds=10, seed=0):
    """Official benchmark order (10 consecutive balanced blocks) if present, else stratified."""
    n = len(labels)
    if n % n_folds == 0 and n >= n_folds * 10:
        blk = labels.reshape(n_folds, -1).mean(1)
        if np.all((blk > 0.3) & (blk < 0.7)):
            return np.repeat(np.arange(n_folds), n // n_folds)
    folds = np.zeros(n, dtype=int)
    skf = StratifiedKFold(n_splits=min(n_folds, int(np.bincount(labels).min())), shuffle=True, random_state=seed)
    for f, (_, te) in enumerate(skf.split(np.zeros(n), labels)):
        folds[te] = f
    return folds


def build_pair_bench(name, path_pairs, labels, source, note=""):
    """path_pairs: list of (key_a, key_b). source: paths (list) or dict key->array index + array."""
    keys = sorted(set(k for p in path_pairs for k in p))
    pos = {k: i for i, k in enumerate(keys)}
    ia = np.array([pos[a] for a, _ in path_pairs])
    ib = np.array([pos[b] for _, b in path_pairs])
    labels = np.asarray(labels, dtype=int)
    if isinstance(source, tuple):              # (array, key->index)
        arr, kidx = source
        images = arr[[kidx[k] for k in keys]]
    else:
        images = load_images(keys, desc=f"loading {name}")
    return dict(name=name, images=images, keys=keys, ia=ia, ib=ib, labels=labels,
                folds=make_folds(labels, CFG["N_FOLDS"]), note=note)


# ---------- benchmark pair lists (OpenSphere *_ann.txt, InsightFace *.bin, LFW pairs) --
BENCH_NAMES = {"lfw": "LFW", "calfw": "CALFW", "cplfw": "CPLFW", "agedb_30": "AgeDB-30",
               "agedb30": "AgeDB-30", "agedb": "AgeDB-30", "cfp_fp": "CFP-FP", "cfp_ff": "CFP-FF"}
BENCH_ORDER = ["LFW", "CALFW", "CPLFW", "AgeDB-30", "CFP-FP", "CFP-FF"]


def parse_ann_file(path):
    pairs, labels = [], []
    with open(path, encoding="utf-8", errors="ignore") as f:
        for line in f:
            toks = line.replace(",", " ").split()
            imgs = [t for t in toks if t.lower().endswith(IMG_EXT)]
            labs = [t for t in toks if t in ("0", "1", "-1", "True", "False", "true", "false")]
            if len(imgs) != 2 or not labs:
                continue
            pairs.append((imgs[0], imgs[1]))
            labels.append(1 if labs[0] in ("1", "True", "true") else 0)
    return pairs, labels


def resolve_pair_paths(pairs, ann_path, search_root):
    key = os.path.basename(ann_path).lower().replace("_ann.txt", "")
    ann_dir = os.path.dirname(ann_path)
    bases = [ann_dir, os.path.dirname(ann_dir)]
    for d in glob.glob(os.path.join(search_root, "**", f"{key}*"), recursive=True):
        if os.path.isdir(d):
            bases += [d, os.path.dirname(d)]
    first = pairs[0][0]
    for b in bases:
        if os.path.exists(os.path.join(b, first)) and os.path.exists(os.path.join(b, pairs[0][1])):
            return [(os.path.join(b, a), os.path.join(b, c)) for a, c in pairs]
    # fallback: match by the last 2 / last path component
    idx2, idx1 = {}, defaultdict(list)
    for dp, _, files in os.walk(search_root):
        for fn in files:
            if fn.lower().endswith(IMG_EXT):
                full = os.path.join(dp, fn)
                idx2[os.path.basename(dp) + "/" + fn] = full
                idx1[fn].append(full)

    def look(p):
        parts = p.replace("\\", "/").split("/")
        k2 = "/".join(parts[-2:])
        if k2 in idx2:
            return idx2[k2]
        cand = idx1.get(parts[-1], [])
        return cand[0] if len(cand) == 1 else None

    out = [(look(a), look(c)) for a, c in pairs]
    return out if all(a and c for a, c in out) else None


def load_insightface_bin(path, name):
    with open(path, "rb") as f:
        bins, issame = pickle.load(f, encoding="bytes")
    imgs = np.empty((len(bins), ALIGN_SIZE, ALIGN_SIZE, 3), np.uint8)
    for i, b in enumerate(tqdm(bins, desc=f"decoding {name}", leave=False)):
        a = cv2.imdecode(np.frombuffer(bytes(b), np.uint8), cv2.IMREAD_COLOR)[:, :, ::-1]
        if a.shape[:2] != (ALIGN_SIZE, ALIGN_SIZE):
            a = cv2.resize(a, (ALIGN_SIZE, ALIGN_SIZE))
        imgs[i] = a
    labels = np.asarray(issame, dtype=int)
    n = len(labels)
    return dict(name=name, images=imgs, keys=[f"{name}#{i}" for i in range(len(imgs))],
                ia=np.arange(n) * 2, ib=np.arange(n) * 2 + 1, labels=labels,
                folds=make_folds(labels, CFG["N_FOLDS"]), note="InsightFace .bin")


def discover_benchmarks(root):
    benches = {}
    for ann in sorted(glob.glob(os.path.join(root, "**", "*_ann.txt"), recursive=True)):
        key = os.path.basename(ann).lower().replace("_ann.txt", "")
        if any(w in key for w in ("combined", "all", "merged", "total")):
            log(f"[data] {os.path.basename(ann)}: union of the other benchmarks -> skipped (no duplicates)")
            continue
        name = BENCH_NAMES.get(key, key.upper())
        if name in benches:
            continue
        pairs, labels = parse_ann_file(ann)
        if len(pairs) < 20:
            log(f"[data] {ann}: could not parse pairs, skipped")
            continue
        resolved = resolve_pair_paths(pairs, ann, root)
        if resolved is None:
            log(f"[data] {ann}: image paths could not be resolved, skipped")
            continue
        b = build_pair_bench(name, resolved, labels, None, note="aligned 112x112 (benchmark release)")
        benches[name] = b
        log(f"[data] benchmark {name:9s}: {len(labels)} pairs ({int(np.sum(labels))} genuine), "
            f"{len(b['keys'])} images")
    for bf in sorted(glob.glob(os.path.join(root, "**", "*.bin"), recursive=True)):
        key = os.path.basename(bf).lower()[:-4]
        name = BENCH_NAMES.get(key, key.upper())
        if name in benches:
            continue
        try:
            benches[name] = load_insightface_bin(bf, name)
            log(f"[data] benchmark {name:9s}: {len(benches[name]['labels'])} pairs (.bin)")
        except Exception as e:
            log(f"[data] {bf}: not a readable InsightFace .bin ({e})")
    return {k: benches[k] for k in sorted(benches, key=lambda n: BENCH_ORDER.index(n) if n in BENCH_ORDER else 99)}


def parse_lfw_pairs_file(path):
    """Official LFW pairs.txt or Kaggle pairs.csv -> [(name1, n1, name2, n2, same)]."""
    rows = []
    with open(path, encoding="utf-8", errors="ignore") as f:
        for line in f:
            t = [x for x in re.split(r"[,\t ]+", line.strip()) if x]
            if len(t) == 3 and t[1].isdigit() and t[2].isdigit():
                rows.append((t[0], int(t[1]), t[0], int(t[2]), 1))
            elif len(t) == 4 and t[1].isdigit() and t[3].isdigit():
                rows.append((t[0], int(t[1]), t[2], int(t[3]), 0))
    return rows


# =====================================================================================
# 3. FACE PREPROCESSING: detect -> 5 landmarks -> similarity transform -> 112x112 crop
# =====================================================================================
# Standard ArcFace 112x112 landmark template (left eye, right eye, nose, mouth L, mouth R)
ARCFACE_TEMPLATE = np.array([[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366],
                             [41.5493, 92.3655], [70.7299, 92.2041]], dtype=np.float32)


class FaceAligner:
    """MTCNN (facenet-pytorch) detection + landmark-based similarity alignment.
    Falls back to OpenCV Haar detection + crop, and finally to a fixed centre crop."""

    def __init__(self, device):
        self.method = "mtcnn"
        try:
            from facenet_pytorch import MTCNN
            self.mtcnn = MTCNN(keep_all=True, min_face_size=30, thresholds=[0.6, 0.7, 0.7],
                               post_process=False, device=device)
        except Exception as e:
            log(f"[align] MTCNN unavailable ({e}); using OpenCV Haar cascade")
            self.method = "haar"
            self.haar = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")

    @staticmethod
    def warp(img, landmarks):
        M, _ = cv2.estimateAffinePartial2D(landmarks.astype(np.float32), ARCFACE_TEMPLATE, method=cv2.LMEDS)
        if M is None:
            return None
        return cv2.warpAffine(img, M, (ALIGN_SIZE, ALIGN_SIZE), borderValue=0.0)

    @staticmethod
    def center_crop(img):
        h, w = img.shape[:2]
        crop = img[int(0.212 * h):int(0.732 * h), int(0.24 * w):int(0.76 * w)]
        return cv2.resize(crop, (ALIGN_SIZE, ALIGN_SIZE))

    @staticmethod
    def pick_central(boxes, shape):
        h, w = shape[:2]
        c = np.stack([(boxes[:, 0] + boxes[:, 2]) / 2, (boxes[:, 1] + boxes[:, 3]) / 2], 1)
        d = np.linalg.norm(c - np.array([w / 2, h / 2]), axis=1)
        return int(np.argmin(d))

    def align_batch(self, imgs):
        """imgs: list of HxWx3 uint8 RGB (same size). Returns aligned crops + metadata."""
        out, meta = [], []
        if self.method == "mtcnn":
            try:
                boxes, probs, lms = self.mtcnn.detect(imgs, landmarks=True)
            except Exception:
                boxes = probs = lms = [None] * len(imgs)
            for img, b, p, l in zip(imgs, boxes, probs, lms):
                if b is not None and l is not None and len(b) > 0:
                    b = np.asarray(np.stack(list(b)), dtype=np.float32)
                    l = np.asarray(np.stack(list(l)), dtype=np.float32)
                    j = self.pick_central(b, img.shape)
                    crop = self.warp(img, l[j])
                    if crop is not None:
                        out.append(crop)
                        meta.append(dict(ok=True, box=b[j].tolist(), lm=l[j].tolist(), prob=float(p[j])))
                        continue
                out.append(self.center_crop(img))
                meta.append(dict(ok=False))
        else:
            for img in imgs:
                gray = cv2.cvtColor(img, cv2.COLOR_RGB2GRAY)
                faces = self.haar.detectMultiScale(gray, 1.1, 5, minSize=(40, 40))
                if len(faces):
                    bx = np.array([[x, y, x + w, y + h] for x, y, w, h in faces], dtype=np.float32)
                    x0, y0, x1, y1 = bx[self.pick_central(bx, img.shape)]
                    m = 0.15 * (x1 - x0)
                    H, W = img.shape[:2]
                    crop = img[max(0, int(y0 - m)):min(H, int(y1 + m)), max(0, int(x0 - m)):min(W, int(x1 + m))]
                    out.append(cv2.resize(crop, (ALIGN_SIZE, ALIGN_SIZE)))
                    meta.append(dict(ok=True, box=[float(x0), float(y0), float(x1), float(y1)], lm=None, prob=1.0))
                else:
                    out.append(self.center_crop(img))
                    meta.append(dict(ok=False))
        return out, meta

    def align_paths(self, paths, batch_size=32):
        aligned = np.empty((len(paths), ALIGN_SIZE, ALIGN_SIZE, 3), np.uint8)
        metas = []
        for i in tqdm(range(0, len(paths), batch_size), desc=f"face detection + alignment ({self.method})"):
            imgs = [np.asarray(Image.open(p).convert("RGB")) for p in paths[i:i + batch_size]]
            groups = defaultdict(list)                  # MTCNN batches need equal image sizes
            for j, im in enumerate(imgs):
                groups[im.shape].append(j)
            res = [None] * len(imgs)
            for _, idxs in groups.items():
                crops, meta = self.align_batch([imgs[j] for j in idxs])
                for j, c, m in zip(idxs, crops, meta):
                    res[j] = (c, m)
            for j, (c, m) in enumerate(res):
                aligned[i + j] = c
                metas.append(m)
        return aligned, metas


def prepare_raw_lfw(raw_root, aligner):
    """Run our own detect/align pipeline on raw LFW -> pair bench + identification bench."""
    img_root = find_class_root(raw_root)
    if img_root is None:
        log("[lfw-raw] identity folders not found")
        return None
    classes, files = index_class_folders(img_root)
    paths = [p for fl in files for p in fl]
    labels = np.array([ci for ci, fl in enumerate(files) for _ in fl])
    cache = os.path.join(CFG["CACHE_DIR"], f"lfw_aligned_{aligner.method}.npz")
    if os.path.exists(cache):
        z = np.load(cache, allow_pickle=True)
        aligned, metas = z["aligned"], list(z["meta"])
        log(f"[lfw-raw] loaded cached aligned faces ({len(aligned)})")
    else:
        aligned, metas = aligner.align_paths(paths)
        np.savez(cache, aligned=aligned, meta=np.array(metas, dtype=object))
    det_rate = float(np.mean([m["ok"] for m in metas]))
    log(f"[lfw-raw] {len(paths)} images / {len(classes)} identities, detection+alignment success {det_rate*100:.2f}%")

    res = dict(img_root=img_root, paths=paths, labels=labels, classes=classes, aligned=aligned,
               metas=metas, det_rate=det_rate, method=aligner.method)
    # verification pairs: official LFW pairs file
    pf = [p for p in glob.glob(os.path.join(raw_root, "**", "*"), recursive=True)
          if os.path.basename(p).lower() in ("pairs.csv", "pairs.txt")]
    if pf:
        key_index = {os.path.relpath(p, img_root).replace("\\", "/"): i for i, p in enumerate(paths)}
        rows = parse_lfw_pairs_file(pf[0])
        pairs, labs = [], []
        for n1, i1, n2, i2, same in rows:
            a, b = f"{n1}/{n1}_{i1:04d}.jpg", f"{n2}/{n2}_{i2:04d}.jpg"
            if a in key_index and b in key_index:
                pairs.append((a, b))
                labs.append(same)
        if len(pairs) >= 100:
            res["pair_bench"] = build_pair_bench("LFW (our alignment)", pairs, labs, (aligned, key_index),
                                                 note=f"raw LFW + our {aligner.method} alignment")
            log(f"[lfw-raw] official pairs: {len(pairs)} ({int(np.sum(labs))} genuine)")
    res["ident_bench"] = build_ident_bench("LFW", aligned, labels, classes)
    return res


def build_ident_bench(name, images, labels, classes, seed=0):
    """Closed-set gallery/probe split: 1 gallery image per identity with >=2 images,
    the other images are probes; identities with 1 image are open-set distractors."""
    by = defaultdict(list)
    for i, l in enumerate(labels):
        by[int(l)].append(i)
    gallery, probes, distract = [], [], []
    for l, idx in sorted(by.items()):
        if len(idx) >= 2:
            gallery.append(idx[0])
            probes.extend(idx[1:])
        else:
            distract.extend(idx)
    return dict(name=name, images=images, labels=np.asarray(labels), classes=classes,
                gallery=np.array(gallery), probes=np.array(probes), distractors=np.array(distract, dtype=int))


def make_random_pairs(labels, n_pos, n_neg, rng):
    by = defaultdict(list)
    for i, l in enumerate(labels):
        by[int(l)].append(i)
    multi = [l for l, v in by.items() if len(v) >= 2]
    ids = list(by)
    max_pos = sum(len(v) * (len(v) - 1) // 2 for v in by.values())
    n_pos = min(n_pos, max_pos // 2)
    n_neg = min(n_neg, n_pos)
    pos, neg = set(), set()
    while len(pos) < n_pos:
        l = multi[rng.randint(len(multi))]
        a, b = rng.choice(by[l], 2, replace=False)
        pos.add((min(a, b), max(a, b)))
    while len(neg) < n_neg:
        l1, l2 = rng.choice(len(ids), 2, replace=False)
        a, b = rng.choice(by[ids[l1]]), rng.choice(by[ids[l2]])
        neg.add((min(a, b), max(a, b)))
    pairs = [(a, b, 1) for a, b in pos] + [(a, b, 0) for a, b in neg]
    rng.shuffle(pairs)
    return pairs


# =====================================================================================
# 4. TRAINING DATA PIPELINE
# =====================================================================================
class FaceTrainDataset(Dataset):
    """Returns uint8 HWC tensors; normalisation + resizing happen on the GPU."""

    def __init__(self, paths, labels, augment):
        self.paths, self.labels = paths, labels
        from torchvision import transforms as T
        self.aug = T.Compose([
            T.RandomHorizontalFlip(),
            T.RandomApply([T.RandomResizedCrop(ALIGN_SIZE, scale=(0.85, 1.0), ratio=(0.95, 1.05))], p=0.3),
            T.RandomApply([T.ColorJitter(0.25, 0.25, 0.2)], p=0.5),
            T.RandomGrayscale(p=0.05),
        ]) if augment else None

    def __len__(self):
        return len(self.paths)

    def __getitem__(self, i):
        img = Image.open(self.paths[i]).convert("RGB")
        if img.size != (ALIGN_SIZE, ALIGN_SIZE):
            img = img.resize((ALIGN_SIZE, ALIGN_SIZE), Image.BILINEAR)
        if self.aug is not None:
            img = self.aug(img)
        return torch.from_numpy(np.asarray(img, dtype=np.uint8).copy()), int(self.labels[i])


class PKBatchSampler(Sampler):
    """Each batch = P identities x K images (needed for batch-hard triplet mining)."""

    def __init__(self, labels, P, K, steps, seed=0):
        self.by_id = defaultdict(list)
        for i, l in enumerate(labels):
            self.by_id[int(l)].append(i)
        self.ids = np.array(sorted(self.by_id))
        self.P, self.K, self.steps, self.seed, self.epoch = min(P, len(self.ids)), K, steps, seed, 0

    def set_epoch(self, e):
        self.epoch = e

    def __len__(self):
        return self.steps

    def __iter__(self):
        rng = np.random.RandomState(self.seed + 1000 * self.epoch)
        for _ in range(self.steps):
            batch = []
            for c in rng.choice(self.ids, self.P, replace=False):
                pool = self.by_id[int(c)]
                batch.extend(rng.choice(pool, self.K, replace=len(pool) < self.K).tolist())
            yield batch


_MEAN = torch.tensor([0.485, 0.456, 0.406]).view(1, 3, 1, 1) * 255.0
_STD = torch.tensor([0.229, 0.224, 0.225]).view(1, 3, 1, 1) * 255.0


_NORM_DEV = {}


def to_model_input(x_uint8_nhwc):
    """uint8 NHWC (CPU) -> normalised float NCHW on the GPU, resized to IMG_SIZE."""
    if "mean" not in _NORM_DEV:
        _NORM_DEV["mean"], _NORM_DEV["std"] = _MEAN.to(DEVICE), _STD.to(DEVICE)
    x = x_uint8_nhwc.to(DEVICE, non_blocking=True).permute(0, 3, 1, 2).float()
    x = (x - _NORM_DEV["mean"]) / _NORM_DEV["std"]
    if x.shape[-1] != CFG["IMG_SIZE"]:
        x = F.interpolate(x, size=(CFG["IMG_SIZE"], CFG["IMG_SIZE"]), mode="bilinear", align_corners=False)
    return x.contiguous(memory_format=torch.channels_last)


def autocast():
    return torch.autocast(device_type=DEVICE.type, dtype=AMP_DTYPE, enabled=USE_AMP)


# =====================================================================================
# 5. MODEL: pretrained backbone + embedding head (classification head removed)
# =====================================================================================
class EmbeddingHead(nn.Module):
    """'flatten': 1x1 conv (C->256) + BN + PReLU -> dropout -> flatten (keeps the spatial
    layout of the face: eyes/nose/mouth) -> FC -> BN  (InsightFace 'E'-style output layer).
    'gap'    : global average pooling -> dropout -> FC -> BN (classic re-ID style neck)."""

    def __init__(self, in_ch, h, w, emb_dim, kind="flatten", red_ch=256, dropout=0.2):
        super().__init__()
        self.kind = kind
        if kind == "flatten":
            self.reduce = nn.Sequential(nn.Conv2d(in_ch, red_ch, 1, bias=False),
                                        nn.BatchNorm2d(red_ch), nn.PReLU(red_ch))
            fc_in = red_ch * h * w
        else:
            self.reduce = nn.Identity()
            fc_in = in_ch
        self.drop = nn.Dropout(dropout)
        self.fc = nn.Linear(fc_in, emb_dim, bias=False)
        self.bn = nn.BatchNorm1d(emb_dim)

    def forward(self, f):
        f = self.reduce(f)
        f = torch.flatten(f, 1) if self.kind == "flatten" else f.mean(dim=(2, 3))
        return self.bn(self.fc(self.drop(f)))


class FaceEmbeddingNet(nn.Module):
    def __init__(self, backbone_name, emb_dim, img_size, head, pretrained, drop_path):
        super().__init__()
        self.backbone = timm.create_model(backbone_name, pretrained=pretrained, num_classes=0,
                                          drop_path_rate=drop_path)
        self.backbone.eval()
        with torch.no_grad():
            f = self.backbone.forward_features(torch.zeros(1, 3, img_size, img_size))
        self.feat_shape = tuple(f.shape[1:])
        c, h, w = self.feat_shape
        self.head = EmbeddingHead(c, h, w, emb_dim, head, CFG["HEAD_REDUCE_CH"], CFG["HEAD_DROPOUT"])

    def forward(self, x):
        return self.head(self.backbone.forward_features(x))


# =====================================================================================
# 6. LOSSES: ArcFace + batch-hard triplet
# =====================================================================================
class ArcFaceHead(nn.Module):
    """logit_j = s*cos(theta_j) for j != y,  logit_y = s*cos(theta_y + m)."""

    def __init__(self, emb_dim, num_classes, s=64.0, m=0.5):
        super().__init__()
        self.weight = nn.Parameter(torch.empty(num_classes, emb_dim))
        nn.init.normal_(self.weight, std=0.01)
        self.s = s
        self.set_margin(m)

    def set_margin(self, m):
        self.m = m
        self.cos_m, self.sin_m = math.cos(m), math.sin(m)
        self.th = math.cos(math.pi - m)
        self.mm = math.sin(math.pi - m) * m

    def forward(self, emb, labels):
        cos = F.linear(F.normalize(emb.float()), F.normalize(self.weight.float())).clamp(-1 + 1e-7, 1 - 1e-7)
        sin = torch.sqrt(1.0 - cos * cos)
        phi = cos * self.cos_m - sin * self.sin_m                 # cos(theta + m)
        phi = torch.where(cos > self.th, phi, cos - self.mm)      # keeps the target logit monotonic
        one_hot = F.one_hot(labels, cos.size(1)).to(cos.dtype)
        logits = self.s * (one_hot * phi + (1.0 - one_hot) * cos)
        return logits, cos


def batch_hard_triplet_loss(emb, labels, margin):
    """For every anchor: hardest positive (farthest) and hardest negative (closest)."""
    x = F.normalize(emb.float(), dim=1)
    d = (2.0 - 2.0 * x @ x.t()).clamp_min(1e-12).sqrt()
    same = labels[:, None] == labels[None, :]
    eye = torch.eye(len(labels), dtype=torch.bool, device=emb.device)
    pos_mask, neg_mask = same & ~eye, ~same
    hard_pos = (d * pos_mask).max(1).values
    hard_neg = d.masked_fill(~neg_mask, float("inf")).min(1).values
    valid = pos_mask.any(1) & neg_mask.any(1)
    viol = hard_pos - hard_neg + margin
    if valid.sum() == 0:
        return emb.sum() * 0.0, 0.0
    return F.relu(viol[valid]).mean(), float((viol[valid] > 0).float().mean())


# =====================================================================================
# 7. EMBEDDING EXTRACTION + METRICS
# =====================================================================================
@torch.no_grad()
def embed_array(model, images, bs=256):
    model.eval()
    out = []
    for i in range(0, len(images), bs):
        x = to_model_input(torch.from_numpy(images[i:i + bs]))
        with autocast():
            e = model(x)
            if CFG["FLIP_TTA"]:
                e = e + model(torch.flip(x, dims=[3]))
        out.append(F.normalize(e.float(), dim=1).cpu())
    return torch.cat(out).numpy()


def _acc_at_thresholds(scores, labels, thrs):
    pos, neg = np.sort(scores[labels == 1]), np.sort(scores[labels == 0])
    tp = len(pos) - np.searchsorted(pos, thrs, side="left")
    tn = np.searchsorted(neg, thrs, side="left")
    return (tp + tn) / len(scores)


def best_threshold(scores, labels):
    cand = np.unique(scores)
    cand = np.concatenate([cand, [cand[-1] + 1e-6]])
    acc = _acc_at_thresholds(scores, labels, cand)
    return float(cand[int(np.argmax(acc))])


def verification_metrics(scores, labels, folds):
    """LFW protocol: threshold chosen on 9 folds, accuracy measured on the held-out fold."""
    accs, thrs = [], []
    for f in np.unique(folds):
        tr, te = folds != f, folds == f
        t = best_threshold(scores[tr], labels[tr])
        thrs.append(t)
        accs.append(float(np.mean((scores[te] >= t) == (labels[te] == 1))))
    thr = float(np.mean(thrs))
    pred = scores >= thr
    P, N = labels == 1, labels == 0
    far = float(np.sum(pred & N) / max(1, N.sum()))
    frr = float(np.sum(~pred & P) / max(1, P.sum()))
    fpr, tpr, _ = roc_curve(labels, scores)
    fnr = 1 - tpr
    i = int(np.nanargmin(np.abs(fnr - fpr)))

    def tar_at(x):
        ok = fpr <= x
        return float(tpr[ok].max()) if ok.any() else 0.0

    return dict(acc=float(np.mean(accs)), acc_std=float(np.std(accs)), auc=float(sk_auc(fpr, tpr)),
                eer=float((fpr[i] + fnr[i]) / 2), tar_far_1e2=tar_at(1e-2), tar_far_1e3=tar_at(1e-3),
                thr=thr, far=far, frr=frr, tp=int(np.sum(pred & P)), fn=int(np.sum(~pred & P)),
                fp=int(np.sum(pred & N)), tn=int(np.sum(~pred & N)), fpr=fpr, tpr=tpr)


def eval_pair_bench(model, bench):
    emb = embed_array(model, bench["images"])
    scores = np.sum(emb[bench["ia"]] * emb[bench["ib"]], axis=1)
    return verification_metrics(scores, bench["labels"], bench["folds"]), scores


def identification_metrics(emb, ib, max_rank=20):
    g, p, d = ib["gallery"], ib["probes"], ib["distractors"]
    gl, pl = ib["labels"][g], ib["labels"][p]
    S = emb[p] @ emb[g].T
    order = np.argsort(-S, axis=1)
    hits = gl[order] == pl[:, None]
    first = np.where(hits.any(1), hits.argmax(1), 10 ** 9)
    cmc = np.array([np.mean(first < k) for k in range(1, max_rank + 1)])
    res = dict(n_gallery=len(g), n_probes=len(p), n_distractors=len(d), cmc=cmc,
               rank1=float(cmc[0]), rank5=float(cmc[min(4, max_rank - 1)]), rank10=float(cmc[min(9, max_rank - 1)]),
               mrr=float(np.mean(1.0 / (first + 1))))
    top1 = gl[order[:, 0]]
    res["confusions"] = Counter((int(t), int(q)) for t, q in zip(pl, top1) if t != q)
    if len(d) > 10:
        dmax = (emb[d] @ emb[g].T).max(1)
        smax = S.max(1)
        for far in (0.01, 0.1):
            thr = np.quantile(dmax, 1 - far)
            res[f"dir_far_{far}"] = float(np.mean((first == 0) & (smax >= thr)))
    return res


@torch.no_grad()
def measure_throughput(model, n=1024, bs=256):
    model.eval()
    x = torch.randn(bs, 3, CFG["IMG_SIZE"], CFG["IMG_SIZE"], device=DEVICE).contiguous(memory_format=torch.channels_last)
    with autocast():
        for _ in range(2):
            model(x)
    if DEVICE.type == "cuda":
        torch.cuda.synchronize()
    t = time.time()
    with autocast():
        for _ in range(max(1, n // bs)):
            model(x)
    if DEVICE.type == "cuda":
        torch.cuda.synchronize()
    return max(1, n // bs) * bs / (time.time() - t)


# =====================================================================================
# 8. TRAINING LOOP (AMP, AdamW, warm-up + cosine, PK sampling, resumable checkpoints)
# =====================================================================================
def param_groups(module, lr, wd):
    decay, no_decay = [], []
    for n, p in module.named_parameters():
        if p.requires_grad:
            (no_decay if p.ndim <= 1 or n.endswith(".bias") else decay).append(p)
    return [dict(params=decay, lr=lr, weight_decay=wd), dict(params=no_decay, lr=lr, weight_decay=0.0)]


def train_experiment(exp, train, monitors):
    name, loss_kind = exp["name"], exp["loss"]
    use_arc, use_tri = "arcface" in loss_kind, "triplet" in loss_kind
    ckpt_path = os.path.join(CKPT_DIR, f"{slugify(name)}.pt")
    E = CFG["EPOCHS"]
    n_cls = int(train["labels"].max()) + 1

    model = FaceEmbeddingNet(exp["backbone"], CFG["EMB_DIM"], CFG["IMG_SIZE"], CFG["HEAD"],
                             CFG["PRETRAINED"], CFG["DROP_PATH"]).to(DEVICE).to(memory_format=torch.channels_last)
    arc = ArcFaceHead(CFG["EMB_DIM"], n_cls, CFG["ARC_S"], CFG["ARC_M"]).to(DEVICE) if use_arc else None
    log(f"\n[train] {name}: backbone={exp['backbone']} feature map={model.feat_shape} "
        f"loss={loss_kind} classes={n_cls} images={len(train['paths'])}")

    ds = FaceTrainDataset(train["paths"], train["labels"], CFG["AUGMENT"])
    steps = max(1, len(ds) // (CFG["P"] * CFG["K"]))
    sampler = PKBatchSampler(train["labels"], CFG["P"], CFG["K"], steps, CFG["SEED"])
    nw = CFG["NUM_WORKERS"]
    loader = DataLoader(ds, batch_sampler=sampler, num_workers=nw, pin_memory=DEVICE.type == "cuda",
                        persistent_workers=nw > 0, prefetch_factor=4 if nw > 0 else None)

    groups = param_groups(model.backbone, CFG["LR_BACKBONE"], CFG["WEIGHT_DECAY"]) + \
        param_groups(model.head, CFG["LR_HEAD"], CFG["WEIGHT_DECAY"])
    if arc is not None:
        groups.append(dict(params=[arc.weight], lr=CFG["LR_HEAD"], weight_decay=CFG["ARC_WEIGHT_DECAY"]))
    opt = torch.optim.AdamW(groups, betas=(0.9, 0.999))
    total, warm = E * steps, max(1, int(CFG["WARMUP_EPOCHS"] * steps))

    def lr_lambda(step):
        if step < warm:
            return (step + 1) / warm
        prog = min(1.0, (step - warm) / max(1, total - warm))
        return CFG["MIN_LR_RATIO"] + (1 - CFG["MIN_LR_RATIO"]) * 0.5 * (1 + math.cos(math.pi * prog))

    sched = torch.optim.lr_scheduler.LambdaLR(opt, lr_lambda)
    scaler = torch.amp.GradScaler("cuda", enabled=USE_AMP and AMP_DTYPE == torch.float16)

    signature = dict(backbone=exp["backbone"], loss=loss_kind, n_cls=n_cls, n_imgs=len(train["paths"]),
                     head=CFG["HEAD"], emb=CFG["EMB_DIM"], img=CFG["IMG_SIZE"], red=CFG["HEAD_REDUCE_CH"])
    start, history, train_time = 0, [], 0.0
    if os.path.exists(ckpt_path):
        try:
            ck = torch.load(ckpt_path, map_location=DEVICE, weights_only=False)
            if ck.get("signature") != signature:
                raise ValueError("different configuration")
            model.load_state_dict(ck["model"])
            if arc is not None:
                arc.load_state_dict(ck["arc"])
            opt.load_state_dict(ck["opt"])
            sched.load_state_dict(ck["sched"])
            scaler.load_state_dict(ck["scaler"])
            start, history, train_time = ck["epoch"] + 1, ck["history"], ck.get("train_time", 0.0)
            log(f"[train] resumed from checkpoint ({start}/{E} epochs already done)")
        except Exception as e:
            log(f"[train] existing checkpoint not used ({e}) -> training from scratch")

    for epoch in range(start, E):
        model.train()
        sampler.set_epoch(epoch)
        if arc is not None:
            ramp = min(1.0, (epoch + 1) / max(1, CFG["ARC_M_WARMUP_EPOCHS"]))
            arc.set_margin(CFG["ARC_M"] * ramp)
        t0 = time.time()
        sums = defaultdict(float)
        n_seen = 0
        pbar = tqdm(loader, desc=f"{name} epoch {epoch + 1}/{E}", leave=False)
        for x, y in pbar:
            x = to_model_input(x)
            y = y.to(DEVICE, non_blocking=True)
            with autocast():
                emb = model(x)
            emb = emb.float()
            loss = torch.zeros((), device=DEVICE)
            if arc is not None:
                logits, cos = arc(emb, y)
                l_arc = F.cross_entropy(logits, y)
                loss = loss + l_arc
                sums["arc"] += float(l_arc) * len(y)
                sums["acc"] += float((cos.argmax(1) == y).float().sum())
            if use_tri:
                l_tri, active = batch_hard_triplet_loss(emb, y, CFG["TRIPLET_MARGIN"])
                loss = loss + CFG["TRIPLET_WEIGHT"] * l_tri
                sums["tri"] += float(l_tri) * len(y)
                sums["active"] += active * len(y)
            if not torch.isfinite(loss):
                opt.zero_grad(set_to_none=True)
                continue
            opt.zero_grad(set_to_none=True)
            scaler.scale(loss).backward()
            scaler.unscale_(opt)
            torch.nn.utils.clip_grad_norm_([p for g in groups for p in g["params"]], CFG["GRAD_CLIP"])
            scaler.step(opt)
            scaler.update()
            sched.step()
            sums["loss"] += float(loss) * len(y)
            n_seen += len(y)
            pbar.set_postfix(loss=f"{sums['loss'] / max(1, n_seen):.3f}")
        train_time += time.time() - t0
        rec = dict(epoch=epoch + 1, lr=float(opt.param_groups[0]["lr"]),
                   loss=sums["loss"] / max(1, n_seen), time_s=time.time() - t0)
        if arc is not None:
            rec.update(arc_loss=sums["arc"] / max(1, n_seen), train_acc=sums["acc"] / max(1, n_seen),
                       margin=arc.m)
        if use_tri:
            rec.update(tri_loss=sums["tri"] / max(1, n_seen), tri_active=sums["active"] / max(1, n_seen))
        if (epoch + 1) % CFG["EVAL_EVERY"] == 0 or epoch + 1 == E:
            for key, b in monitors.items():
                rec[f"val_{key}"] = eval_pair_bench(model, b)[0]["acc"]
        history.append(rec)
        log(f"[train] {name} ep {epoch + 1:3d}/{E} | " + " ".join(
            f"{k}={v:.4f}" if isinstance(v, float) else f"{k}={v}" for k, v in rec.items() if k != "epoch"))
        torch.save(dict(model=model.state_dict(), arc=arc.state_dict() if arc is not None else None,
                        opt=opt.state_dict(), sched=sched.state_dict(), scaler=scaler.state_dict(),
                        epoch=epoch, history=history, train_time=train_time, signature=signature), ckpt_path)
    del loader
    return model, history, train_time


# =====================================================================================
# 9. FULL EVALUATION OF ONE MODEL
# =====================================================================================
def evaluate_model(model, exp, benches, idents):
    res = dict(name=exp["name"], ver={}, scores={}, ident={}, ident_emb={})
    for bname, b in benches.items():
        m, s = eval_pair_bench(model, b)
        res["ver"][bname], res["scores"][bname] = m, s
        log(f"[eval] {exp['name']:28s} {bname:24s} acc={m['acc']*100:6.2f}+-{m['acc_std']*100:.2f} "
            f"AUC={m['auc']:.4f} EER={m['eer']*100:.2f}% TAR@FAR1e-3={m['tar_far_1e3']*100:.2f}% "
            f"FAR={m['far']*100:.2f}% FRR={m['frr']*100:.2f}%")
    for iname, ib in idents.items():
        emb = embed_array(model, ib["images"])
        r = identification_metrics(emb, ib)
        res["ident"][iname], res["ident_emb"][iname] = r, emb
        log(f"[eval] {exp['name']:28s} ident {iname:18s} rank1={r['rank1']*100:.2f}% rank5={r['rank5']*100:.2f}% "
            f"DIR@FAR1%={r.get('dir_far_0.01', float('nan'))*100:.2f}%")
    res["params_m"] = sum(p.numel() for n, p in model.named_parameters() if not n.startswith("backbone.head")) / 1e6
    res["throughput"] = measure_throughput(model)
    return res


# =====================================================================================
# 10. FIGURES
# =====================================================================================
COLORS = ["#2563eb", "#dc2626", "#059669", "#d97706", "#7c3aed", "#0891b2"]


def pair_image(a, b):
    gap = np.full((a.shape[0], 6, 3), 255, np.uint8)
    return np.concatenate([a, gap, b], axis=1)


def fig_preprocessing_demo(raw):
    idx = [i for i, m in enumerate(raw["metas"]) if m["ok"]]
    if not idx:
        return None
    rng = np.random.RandomState(1)
    pick = rng.choice(idx, min(6, len(idx)), replace=False)
    fig, ax = plt.subplots(2, len(pick), figsize=(2.6 * len(pick), 5.4))
    ax = np.atleast_2d(ax).reshape(2, -1)
    for j, i in enumerate(pick):
        img = np.asarray(Image.open(raw["paths"][i]).convert("RGB"))
        m = raw["metas"][i]
        ax[0, j].imshow(img)
        x0, y0, x1, y1 = m["box"]
        ax[0, j].add_patch(plt.Rectangle((x0, y0), x1 - x0, y1 - y0, fill=False, color="lime", lw=2))
        if m.get("lm") is not None:
            lm = np.asarray(m["lm"])
            ax[0, j].scatter(lm[:, 0], lm[:, 1], s=14, c="red")
        ax[0, j].set_title(raw["classes"][raw["labels"][i]][:18], fontsize=8)
        ax[1, j].imshow(raw["aligned"][i])
        ax[1, j].set_title("aligned 112x112", fontsize=8)
        for a in ax[:, j]:
            a.axis("off")
    fig.suptitle(f"Face preprocessing: {raw['method'].upper()} detection + 5-point similarity alignment", fontsize=11)
    return save_fig(fig, "01_preprocessing_demo.png")


def fig_training_curves(results):
    keys = [("loss", "total loss"), ("train_acc", "ArcFace train accuracy"),
            ("val_holdout", "CASIA-holdout verification acc"), ("val_lfw", "LFW verification acc (monitor)")]
    fig, ax = plt.subplots(1, 4, figsize=(20, 4))
    for c, (name, r) in enumerate(results.items()):
        h = r["history"]
        for a, (k, title) in zip(ax, keys):
            pts = [(e["epoch"], e[k]) for e in h if k in e]
            if pts:
                a.plot(*zip(*pts), marker="o", ms=3, color=COLORS[c % 6], label=name)
            a.set_title(title)
            a.set_xlabel("epoch")
            a.grid(alpha=0.3)
    ax[0].legend()
    fig.tight_layout()
    return save_fig(fig, "02_training_curves.png")


def fig_roc(results, bench_names):
    n = len(bench_names)
    fig, ax = plt.subplots(1, n, figsize=(4.6 * n, 4.2), squeeze=False)
    for j, b in enumerate(bench_names):
        a = ax[0, j]
        for c, (name, r) in enumerate(results.items()):
            m = r["eval"]["ver"][b]
            a.plot(np.clip(m["fpr"], 1e-4, 1), m["tpr"], color=COLORS[c % 6], label=f"{name} (AUC {m['auc']:.4f})")
        a.set_xscale("log")
        a.set_xlim(1e-4, 1)
        a.set_ylim(0.5, 1.01)
        a.set_xlabel("FAR (false accept rate)")
        a.set_ylabel("TAR = 1 - FRR")
        a.set_title(f"ROC - {b}")
        a.grid(alpha=0.3, which="both")
        a.legend(fontsize=7, loc="lower right")
    fig.tight_layout()
    return save_fig(fig, "03_roc_curves.png")


def fig_far_frr(results, bench):
    fig, ax = plt.subplots(1, len(results), figsize=(5.5 * len(results), 4), squeeze=False)
    for c, (name, r) in enumerate(results.items()):
        s, y = r["eval"]["scores"][bench], benches_global[bench]["labels"]
        t = np.linspace(-0.2, 1.0, 600)
        far = np.array([np.mean(s[y == 0] >= x) for x in t])
        frr = np.array([np.mean(s[y == 1] < x) for x in t])
        a = ax[0, c]
        a.plot(t, far, label="FAR", color="#dc2626")
        a.plot(t, frr, label="FRR", color="#2563eb")
        thr = r["eval"]["ver"][bench]["thr"]
        a.axvline(thr, color="k", ls="--", lw=1, label=f"threshold {thr:.3f}")
        k = int(np.argmin(np.abs(far - frr)))
        a.scatter([t[k]], [far[k]], color="k", zorder=5, label=f"EER {far[k]*100:.2f}%")
        a.set_title(f"{name} - {bench}")
        a.set_xlabel("cosine similarity threshold")
        a.set_ylabel("error rate")
        a.legend(fontsize=8)
        a.grid(alpha=0.3)
    fig.tight_layout()
    return save_fig(fig, "04_far_frr_vs_threshold.png")


def fig_score_hist(results, bench_names):
    fig, ax = plt.subplots(len(bench_names), len(results), figsize=(5 * len(results), 3.2 * len(bench_names)),
                           squeeze=False)
    for i, b in enumerate(bench_names):
        y = benches_global[b]["labels"]
        for j, (name, r) in enumerate(results.items()):
            s = r["eval"]["scores"][b]
            a = ax[i, j]
            bins = np.linspace(-0.4, 1.0, 70)
            a.hist(s[y == 1], bins=bins, alpha=0.6, color="#059669", label="genuine (same person)")
            a.hist(s[y == 0], bins=bins, alpha=0.6, color="#dc2626", label="impostor (different)")
            a.axvline(r["eval"]["ver"][b]["thr"], color="k", ls="--", lw=1)
            a.set_title(f"{name} - {b}", fontsize=10)
            a.set_xlabel("cosine similarity")
            if i == 0 and j == 0:
                a.legend(fontsize=8)
    fig.tight_layout()
    return save_fig(fig, "05_similarity_distributions.png")


def fig_confusion(results, bench_names):
    fig, ax = plt.subplots(len(results), len(bench_names), figsize=(3.2 * len(bench_names), 3.0 * len(results)),
                           squeeze=False)
    for i, (name, r) in enumerate(results.items()):
        for j, b in enumerate(bench_names):
            m = r["eval"]["ver"][b]
            cm = np.array([[m["tp"], m["fn"]], [m["fp"], m["tn"]]])
            a = ax[i, j]
            a.imshow(cm, cmap="Blues")
            for (u, v), val in np.ndenumerate(cm):
                a.text(v, u, str(val), ha="center", va="center",
                       color="white" if val > cm.max() / 2 else "black", fontsize=11)
            a.set_xticks([0, 1])
            a.set_xticklabels(["pred same", "pred diff"], fontsize=8)
            a.set_yticks([0, 1])
            a.set_yticklabels(["same", "diff"], fontsize=8)
            a.set_title(f"{name}\n{b}", fontsize=8)
    fig.tight_layout()
    return save_fig(fig, "06_confusion_matrices.png")


def hardest_pairs(scores, labels, thr, n=8):
    gen = np.where(labels == 1)[0]
    imp = np.where(labels == 0)[0]
    fr = gen[np.argsort(scores[gen])][:n]            # lowest-scoring genuine pairs
    fa = imp[np.argsort(-scores[imp])][:n]           # highest-scoring impostor pairs
    return fr, fa


def fig_hard_pairs(results, bench, n=8):
    b = benches_global[bench]
    paths = []
    for c, (name, r) in enumerate(results.items()):
        s, thr = r["eval"]["scores"][bench], r["eval"]["ver"][bench]["thr"]
        fr, fa = hardest_pairs(s, b["labels"], thr, n)
        fig, ax = plt.subplots(2, n, figsize=(2.6 * n, 3.4))
        for row, (idxs, kind) in enumerate([(fr, "genuine"), (fa, "impostor")]):
            for k in range(n):
                a = ax[row, k]
                a.axis("off")
                if k >= len(idxs):
                    continue
                p = idxs[k]
                a.imshow(pair_image(b["images"][b["ia"][p]], b["images"][b["ib"][p]]))
                wrong = (s[p] >= thr) != (b["labels"][p] == 1)
                a.set_title(f"{kind} s={s[p]:.3f}" + ("  ERROR" if wrong else ""), fontsize=8,
                            color="#dc2626" if wrong else "#111827")
        fig.suptitle(f"{name} - {bench}: hardest genuine pairs (top, lowest similarity) and hardest impostor "
                     f"pairs (bottom, highest similarity); threshold={thr:.3f}", fontsize=10)
        fig.tight_layout()
        paths.append(save_fig(fig, f"07_hard_pairs_{slugify(name)}_{slugify(bench)}.png"))
    return paths


def model_disagreement(results, bench):
    names = list(results)
    if len(names) < 2:
        return None, None
    a, b = names[0], names[1]
    lab = benches_global[bench]["labels"] == 1
    ca = (results[a]["eval"]["scores"][bench] >= results[a]["eval"]["ver"][bench]["thr"]) == lab
    cb = (results[b]["eval"]["scores"][bench] >= results[b]["eval"]["ver"][bench]["thr"]) == lab
    table = pd.DataFrame({"": [f"{b} correct", f"{b} wrong"],
                          f"{a} correct": [int(np.sum(ca & cb)), int(np.sum(ca & ~cb))],
                          f"{a} wrong": [int(np.sum(~ca & cb)), int(np.sum(~ca & ~cb))]})
    bb = benches_global[bench]
    fig, ax = plt.subplots(2, 6, figsize=(16, 3.6))
    for row, (mask, title) in enumerate([(ca & ~cb, f"only {a} correct"), (~ca & cb, f"only {b} correct")]):
        idx = np.where(mask)[0][:6]
        for k in range(6):
            ax[row, k].axis("off")
            if k < len(idx):
                p = idx[k]
                ax[row, k].imshow(pair_image(bb["images"][bb["ia"][p]], bb["images"][bb["ib"][p]]))
                ax[row, k].set_title(f"{title}\nGT={'same' if lab[p] else 'diff'} "
                                     f"{a[:10]}={results[a]['eval']['scores'][bench][p]:.2f} "
                                     f"{b[:10]}={results[b]['eval']['scores'][bench][p]:.2f}", fontsize=7)
    fig.tight_layout()
    return table, save_fig(fig, f"08_model_disagreements_{slugify(bench)}.png")


def fig_cmc(results, ident_names):
    fig, ax = plt.subplots(1, len(ident_names), figsize=(5.5 * len(ident_names), 4), squeeze=False)
    for j, iname in enumerate(ident_names):
        for c, (name, r) in enumerate(results.items()):
            cmc = r["eval"]["ident"][iname]["cmc"]
            ax[0, j].plot(np.arange(1, len(cmc) + 1), cmc * 100, marker="o", ms=3, color=COLORS[c % 6],
                          label=f"{name} (R1 {cmc[0]*100:.1f}%)")
        ax[0, j].set_title(f"CMC - identification on {iname}")
        ax[0, j].set_xlabel("rank")
        ax[0, j].set_ylabel("identification rate (%)")
        ax[0, j].grid(alpha=0.3)
        ax[0, j].legend(fontsize=8)
    fig.tight_layout()
    return save_fig(fig, "09_cmc_curves.png")


def fig_identity_similarity(results, ib, n_ids=20):
    counts = np.bincount(ib["labels"])
    top = np.argsort(-counts)[:n_ids]
    names = [ib["classes"][t][:16] for t in top]
    fig, ax = plt.subplots(1, len(results), figsize=(7 * len(results), 6), squeeze=False)
    rows = []
    for c, (mname, r) in enumerate(results.items()):
        emb = r["eval"]["ident_emb"][ib["name"]]
        cent = np.stack([emb[ib["labels"] == t].mean(0) for t in top])
        cent /= np.linalg.norm(cent, axis=1, keepdims=True)
        S = cent @ cent.T
        im = ax[0, c].imshow(S, vmin=-0.2, vmax=1, cmap="viridis")
        ax[0, c].set_xticks(range(len(top)))
        ax[0, c].set_xticklabels(names, rotation=90, fontsize=7)
        ax[0, c].set_yticks(range(len(top)))
        ax[0, c].set_yticklabels(names, fontsize=7)
        ax[0, c].set_title(f"{mname}: identity-centroid cosine similarity")
        fig.colorbar(im, ax=ax[0, c], fraction=0.046)
        iu, iv = np.triu_indices(len(S), 1)
        for k in np.argsort(-S[iu, iv])[:5]:
            u, v = iu[k], iv[k]
            rows.append(dict(model=mname, identity_a=ib["classes"][top[u]], identity_b=ib["classes"][top[v]],
                             centroid_cosine=round(float(S[u, v]), 4)))
    fig.tight_layout()
    return save_fig(fig, "10_identity_similarity_matrix.png"), pd.DataFrame(rows)


def fig_tsne(results, ib, n_ids=12, per_id=40):
    counts = np.bincount(ib["labels"])
    top = np.argsort(-counts)[:n_ids]
    rng = np.random.RandomState(0)
    idx = np.concatenate([rng.permutation(np.where(ib["labels"] == t)[0])[:per_id] for t in top])
    if len(idx) < 30:
        return None
    fig, ax = plt.subplots(1, len(results), figsize=(6.5 * len(results), 5.5), squeeze=False)
    cmap = plt.get_cmap("tab20")
    for c, (mname, r) in enumerate(results.items()):
        emb = r["eval"]["ident_emb"][ib["name"]][idx]
        z = TSNE(n_components=2, perplexity=min(30, len(idx) // 4), init="pca", random_state=0).fit_transform(emb)
        for k, t in enumerate(top):
            m = ib["labels"][idx] == t
            ax[0, c].scatter(z[m, 0], z[m, 1], s=14, color=cmap(k % 20), label=ib["classes"][t][:18])
        ax[0, c].set_title(f"{mname}: t-SNE of embeddings ({n_ids} LFW identities)")
        ax[0, c].set_xticks([])
        ax[0, c].set_yticks([])
    ax[0, -1].legend(fontsize=7, bbox_to_anchor=(1.01, 1), loc="upper left")
    fig.tight_layout()
    return save_fig(fig, "11_tsne_embeddings.png")


def fig_accuracy_bars(ver_df):
    piv = ver_df.pivot(index="Dataset", columns="Model", values="Accuracy (%)")
    piv = piv.loc[[d for d in ver_df["Dataset"].unique()]]
    fig, ax = plt.subplots(figsize=(1.6 * len(piv) + 3, 4))
    w = 0.8 / len(piv.columns)
    for c, m in enumerate(piv.columns):
        ax.bar(np.arange(len(piv)) + c * w, piv[m], w, label=m, color=COLORS[c % 6])
        for k, v in enumerate(piv[m]):
            ax.text(k + c * w, v + 0.2, f"{v:.1f}", ha="center", fontsize=7)
    ax.set_xticks(np.arange(len(piv)) + w * (len(piv.columns) - 1) / 2)
    ax.set_xticklabels(piv.index, fontsize=8)
    ax.set_ylim(max(0, piv.values.min() - 8), 100.5)
    ax.set_ylabel("10-fold verification accuracy (%)")
    ax.set_title("Verification accuracy across datasets (ablation: same protocol)")
    ax.legend()
    ax.grid(axis="y", alpha=0.3)
    return save_fig(fig, "12_accuracy_across_datasets.png")


# =====================================================================================
# 11. TABLES + REPORT
# =====================================================================================
def md_table(df, digits=2):
    cols = list(df.columns)
    out = ["| " + " | ".join(str(c) for c in cols) + " |", "|" + "|".join(["---"] * len(cols)) + "|"]
    for _, row in df.iterrows():
        cells = []
        for c in cols:
            v = row[c]
            cells.append(f"{v:.{digits}f}" if isinstance(v, (float, np.floating)) else str(v))
        out.append("| " + " | ".join(cells) + " |")
    return "\n".join(out)


def build_tables(results):
    ver_rows, id_rows, abl_rows = [], [], []
    for name, r in results.items():
        ev = r["eval"]
        for b, m in ev["ver"].items():
            ver_rows.append({"Dataset": b, "Model": name, "Pairs": len(benches_global[b]["labels"]),
                             "Accuracy (%)": m["acc"] * 100, "Std (%)": m["acc_std"] * 100, "AUC": m["auc"],
                             "EER (%)": m["eer"] * 100, "TAR@FAR=1% (%)": m["tar_far_1e2"] * 100,
                             "TAR@FAR=0.1% (%)": m["tar_far_1e3"] * 100, "Threshold": m["thr"],
                             "FAR (%)": m["far"] * 100, "FRR (%)": m["frr"] * 100})
        for i, m in ev["ident"].items():
            id_rows.append({"Setting": i, "Model": name, "Gallery": m["n_gallery"], "Probes": m["n_probes"],
                            "Distractors": m["n_distractors"], "Rank-1 (%)": m["rank1"] * 100,
                            "Rank-5 (%)": m["rank5"] * 100, "Rank-10 (%)": m["rank10"] * 100, "MRR": m["mrr"],
                            "DIR@FAR=1% (%)": m.get("dir_far_0.01", np.nan) * 100,
                            "DIR@FAR=10% (%)": m.get("dir_far_0.1", np.nan) * 100})
        std_benches = [b for b in ev["ver"] if b in BENCH_ORDER]
        row = {"Model": name, "Backbone": r["exp"]["backbone"], "Loss": r["exp"]["loss"],
               "Params (M)": r["eval"]["params_m"], "Feature map": "x".join(map(str, r["feat_shape"])),
               "Train time (min)": r["train_time"] / 60, "Inference (img/s)": r["eval"]["throughput"]}
        for b in ev["ver"]:
            row[f"{b} acc (%)"] = ev["ver"][b]["acc"] * 100
        if std_benches:
            row["Mean acc std. benchmarks (%)"] = np.mean([ev["ver"][b]["acc"] for b in std_benches]) * 100
        for i in ev["ident"]:
            row[f"{i} Rank-1 (%)"] = ev["ident"][i]["rank1"] * 100
        abl_rows.append(row)
    return pd.DataFrame(ver_rows), pd.DataFrame(id_rows), pd.DataFrame(abl_rows)


def write_report(ctx):
    r0 = ctx["results"]
    names = list(r0)
    first = r0[names[0]]
    ver_df, id_df, abl_df = ctx["ver_df"], ctx["id_df"], ctx["abl_df"]
    rel = lambda p: os.path.relpath(p, OUT_DIR).replace("\\", "/") if p else None
    figs = ctx["figs"]
    L = []
    L += ["# Seminar 1 - Face Recognition with ConvNeXt", "",
          f"*Auto-generated by `face_recognition_convnext.py` - preset `{CFG['PRESET']}`, "
          f"{CFG['EPOCHS']} epochs, device `{ctx['device']}`.*", ""]
    L += ["## 1. Goal", "",
          "Turn an ImageNet **classification** ConvNet (ConvNeXt-T) into a face **recognition** network that "
          "maps a face image to a discriminative, L2-normalised embedding. Two faces are compared with cosine "
          "similarity: *verification* (1:1, same person or not) thresholds the similarity, *identification* "
          "(1:N) searches a gallery of enrolled identities for the most similar one.", ""]
    L += ["## 2. Data and preprocessing", "",
          "| Role | Dataset (Kaggle) | Content |", "|---|---|---|",
          f"| Training | CASIA-WebFace 112x112 (`{CFG['KAGGLE_TRAIN']}`) | {ctx['train_stats']} |",
          f"| Validation / 2nd test set | CASIA-WebFace hold-out identities (never trained on) | {ctx['holdout_stats']} |",
          f"| Verification benchmarks | `{CFG['KAGGLE_BENCH']}` | {', '.join(ctx['bench_stats'])} |",
          f"| Raw photos for our own alignment + identification | LFW (`{CFG['KAGGLE_RAW_LFW']}`) | {ctx['raw_stats']} |",
          "",
          "**Face preprocessing (task 1).** Raw LFW photos (250x250, face roughly centred, other faces may be "
          "present) go through: (1) **MTCNN** detection (P-Net/R-Net/O-Net cascade) giving boxes + 5 landmarks; "
          "(2) the face closest to the image centre is kept; (3) a **similarity transform** (rotation + uniform "
          "scale + translation, `cv2.estimateAffinePartial2D`) maps the 5 landmarks onto the standard ArcFace "
          "112x112 template; (4) the warped 112x112 crop is the network input. If no face is found a fixed "
          f"central crop is used. Detection/alignment success on LFW: **{ctx['det_rate']}**. The CASIA-WebFace "
          "training images and the benchmark releases were aligned with the same 5-point template, so train and "
          "test faces share one geometry.", ""]
    if figs.get("prep"):
        L += [f"![preprocessing]({rel(figs['prep'])})", ""]
    L += ["Training augmentation: horizontal flip, mild random-resized-crop (scale 0.85-1), colour jitter, "
          "random grayscale. Inputs are resized 112->128 so both backbones end with a 4x4 feature map, "
          "normalised with ImageNet statistics.", ""]
    L += ["## 3. Model design", "",
          "**Backbone (task 2).** ConvNeXt-T (ImageNet-1k pretrained, timm `convnext_tiny.fb_in1k`): 4x4/4 patchify "
          "stem, 4 stages with depths (3, 3, 9, 3) and widths (96, 192, 384, 768); each block = 7x7 depthwise conv "
          "-> LayerNorm -> 1x1 conv (4x expansion) -> GELU -> 1x1 conv, with layer scale and stochastic depth "
          f"({CFG['DROP_PATH']}). The ImageNet head (global pool -> LayerNorm -> FC-1000) is **removed**; the "
          f"backbone outputs a {first['feat_shape'][0]}x{first['feat_shape'][1]}x{first['feat_shape'][2]} feature map.", "",
          f"**Embedding head (task 3).** `{CFG['HEAD']}` head: 1x1 conv {first['feat_shape'][0]}->{CFG['HEAD_REDUCE_CH']} "
          f"+ BN + PReLU -> dropout {CFG['HEAD_DROPOUT']} -> flatten (keeps where eyes/nose/mouth are, which global "
          f"average pooling would discard) -> FC -> BatchNorm1d -> **{CFG['EMB_DIM']}-D embedding**, L2-normalised "
          "at test time. The identical head is put on ResNet-50 for the ablation.", "",
          "Embedding at test time = normalise(f(x) + f(flip(x))) (flip test-time augmentation); similarity = cosine.", ""]
    L += ["## 4. Loss function (task 4)", "",
          "**ArcFace (additive angular margin).** Embedding *x* and class centres *W_j* are L2-normalised, so the "
          "logit is cos(theta_j). The margin *m* is added to the angle of the true class *y*:", "",
          "    L_arc = -log( e^{s cos(theta_y + m)} / ( e^{s cos(theta_y + m)} + sum_{j != y} e^{s cos(theta_j)} ) )", "",
          f"with s = {CFG['ARC_S']}, m = {CFG['ARC_M']} (m ramps from 0 over the first {CFG['ARC_M_WARMUP_EPOCHS']} "
          "epochs). This forces each identity into a tight angular cluster, separated by at least m from other "
          "identities, which is what a threshold on cosine similarity needs.", "",
          "**Batch-hard triplet loss (metric learning).** With PK sampling "
          f"(P={CFG['P']} identities x K={CFG['K']} images), for every anchor *a* the farthest positive and the "
          "closest negative in the batch are used:", "",
          "    L_tri = mean_a max(0, d(a, p_hardest) - d(a, n_hardest) + alpha),   d = Euclidean distance on the unit sphere", "",
          f"with alpha = {CFG['TRIPLET_MARGIN']}. **Total loss** = L_arc + {CFG['TRIPLET_WEIGHT']} x L_tri "
          "(classification + metric learning). ArcFace gives global structure over all training identities, "
          "the triplet term directly optimises the pairwise distances used at test time.", "",
          f"**Optimisation.** AdamW, lr {CFG['LR_BACKBONE']} (backbone) / {CFG['LR_HEAD']} (new head + ArcFace "
          f"centres), weight decay {CFG['WEIGHT_DECAY']}, {CFG['WARMUP_EPOCHS']} warm-up epoch then cosine decay, "
          f"{CFG['EPOCHS']} epochs, batch {CFG['P'] * CFG['K']}, mixed precision, gradient clipping {CFG['GRAD_CLIP']}. "
          "The last-epoch weights are evaluated (no model selection on test data).", ""]
    if figs.get("curves"):
        L += [f"![training]({rel(figs['curves'])})", ""]
    L += ["## 5. Evaluation protocol (task 5)", "",
          "**Verification.** Each benchmark gives labelled pairs (LFW/CALFW/CPLFW/AgeDB-30: 6000 pairs, 3000 "
          "genuine + 3000 impostor, 10 folds). Standard 10-fold protocol: for each fold the threshold that "
          "maximises accuracy on the other 9 folds is applied to the held-out fold; we report mean +- std accuracy. "
          "Also reported: ROC AUC, EER, TAR at FAR = 1% and 0.1%, and **FAR / FRR at the operating threshold** "
          "(mean of the 10 fold thresholds):", "",
          "    FAR = impostor pairs accepted / all impostor pairs      FRR = genuine pairs rejected / all genuine pairs", "",
          "Datasets: LFW (unconstrained), CALFW (cross-age), CPLFW (cross-pose), AgeDB-30 (30-year age gap), "
          "LFW re-aligned with *our* MTCNN pipeline (official LFW pairs), and CASIA hold-out (unseen identities).", "",
          "**Identification (gallery / probe).** For every identity with >= 2 images, one image is enrolled in the "
          "gallery and the rest are probes (closed set). Each probe is ranked against all gallery templates by "
          "cosine similarity -> CMC curve, Rank-1/5/10 and mean reciprocal rank. Open-set: images of identities "
          "with a single image are *distractor* probes (not enrolled); DIR@FAR = fraction of genuine probes that "
          "are correctly identified at rank 1 *and* above the threshold at which only 1% (10%) of distractors "
          "are accepted.", ""]
    L += ["## 6. Results", "", "### 6.1 Verification - accuracy, FAR/FRR across datasets", "",
          md_table(ver_df.drop(columns=["Threshold"]), 2), ""]
    for k in ("bars", "roc", "farfrr"):
        if figs.get(k):
            L += [f"![{k}]({rel(figs[k])})", ""]
    L += ["### 6.2 Identification - gallery / probe", "", md_table(id_df, 2), ""]
    if figs.get("cmc"):
        L += [f"![cmc]({rel(figs['cmc'])})", ""]
    L += ["## 7. Ablation study (task 6): ConvNeXt vs ResNet under the same protocol", "",
          "Same data, alignment, input size, embedding head, losses, optimiser, schedule, epochs and evaluation; "
          "only the backbone changes.", "", md_table(abl_df, 2), ""]
    L += ctx["conclusion_lines"] + [""]
    L += ["## 8. Similarity analysis of difficult face pairs", ""]
    if figs.get("hist"):
        L += ["Genuine vs impostor cosine-similarity distributions (dashed = operating threshold). The overlap "
              "region holds every verification error.", "", f"![hist]({rel(figs['hist'])})", ""]
    if figs.get("conf"):
        L += ["Confusion matrices at the operating threshold (rows: ground truth, columns: decision).", "",
              f"![confusion]({rel(figs['conf'])})", ""]
    for p in figs.get("hard", []):
        L += [f"![hard]({rel(p)})", ""]
    L += ["Typical causes of the hardest genuine pairs (false rejects): strong pose change, age gap, occlusion "
          "(sunglasses, hands, microphones), low resolution / blur and extreme lighting. Hardest impostor pairs "
          "(false accepts) are usually look-alikes with same gender/ethnicity/age, similar pose and hairstyle, "
          "and occasional label noise in the benchmark itself. The full lists with scores are in "
          "`tables/hard_pairs_*.csv`.", ""]
    if ctx.get("disagree_md"):
        L += ["**Where the two backbones disagree** (counts of LFW pairs):", "", ctx["disagree_md"], ""]
        if figs.get("disagree"):
            L += [f"![disagree]({rel(figs['disagree'])})", ""]
    if figs.get("idsim"):
        L += ["**Identity similarity matrix** (cosine similarity between identity centroids of the 20 LFW people "
              "with most images): the diagonal is 1 by construction, bright off-diagonal cells are the identity "
              "pairs the model finds most alike.", "", f"![idsim]({rel(figs['idsim'])})", ""]
        if ctx.get("idsim_md"):
            L += [ctx["idsim_md"], ""]
    if ctx.get("confusion_md"):
        L += ["**Most frequent identification confusions** (probe identity -> wrong Rank-1 identity):", "",
              ctx["confusion_md"], ""]
    if figs.get("tsne"):
        L += [f"![tsne]({rel(figs['tsne'])})", ""]
    L += ["## 9. Conclusion", "",
          "Replacing the ImageNet classification head with a spatial embedding head and training with an angular-"
          "margin loss (plus a metric-learning term) turns a generic ConvNeXt classifier into a face recogniser: "
          "same-person embeddings cluster tightly, different people are pushed apart, and a single cosine "
          "threshold gives the verification decision while nearest-neighbour search gives identification. "
          "Cross-pose (CPLFW) and cross-age (CALFW / AgeDB-30) pairs are the hardest cases; larger training sets "
          "(full CASIA-WebFace, MS1M), more epochs and higher input resolution help there most.", "",
          "## 10. Reproducibility", "", "```", json.dumps({k: v for k, v in CFG.items() if k != "EXPERIMENTS"},
                                                             indent=1, default=str), "```", "",
          f"Total run time: {ctx['total_time']/60:.1f} min."]
    md = "\n".join(L)
    path = os.path.join(OUT_DIR, "report.md")
    with open(path, "w", encoding="utf-8") as f:
        f.write(md)
    try:
        import markdown
        html = markdown.markdown(md, extensions=["tables", "fenced_code"])
        with open(os.path.join(OUT_DIR, "report.html"), "w", encoding="utf-8") as f:
            f.write("<html><head><meta charset='utf-8'><style>body{font-family:Arial;max-width:1100px;margin:auto}"
                    "table{border-collapse:collapse;font-size:12px}td,th{border:1px solid #ccc;padding:3px 6px}"
                    "img{max-width:100%}</style></head><body>" + html + "</body></html>")
    except Exception:
        pass
    return path


def build_conclusion(results, ver_df, id_df):
    names = list(results)
    lines = ["**Findings.**", ""]
    first_name = names[0]
    sub = ver_df[ver_df.Model == first_name].sort_values("Accuracy (%)")
    if len(sub):
        lines.append(f"- Hardest verification set for {first_name}: {sub.iloc[0]['Dataset']} "
                     f"({sub.iloc[0]['Accuracy (%)']:.2f}%); easiest: {sub.iloc[-1]['Dataset']} "
                     f"({sub.iloc[-1]['Accuracy (%)']:.2f}%).")
    if len(names) >= 2:
        a, b = names[0], names[1]
        common = [d for d in ver_df["Dataset"].unique()]
        wins = 0
        for d in common:
            va = ver_df[(ver_df.Dataset == d) & (ver_df.Model == a)]["Accuracy (%)"].values
            vb = ver_df[(ver_df.Dataset == d) & (ver_df.Model == b)]["Accuracy (%)"].values
            if len(va) and len(vb):
                wins += int(va[0] > vb[0])
                lines.append(f"- {d}: {a} {va[0]:.2f}% vs {b} {vb[0]:.2f}% "
                             f"({'+' if va[0] >= vb[0] else ''}{va[0] - vb[0]:.2f} points)")
        lines.append(f"- {a} is more accurate on {wins} of {len(common)} verification sets.")
        for s in id_df["Setting"].unique():
            ra = id_df[(id_df.Setting == s) & (id_df.Model == a)]["Rank-1 (%)"].values
            rb = id_df[(id_df.Setting == s) & (id_df.Model == b)]["Rank-1 (%)"].values
            if len(ra) and len(rb):
                lines.append(f"- Identification {s}: Rank-1 {a} {ra[0]:.2f}% vs {b} {rb[0]:.2f}%.")
        ta, tb = results[a]["train_time"], results[b]["train_time"]
        lines.append(f"- Cost: {a} {results[a]['eval']['params_m']:.1f}M params, {ta/60:.1f} min training, "
                     f"{results[a]['eval']['throughput']:.0f} img/s inference; {b} "
                     f"{results[b]['eval']['params_m']:.1f}M params, {tb/60:.1f} min, "
                     f"{results[b]['eval']['throughput']:.0f} img/s.")
        if wins * 2 > len(common):
            lines.append(f"- Interpretation: {a} wins the majority of sets. ConvNeXt's large 7x7 depthwise kernels, "
                         "LayerNorm/GELU blocks and modern pre-training give features that adapt well to faces, "
                         "while ResNet-50 stays a strong, cheaper baseline.")
        else:
            lines.append(f"- Interpretation: under this training budget {b} matches or beats {a} on most sets. "
                         "ConvNeXt usually needs longer training / more data to show its advantage (it has weaker "
                         "built-in inductive biases than the BatchNorm ResNet); try the 'full' preset or more epochs.")
        lines.append("- Differences of a few tenths of a percent on LFW are within the fold std; read them together "
                     "with the harder sets (CPLFW, CALFW, AgeDB-30) and TAR at low FAR.")
    return lines


# =====================================================================================
# 12. MAIN
# =====================================================================================
benches_global = {}


def main():
    global benches_global
    t_start = time.time()
    setup_dirs()
    seed_everything(CFG["SEED"])
    if DEVICE.type == "cuda":
        torch.backends.cudnn.benchmark = True
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
        log(f"[setup] GPU: {torch.cuda.get_device_name(0)} | AMP dtype: {AMP_DTYPE}")
    else:
        log("[setup] WARNING: no GPU found. In Colab: Runtime -> Change runtime type -> GPU. "
            "CPU training will be extremely slow.")
    log(f"[setup] preset={CFG['PRESET']} epochs={CFG['EPOCHS']} ids={CFG['NUM_TRAIN_IDS']} "
        f"imgs/id<={CFG['MAX_IMGS_PER_ID']} out={OUT_DIR}")
    with open(os.path.join(OUT_DIR, "config.json"), "w") as f:
        json.dump(CFG, f, indent=1, default=str)

    # ---------------- 1. download data ----------------
    train_dl = kaggle_download(CFG["KAGGLE_TRAIN"], CFG["TRAIN_DIR"])
    bench_dl = kaggle_download(CFG["KAGGLE_BENCH"], CFG["BENCH_DIR"])
    raw_dl = kaggle_download(CFG["KAGGLE_RAW_LFW"], CFG["RAW_LFW_DIR"])
    if train_dl is None:
        raise RuntimeError("Training data could not be downloaded from Kaggle. Check the internet connection / "
                           "kaggle.json, or set CFG['TRAIN_DIR'] to a folder of identity sub-folders.")
    train_root = find_class_root(train_dl)
    if train_root is None:
        train_root = find_class_root(maybe_extract_archives(train_dl))
    if train_root is None:
        raise RuntimeError(f"No identity folders found inside {train_dl}")
    log(f"[data] training identity folders: {train_root}")
    classes, files = index_class_folders(train_root)

    # ---------------- 2. train / hold-out split by identity ----------------
    rng = np.random.RandomState(CFG["SEED"])
    counts = np.array([len(f) for f in files])
    eligible = np.where(counts >= 10)[0]
    n_hold = int(min(CFG["HOLDOUT_IDS"], len(eligible) // 5))
    hold_ids = set(rng.choice(eligible, n_hold, replace=False).tolist()) if n_hold > 0 else set()
    cand = [c for c in np.argsort(-counts, kind="stable") if c not in hold_ids and counts[c] >= CFG["MIN_IMGS_PER_ID"]]
    if CFG["NUM_TRAIN_IDS"]:
        cand = cand[:CFG["NUM_TRAIN_IDS"]]
    tr_paths, tr_labels = [], []
    for new, c in enumerate(cand):
        fl = files[c]
        if CFG["MAX_IMGS_PER_ID"] and len(fl) > CFG["MAX_IMGS_PER_ID"]:
            fl = [fl[k] for k in sorted(rng.choice(len(fl), CFG["MAX_IMGS_PER_ID"], replace=False))]
        tr_paths += fl
        tr_labels += [new] * len(fl)
    train = dict(paths=tr_paths, labels=np.array(tr_labels))
    train_stats = (f"{len(cand)} identities / {len(tr_paths)} images used for training "
                   f"(of {len(classes)} / {int(counts.sum())} available)")
    log(f"[data] {train_stats}")

    h_paths, h_labels, h_names = [], [], []
    for new, c in enumerate(sorted(hold_ids)):
        fl = files[c][:CFG["HOLDOUT_IMGS_PER_ID"]]
        h_paths += fl
        h_labels += [new] * len(fl)
        h_names.append(classes[c])
    h_labels = np.array(h_labels)

    # ---------------- 3. benchmarks ----------------
    benches, idents = {}, {}
    if bench_dl:
        benches.update(discover_benchmarks(bench_dl))
    aligner = FaceAligner(DEVICE)
    raw = prepare_raw_lfw(raw_dl, aligner) if raw_dl else None
    if raw and raw.get("pair_bench"):
        benches[raw["pair_bench"]["name"]] = raw["pair_bench"]
    if "LFW" not in benches and raw and raw.get("pair_bench"):
        log("[data] LFW benchmark release not available -> using our own aligned LFW pairs as 'LFW'")
    holdout_stats = "-"
    if len(h_paths) > 20:
        h_imgs = load_images(h_paths, desc="loading CASIA hold-out")
        hp = make_random_pairs(h_labels, 3000, 3000, np.random.RandomState(CFG["SEED"]))
        benches["CASIA-holdout"] = dict(name="CASIA-holdout", images=h_imgs, keys=h_paths,
                                        ia=np.array([a for a, _, _ in hp]), ib=np.array([b for _, b, _ in hp]),
                                        labels=np.array([l for _, _, l in hp]),
                                        folds=make_folds(np.array([l for _, _, l in hp]), CFG["N_FOLDS"]),
                                        note="unseen CASIA identities")
        idents["CASIA-holdout"] = build_ident_bench("CASIA-holdout", h_imgs, h_labels, h_names)
        holdout_stats = f"{len(h_names)} identities / {len(h_paths)} images, {len(hp)} random pairs"
    if raw:
        idents["LFW"] = raw["ident_bench"]
    if not benches:
        raise RuntimeError("No evaluation data available.")
    benches_global = benches
    log(f"[data] verification sets: {list(benches)} | identification sets: {list(idents)}")

    monitors = {}
    if "CASIA-holdout" in benches:
        monitors["holdout"] = benches["CASIA-holdout"]
    lfw_key = "LFW" if "LFW" in benches else next((k for k in benches if k.startswith("LFW")), None)
    if lfw_key:
        monitors["lfw"] = benches[lfw_key]

    # ---------------- 4. train + evaluate every experiment ----------------
    results = {}
    for exp in CFG["EXPERIMENTS"]:
        seed_everything(CFG["SEED"])
        model, history, ttime = train_experiment(exp, train, monitors)
        ev = evaluate_model(model, exp, benches, idents)
        results[exp["name"]] = dict(exp=exp, history=history, train_time=ttime, eval=ev, feat_shape=model.feat_shape)
        torch.save(model.state_dict(), os.path.join(CKPT_DIR, f"{slugify(exp['name'])}_final_weights.pt"))
        del model
        if DEVICE.type == "cuda":
            torch.cuda.empty_cache()

    # ---------------- 5. tables ----------------
    ver_df, id_df, abl_df = build_tables(results)
    ver_df.to_csv(os.path.join(TAB_DIR, "verification_accuracy_far_frr.csv"), index=False)
    id_df.to_csv(os.path.join(TAB_DIR, "identification_gallery_probe.csv"), index=False)
    abl_df.to_csv(os.path.join(TAB_DIR, "ablation_convnext_vs_resnet.csv"), index=False)
    hist_rows = [dict(model=n, **h) for n, r in results.items() for h in r["history"]]
    pd.DataFrame(hist_rows).to_csv(os.path.join(TAB_DIR, "training_history.csv"), index=False)

    # ---------------- 6. figures + analysis ----------------
    figs = {}
    if raw:
        figs["prep"] = fig_preprocessing_demo(raw)
    figs["curves"] = fig_training_curves(results)
    bnames = list(benches)
    figs["bars"] = fig_accuracy_bars(ver_df)
    figs["roc"] = fig_roc(results, bnames)
    main_b = lfw_key or bnames[0]
    figs["farfrr"] = fig_far_frr(results, main_b)
    hard_b = [main_b] + ([b for b in ("CPLFW", "CALFW", "AgeDB-30") if b in benches][:1])
    figs["hist"] = fig_score_hist(results, hard_b)
    figs["conf"] = fig_confusion(results, bnames)
    figs["hard"] = []
    for b in hard_b:
        figs["hard"] += fig_hard_pairs(results, b)
    for name, r in results.items():
        for b in hard_b:
            s, bb = r["eval"]["scores"][b], benches[b]
            thr = r["eval"]["ver"][b]["thr"]
            fr, fa = hardest_pairs(s, bb["labels"], thr, 25)
            rows = [dict(kind=k, pair_index=int(p), image_a=bb["keys"][bb["ia"][p]], image_b=bb["keys"][bb["ib"][p]],
                         same_person=int(bb["labels"][p]), cosine=float(s[p]), threshold=thr,
                         error=bool((s[p] >= thr) != (bb["labels"][p] == 1)))
                    for k, idxs in (("hardest_genuine", fr), ("hardest_impostor", fa)) for p in idxs]
            pd.DataFrame(rows).to_csv(os.path.join(TAB_DIR, f"hard_pairs_{slugify(name)}_{slugify(b)}.csv"), index=False)
    dis_table, figs["disagree"] = model_disagreement(results, main_b)
    ctx_extra = {}
    if dis_table is not None:
        dis_table.to_csv(os.path.join(TAB_DIR, "model_disagreement.csv"), index=False)
        ctx_extra["disagree_md"] = md_table(dis_table)
    if idents:
        figs["cmc"] = fig_cmc(results, list(idents))
        ib = idents.get("LFW") or next(iter(idents.values()))
        figs["idsim"], idsim_df = fig_identity_similarity(results, ib)
        idsim_df.to_csv(os.path.join(TAB_DIR, "most_similar_identities.csv"), index=False)
        ctx_extra["idsim_md"] = md_table(idsim_df, 3) if len(idsim_df) else ""
        figs["tsne"] = fig_tsne(results, ib)
        first = results[next(iter(results))]
        conf = first["eval"]["ident"][ib["name"]]["confusions"].most_common(15)
        conf_df = pd.DataFrame([dict(probe_identity=ib["classes"][t], predicted_identity=ib["classes"][p], count=c)
                                for (t, p), c in conf])
        conf_df.to_csv(os.path.join(TAB_DIR, "identification_confusions.csv"), index=False)
        ctx_extra["confusion_md"] = md_table(conf_df) if len(conf_df) else ""

    # ---------------- 7. report ----------------
    bench_stats = [f"{b}: {len(v['labels'])} pairs" for b, v in benches.items()]
    report = write_report(dict(
        results=results, ver_df=ver_df, id_df=id_df, abl_df=abl_df, figs=figs, device=str(DEVICE),
        train_stats=train_stats, holdout_stats=holdout_stats, bench_stats=bench_stats,
        raw_stats=(f"{len(raw['paths'])} images / {len(raw['classes'])} identities" if raw else "not available"),
        det_rate=(f"{raw['det_rate']*100:.2f}% ({raw['method'].upper()})" if raw else "n/a"),
        conclusion_lines=build_conclusion(results, ver_df, id_df), total_time=time.time() - t_start, **ctx_extra))

    # ---------------- 8. summary ----------------
    pd.set_option("display.width", 250)
    pd.set_option("display.max_columns", 30)
    log("\n" + "=" * 100 + "\nVERIFICATION (10-fold accuracy, FAR/FRR at the operating threshold)\n" + "=" * 100)
    log(ver_df.round(3).to_string(index=False))
    log("\n" + "=" * 100 + "\nIDENTIFICATION (gallery / probe)\n" + "=" * 100)
    log(id_df.round(3).to_string(index=False))
    log("\n" + "=" * 100 + "\nABLATION: ConvNeXt vs ResNet (same protocol)\n" + "=" * 100)
    log(abl_df.round(3).to_string(index=False))
    zip_path = os.path.join(os.path.dirname(os.path.abspath(OUT_DIR)), "seminar1_outputs.zip")
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
        for dp, _, fns in os.walk(OUT_DIR):
            if os.path.abspath(dp).startswith(os.path.abspath(CKPT_DIR)):
                continue
            for fn in fns:
                z.write(os.path.join(dp, fn), os.path.relpath(os.path.join(dp, fn), OUT_DIR))
    log(f"\n[done] report: {report}\n[done] tables: {TAB_DIR}\n[done] figures: {FIG_DIR}\n[done] zip: {zip_path}"
        f"\n[done] total time {(time.time() - t_start)/60:.1f} min")
    if CFG["AUTO_DOWNLOAD_ZIP"] and IN_COLAB and IN_NOTEBOOK:
        from google.colab import files
        files.download(zip_path)
    return results


if __name__ == "__main__":
    main()
