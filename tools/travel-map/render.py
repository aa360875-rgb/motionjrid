"""python3 render.py Timeline.json [--song s.mp3] [--start 12.5] [--still 3,9] [--show-home]"""
import argparse, math, os, subprocess, sys
import numpy as np, cv2
from multiprocessing import get_context
from PIL import Image, ImageDraw, ImageFont
import trips as TR, beat
cv2.setNumThreads(1)
W, H, FPS, F, CY = 1080, 1920, 30, 2300., 1010
HERE = os.path.dirname(os.path.abspath(__file__))
FONT = HERE + '/../../.claude/skills/ali-reel/fonts/IBMPlexSansArabic_700Bold.ttf'
CITY, CITY_AR = (44.385, 33.325), 'بغداد'
HOODS = {'الكاظمية':(44.340,33.380),'الأعظمية':(44.366,33.372),'مدينة الصدر':(44.458,33.388),'المنصور':(44.345,33.312),'الكرادة':(44.425,33.303),
 'زيونة':(44.455,33.325),'المطار':(44.234,33.262),'الدورة':(44.397,33.255),'الجادرية':(44.383,33.277),'الغزالية':(44.28,33.34),'الشعب':(44.42,33.41),'البياع':(44.335,33.268)}
CITIES = {'بغداد':(44.39,33.32),'البصرة':(47.78,30.508),'أربيل':(44.009,36.191),'الموصل':(43.13,36.34),'السليمانية':(45.437,35.557),'كربلاء':(44.025,32.616),
 'النجف':(44.335,31.995),'كركوك':(44.392,35.468),'سامراء':(43.874,34.198),'الكوت':(45.82,32.51),'الناصرية':(46.26,31.05),'الرمادي':(43.30,33.42),
 'الحلة':(44.42,32.48),'دهوك':(42.99,36.867),'العمارة':(47.145,31.84),'الديوانية':(44.92,31.99),'بعقوبة':(44.64,33.75),'تكريت':(43.68,34.61),'السماوة':(45.28,31.31)}
MONTHS = 'يناير فبراير مارس أبريل مايو يونيو يوليو أغسطس سبتمبر أكتوبر نوفمبر ديسمبر'.split()
COL = [(255,214,64),(64,226,255),(255,84,206),(96,255,140),(158,120,255),(255,142,64)]
ss = lambda x: (lambda u: u*u*u*(u*(6*u-15)+10))(np.clip(x, 0, 1))

# ---------- ground textures ----------
def grade(name, dem):
    z = np.load(f'{HERE}/cache/{name}.npz'); im = z['img'].astype('float32'); ext = z['ext']; h, w = im.shape[:2]
    ok = im[..., 1] > 0; r, g, b, n = [im[..., i] for i in range(4)]
    lum = np.clip((.4*r + .4*g + .2*b - 500) / 3300, 0, 1) ** .85
    loc = lum - cv2.GaussianBlur(cv2.resize(lum, (w//4, h//4), interpolation=cv2.INTER_AREA), (0, 0), 12).repeat(4, 0).repeat(4, 1)[:h, :w] if h % 4 == w % 4 == 0 else lum - cv2.resize(cv2.GaussianBlur(cv2.resize(lum, (w//4, h//4), interpolation=cv2.INTER_AREA), (0, 0), 12), (w, h))
    lum = np.clip(lum + .55 * loc, 0, 1)
    k = np.linspace(0, 1, 256); lut = np.stack([np.interp(k, [0, .35, .7, 1], c) for c in ([10, 74, 158, 226], [6, 44, 101, 170], [4, 24, 56, 112])], 1)
    out = lut[(lum * 255).astype('uint8')].astype('float32')
    veg = np.clip(((n - r) / (n + r + 1) - .22) * 2.6, 0, 1)[..., None]; out = out * (1 - .5*veg) + np.array([44, 52, 24], 'float32') * (.35 + lum[..., None]) * .5 * veg
    d, de = dem; ys = np.linspace(ext[3], ext[1], h, dtype='float32'); xs = np.linspace(ext[0], ext[2], w, dtype='float32')
    mp = np.meshgrid((xs - de[0]) / (de[2] - de[0]) * d.shape[1] - .5, (de[3] - ys) / (de[3] - de[1]) * d.shape[0] - .5)
    e = cv2.remap(d, mp[0].astype('float32'), mp[1].astype('float32'), cv2.INTER_CUBIC)
    gx = cv2.Sobel(e, cv2.CV_32F, 1, 0) / 8; gy = cv2.Sobel(e, cv2.CV_32F, 0, 1) / 8; px = (ext[2] - ext[0]) / w; s = 5 / px
    sh = (1 + (gx + gy) * s * .7) / np.sqrt(1 + (gx*s)**2 + (gy*s)**2)
    out *= np.clip(.25 + .75 * sh, .18, 1.7)[..., None]
    wat = np.clip(((g - n) / (g + n + 1) - .02) * 9, 0, 1)[..., None]; wat[~ok] = 1
    out = out * (1 - wat) + np.array([5, 20, 40], 'float32') * wat
    return np.clip(out * .92, 0, 255).astype('uint8'), ext

def pyramid(im):
    p = [im]
    while min(p[-1].shape[:2]) > 300: p.append(cv2.resize(p[-1], (p[-1].shape[1]//2, p[-1].shape[0]//2), interpolation=cv2.INTER_AREA))
    return p

def streets(tex, ext):
    import pyarrow.parquet as pq, shapely
    T = pq.read_table(HERE + '/cache/roads.parquet', columns=['geometry', 'class']); h, w = tex.shape[:2]; m = np.zeros((h, w), 'uint8')
    A = dict(residential=(38, 1), tertiary=(80, 2), secondary=(115, 2), primary=(145, 3), trunk=(165, 4), motorway=(180, 4), unclassified=(38, 1))
    for g, c in zip(shapely.from_wkb(T['geometry'].to_numpy(zero_copy_only=False)), T['class'].to_pylist()):
        if c not in A: continue
        C = shapely.get_coordinates(g)
        if C[0, 0] < 44.05 or C[0, 0] > 44.75 or C[0, 1] < 33.05 or C[0, 1] > 33.6: continue
        x, y = TR.merc(C[:, 0], C[:, 1]); q = np.stack([(x - ext[0]) / (ext[2] - ext[0]) * w, (ext[3] - y) / (ext[3] - ext[1]) * h], 1)
        cv2.polylines(m, [np.round(q * 8).astype('int32')], False, A[c][0], A[c][1], cv2.LINE_AA, 3)
    a = (m.astype('float32') / 255 * .5)[..., None]
    return (tex * (1 - a) + np.array([214, 160, 92], 'float32') * a).astype('uint8')

def prepare():
    f = HERE + '/cache/look.npz'
    if not os.path.exists(f):
        z = np.load(HERE + '/cache/dem.npz'); dem = (np.maximum(z['dem'], 0), z['ext']); o = {}
        for n in ('iraq', 'mid', 'city'):
            t, e = grade(n, dem)
            if n == 'city': t = streets(t, e)
            o[n] = t; o[n + '_e'] = e
        o['dem'] = cv2.GaussianBlur(dem[0], (0, 0), 2.2); o['dem_e'] = dem[1]; np.savez(f, **o)
    z = np.load(f); return {n: (pyramid(z[n]), z[n + '_e']) for n in ('iraq', 'mid', 'city')}, (z['dem'], z['dem_e'])

# ---------- camera: x, y, ground width (m), bearing, pitch ----------
class Cam:
    def __init__(s, c):
        s.x, s.y, s.w, b, p = c; s.D = F * s.w / W; s.b, s.p = math.radians(b), math.radians(p)
        s.cb, s.sb, s.cp, s.sp = math.cos(s.b), math.sin(s.b), math.cos(s.p), math.sin(s.p); s.ex = 1 + 3.2 * float(ss((math.log(s.w) - math.log(1.2e5)) / 1.5))
        s.h0 = float(height(np.array([s.x], 'float32'), np.array([s.y], 'float32'))[0])
    def project(s, x, y, up=0):
        dx, dy = x - s.x, y - s.y; u = dx*s.cb - dy*s.sb; v = dx*s.sb + dy*s.cb; h = (height(x, y) - s.h0) * s.ex + up
        d = np.maximum(s.D + v*s.sp - h*s.cp, s.D * .08)
        return W/2 + F*u/d, CY - F*(v*s.cp + h*s.sp)/d, d
    def ground(s, sx, sy):
        a, b = (sx - W/2) / F, (CY - sy) / F; h = np.zeros_like(a)
        for i in range(7):
            den = np.maximum(s.cp - b*s.sp, .05); v = (b*(s.D - h*s.cp) - h*s.sp) / den; u = a*(s.D + v*s.sp - h*s.cp)
            x, y = s.x + u*s.cb + v*s.sb, s.y - u*s.sb + v*s.cb
            if i < 6: h += .7 * ((height(x, y) - s.h0) * s.ex - h)
        return x, y
def height(x, y):
    d, e = DEM; s = np.shape(x); m = lambda q: np.asarray(q, 'float32').reshape(-1, 1) if np.ndim(q) == 1 else np.asarray(q, 'float32')
    a = m((x - e[0]) / (e[2] - e[0]) * d.shape[1] - .5); b = m((e[3] - y) / (e[3] - e[1]) * d.shape[0] - .5)
    if len(a) > 32000: return np.concatenate([height(x[i:i+30000], y[i:i+30000]) for i in range(0, len(x), 30000)])
    return cv2.remap(d, a, b, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE).reshape(s)

def ground_image(c):
    gx, gy = np.meshgrid(np.linspace(0, W, W//4 + 1, dtype='float32'), np.linspace(0, H, H//4 + 1, dtype='float32')); x, y = c.ground(gx, gy)
    up = lambda q: cv2.resize(q.astype('float32'), (W + 4, H + 4), interpolation=cv2.INTER_LINEAR)[2:-2, 2:-2]
    out = None; lw = math.log(c.w)
    for n, hi, lo in (('iraq', 0, 0), ('mid', 5.2e5, 3.4e5), ('city', 1.5e5, 8e4)):
        a = 1. if n == 'iraq' else float(ss((math.log(hi) - lw) / (math.log(hi) - math.log(lo))))
        if a <= 0: continue
        P, e = TEX[n]; h, w = P[0].shape[:2]; u, v = up((x - e[0]) / (e[2] - e[0])), up((e[3] - y) / (e[3] - e[1]))
        L = np.clip(math.log2(max(1e-6, (c.w / W) / ((e[2] - e[0]) / w))) , 0, len(P) - 1.001); i = int(L); fr = L - i
        s = lambda q: cv2.remap(q, u * q.shape[1] - .5, v * q.shape[0] - .5, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE).astype('float32')
        im = s(P[i]); im = im * (1 - fr) + s(P[i+1]) * fr if fr > .02 else im
        if out is None: out = im * np.clip(np.minimum(np.minimum(u, 1 - u), np.minimum(v, 1 - v)) * 14 - .15, 0, 1)[..., None]
        else:
            m = np.clip(np.minimum(np.minimum(u, 1 - u), np.minimum(v, 1 - v)) * 12, 0, 1)[..., None] * a; out = out * (1 - m) + im * m
    return out

# ---------- plan ----------
def near(p, D=CITIES, r=30000):
    n = min(D, key=lambda k: TR.hav(D[k], p)); return n if TR.hav(D[n], p) < r else ''
def plan(a):
    A, home = TR.parse(a.file, a.year)
    if not A: sys.exit(f'لا توجد رحلات لسنة {a.year} في الملف: {a.file}')
    R = TR.Roads(HERE + '/cache/roads.parquet'); out = []
    for i, t in enumerate(A):
        p = t['pts'] if t['fly'] else R.match(t['pts'])
        if t['fly']: k = np.linspace(0, 1, 90); p = [(t['a'][0] + (t['b'][0]-t['a'][0])*q, t['a'][1] + (t['b'][1]-t['a'][1])*q) for q in k]
        km = (t['dist'] or TR.length(p)) / 1000
        if not a.show_home: p = TR.trim_home(p, home)
        if len(p) < 2 or km < .3: continue
        P = np.array(p); x, y = TR.merc(P[:, 0], P[:, 1]); s = np.r_[0, np.cumsum(np.hypot(np.diff(x), np.diff(y)))]
        far = max(TR.hav(CITY, q) for q in p[::max(1, len(p)//40)] + [p[-1]]) > 38000
        keep = np.r_[True, np.diff(np.floor(s / (400 if far else 25))) > 0]; keep[-1] = True
        up = np.sin(np.linspace(0, np.pi, len(x))) * s[-1] * .16 if t['fly'] else np.zeros(len(x))
        out.append(dict(x=x[keep], y=y[keep], s=s[keep], up=up[keep], km=km, m=t['t0'].month, far=far, fly=t['fly'], a=t['a'], b=t['b'], c=COL[i % 6]))
    shots, C = [], TR.merc(*CITY); allx = np.concatenate([t['x'] for t in out if t['far']] or [[C[0]]]); ally = np.concatenate([t['y'] for t in out if t['far']] or [[C[1]]])
    def fit(x, y, pad, mn):
        w = max((x.max() - x.min()) * pad, (y.max() - y.min()) * pad * .92, mn); return [(x.max() + x.min())/2, (y.max() + y.min())/2, w]
    whole = fit(np.r_[allx, C[0]], np.r_[ally, C[1]], 1.45, 3.5e5)
    shots.append(dict(n=4, c0=[*whole[:2], whole[2]*1.0, -8, 40], c1=[*whole[:2], whole[2]*.8, 0, 44], m=0, t=[], cap='', city=False))
    bestfar = {}
    for m in range(1, 13):
        g, cur = [], []
        for t in out:
            if t['m'] == m and t['far']:
                cur.append(t)
                if TR.hav(t['b'], CITY) < 38000: g.append(cur); cur = []
        if cur: g.append(cur)
        g.sort(key=lambda q: -sum(t['km'] for t in q)); bestfar[m] = g
    for m in range(1, 13):
        L = [t for t in out if t['m'] == m and not t['far']]; G = bestfar[m]; b = [-16, 14, -6, 20][m % 4]
        rest = [t for q in G[1:] for t in q]
        if L or rest: shots.append(dict(n=2, c0=[C[0], C[1], 4.3e4, b, 52], c1=[C[0], C[1], 3.6e4, b + 7, 55], m=m, t=L + rest, cap=f'حركتي داخل {CITY_AR}', city=True))
        if G:
            q = G[0]; far = max(q, key=lambda t: max(TR.hav(CITY, t['a']), TR.hav(CITY, t['b']))); e = max(far['a'], far['b'], key=lambda p: TR.hav(CITY, p))
            f = fit(np.concatenate([t['x'] for t in q]), np.concatenate([t['y'] for t in q]), 1.75, 1.1e5); km = sum(t['km'] for t in q)
            shots.append(dict(n=2 if km < 300 else 4, c0=[f[0], f[1], f[2]*1.1, b*.6, 46], c1=[f[0], f[1], f[2]*.94, b*.6 + 6, 50], m=m, t=q, cap=f'من {CITY_AR} إلى {near(e) or "خارج المدينة"}', city=False, seq=True))
    shots.append(dict(n=8, c0=[*whole[:2], whole[2]*.78, -6, 46], c1=[*whole[:2], whole[2]*.88, 3, 42], m=max(t['m'] for t in out), t=[], cap='', city=False, end=True))
    return out, shots, home

def schedule(shots, B):
    i, k = 0, 0.
    for s in shots:
        s['i0'], s['t0'], s['t1'] = i, B[i], B[min(i + s['n'], len(B) - 1)]; i += s['n']; d = s['t1'] - s['t0']; bt = d / s['n']
        if s.get('seq'):
            tot = sum(t['km'] for t in s['t']); u = s['t0'] - .1*bt; sp = d - .35*bt
            for t in s['t']: t['u0'] = u; u += sp * t['km'] / tot; t['u1'] = u
        else:
            n = len(s['t'])
            for j, t in enumerate(s['t']):
                q = j * (d - bt) * 1. / max(1, n - 1) if n > 1 else 0; q = round(q / (bt/4)) * bt/4 if n <= 8 * s['n'] else q
                t['u0'] = s['t0'] - .1*bt + q; t['u1'] = t['u0'] + .95*bt
    return i

def camera(t):
    def at(s):
        u = np.clip((t - s['t0']) / (s['t1'] - s['t0']), -.3, 1.3); a, b = np.array(s['c0'], float), np.array(s['c1'], float); return a + (b - a) * u
    i = max(j for j, s in enumerate(SH) if s['t0'] <= t + 1e-6); bt = 60 / BPM; w = np.zeros(len(SH)); w[i] = 1; c = at(SH[i]); f = 0
    for a, b in ((i, i + 1), (i - 1, i)):
        if a < 0 or b >= len(SH): continue
        T = SH[b]['t0']; d = 1.15 if abs(math.log(SH[a]['c1'][2] / SH[b]['c0'][2])) > .8 else .8
        k = float(ss((t - (T - d*.62*bt)) / (d*bt)))
        if 0 < k < 1:
            A, Q = at(SH[a]), at(SH[b]); wd = math.exp(math.log(A[2])*(1-k) + math.log(Q[2])*k); r = (wd - A[2]) / (Q[2] - A[2]) if abs(math.log(A[2] / Q[2])) > .15 else k
            c = A + (Q - A) * k; c[:2] = A[:2] + (Q[:2] - A[:2]) * r; c[2] = wd; w[:] = 0; w[a], w[b] = 1 - k, k; f = 1
    j = np.searchsorted(BT, t + 1e-6) - 1; ph = t - BT[max(0, j)]; c[2] *= 1 - .022 * math.exp(-ph * 9) * (j >= 4)
    return c, w, f, math.exp(-ph * 7)

# ---------- text ----------
_c = {}
def sprite(txt, size, col=(255, 255, 255), pill=None, sh=8):
    k = (txt, size, col, pill)
    if k in _c: return _c[k]
    f = ImageFont.truetype(FONT, size, layout_engine=ImageFont.Layout.RAQM); b = f.getbbox(txt, direction='rtl'); p = 26 if pill else 16
    w, h = b[2] - b[0] + 2*p, int(size * 1.7) + (8 if pill else 0); im = Image.new('RGBA', (w, h), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    if pill: d.rounded_rectangle((1, 1, w-2, h-2), h//2, fill=pill)
    y = (h - (f.getmetrics()[0] + f.getmetrics()[1])) / 2; d.text((p - b[0], y), txt, font=f, fill=col + (255,), direction='rtl')
    a = np.asarray(im).astype('float32'); rgb, al = a[..., :3], a[..., 3] / 255
    if not pill: s = np.clip(cv2.GaussianBlur(al, (0, 0), 5) * 1.3, 0, .75); tot = al + s*(1-al); rgb = rgb * (al / np.maximum(tot, 1e-4))[..., None]; al = tot
    if len(_c) > 900: _c.clear()
    _c[k] = (rgb, al); return _c[k]
def put(im, sp, cx, cy, a=1.):
    if a <= .01: return
    rgb, al = sp; h, w = al.shape; x, y = int(round(cx - w/2)), int(round(cy - h/2)); x0, y0, x1, y1 = max(x, 0), max(y, 0), min(x + w, W), min(y + h, H)
    if x1 <= x0 or y1 <= y0: return
    q = (al[y0-y:y1-y, x0-x:x1-x] * a)[..., None]; im[y0:y1, x0:x1] = im[y0:y1, x0:x1] * (1 - q) + rgb[y0-y:y1-y, x0-x:x1-x] * q

def choose_labels():
    for s in SH:
        c = Cam([(a + b)/2 for a, b in zip(s['c0'], s['c1'])]); D = HOODS if s['city'] else CITIES; used, s['lab'] = [], []
        ends = {near(p) for t in (s['t'] or TRIPS) if t['far'] for p in (t['a'], t['b'])}
        for n in sorted(D, key=lambda n: (n != CITY_AR, n not in ends)):
            x, y = TR.merc(*D[n]); X, Y, _ = c.project(np.array([x]), np.array([y])); X, Y = X[0], Y[0]; w = 24 * len(n) * .5 + 26
            if not (90 < X < W - 90 and 430 < Y < 1480) or any(abs(X - u) < (w + v)/1 * .95 and abs(Y - z) < 104 for u, z, v in used): continue
            used.append((X, Y, w)); s['lab'].append((n, x, y))

# ---------- frame ----------
def lines(im, c, t, pulse):
    past, new = np.zeros((H, W), 'uint8'), np.zeros((H//1, W, 3), 'uint8'); heads = []; wide = float(ss((math.log(c.w) - math.log(9e4)) / .8))
    for q in TRIPS:
        if q['u0'] >= t: continue
        k = float(np.clip((t - q['u0']) / (q['u1'] - q['u0']), 0, 1)); k = k if q.get('lin') else 1 - (1 - k) ** 1.7; age = t - q['u1']
        if wide > .9 and not q['far']: continue
        e = k * q['s'][-1]; n = max(1, int(np.searchsorted(q['s'], e))); x, y, u = q['x'][:n+1].copy(), q['y'][:n+1].copy(), q['up'][:n+1]
        if k < 1 and len(x) > n: f = (e - q['s'][n-1]) / max(1e-6, q['s'][n] - q['s'][n-1]); x[-1] = x[-2] + (x[-1] - x[-2])*f; y[-1] = y[-2] + (y[-1] - y[-2])*f
        if c.w > 9e4 and len(x) > 900: j = np.r_[np.arange(0, len(x) - 1, 3), len(x) - 1]; x, y, u = x[j], y[j], u[j]
        X, Y, d = c.project(x, y, u); g = d > c.D * .1; P = np.round(np.stack([X, Y], 1)[g].clip(-4000, 6000) * 8).astype('int32')
        if len(P) < 2: continue
        cv2.polylines(past, [P], False, 150 if not q['fly'] else 90, 3 if q['far'] else 2, cv2.LINE_AA, 3)
        fr = float(np.clip(1 - (age - .25) / 1.1, 0, 1))
        if SH[-1]['t0'] <= t + .4 and q['far']: fr = max(fr, .55 * float(ss((t - SH[-1]['t0'] + .4) / .8)))
        if not q['far']: fr *= 1 - wide
        if fr > .02: cv2.polylines(new, [P], False, tuple(int(v * fr) for v in q['c']), 7 if q['far'] else 5, cv2.LINE_AA, 3)
        if k < 1 or age < .35: heads.append((X[-1], Y[-1], q, 1 - max(0, age) / .35, math.atan2(Y[-1] - Y[max(0, len(Y)-4)], X[-1] - X[max(0, len(X)-4)])))
    small = lambda q, s: cv2.resize(cv2.GaussianBlur(cv2.resize(q, (W//4, H//4), interpolation=cv2.INTER_AREA).astype('float32'), (0, 0), s), (W, H), interpolation=cv2.INTER_LINEAR)
    p = past.astype('float32') / 255; im += (p[..., None] * .95 + small(past, 2.2)[..., None] / 255 * .9) * np.array([255, 190, 104], 'float32') * .8
    gl = .38 + .62*wide; nf = new.astype('float32'); core = cv2.erode(new, np.ones((3, 3), 'uint8')).max(2).astype('float32')[..., None]
    im += nf * .75 + core * .5 + (small(new, 2.5) * (1.5 + .5*pulse) + small(new, 9) * (1.5 + .9*pulse)) * gl
    for X, Y, q, a, an in heads:
        if not (-60 < X < W + 60 and -60 < Y < H + 60): continue
        a *= 1 if q['far'] else 1 - wide
        r = 150; x0, y0, x1, y1 = max(0, int(X) - r), max(0, int(Y) - r), min(W, int(X) + r), min(H, int(Y) + r)
        if x1 <= x0 or y1 <= y0: continue
        yy, xx = np.mgrid[y0:y1, x0:x1]; d2 = (xx - X)**2 + (yy - Y)**2; z = 1.25 if q['far'] else .55
        im[y0:y1, x0:x1] += (np.exp(-d2 / (2*(26*z*(1 + .35*pulse))**2))[..., None] * np.array(q['c'], 'float32') * .9 + np.exp(-d2 / (2*(7*z)**2))[..., None] * 300) * a * (.35 if q['fly'] else 1)
        if q['fly']:
            S = np.array([(30,0),(12,5),(-6,28),(-13,28),(-4,5),(-19,4),(-26,13),(-31,13),(-27,0),(-31,-13),(-26,-13),(-19,-4),(-4,-5),(-13,-28),(-6,-28),(12,-5)]) * 1.7
            R = np.array([[math.cos(an), math.sin(an)], [-math.sin(an), math.cos(an)]]); m = np.zeros((H, W), 'uint8'); cv2.fillPoly(m, [np.round((S @ R + [X, Y]) * 8).astype('int32')], 255, cv2.LINE_AA, 3)
            im *= 1 - (cv2.GaussianBlur(cv2.dilate(m, np.ones((9, 9), 'uint8')), (0, 0), 4).astype('float32') / 255 * .85 * a)[..., None]
            im += (255 - im) * (m.astype('float32') / 255 * a)[..., None]
    return heads

def frame(t):
    c5, w, moving, pulse = camera(t); c = Cam(c5)
    if moving:
        im = 0
        for d in (-.35, 0, .35): im = im + ground_image(Cam(camera(max(0, t + d / FPS))[0]))
        im /= 3
    else: im = ground_image(c)
    np.minimum(im, 255, out=im); heads = lines(im, c, t, pulse); im *= VIG; np.clip(im, 0, 255, out=im)
    lab = {}
    for s, a in zip(SH, w):
        if a > 0:
            for q in s['lab']: lab[q] = lab.get(q, 0) + a
    for (n, x, y), a in lab.items():
        X, Y, _ = c.project(np.array([x]), np.array([y])); X, Y = float(X[0]), float(Y[0])
        if not (0 < X < W and 380 < Y < 1560): continue
        a = max(0, a * 1.4 - .4) * float(np.clip(min(Y - 400, 1540 - Y) / 60, 0, 1)); put(im, STEM, X, Y - 21, a); put(im, sprite(n, 38 if n == CITY_AR else 31), X, Y - 66, a)
    i = int(np.argmax(w)); s = SH[i]
    if s.get('seq') and w[i] > .6:
        km = sum(q['km'] * np.clip((t - q['u0']) / (q['u1'] - q['u0']), 0, 1) for q in s['t']); h = [q for q in heads if q[2]['far']]
        if h and km > 1: X, Y = h[-1][0], h[-1][1]; put(im, sprite(f'+{km:,.0f} كم', 28, pill=(12, 12, 16, 225)), np.clip(X, 130, W - 130), np.clip(Y + 62, 480, 1500), (w[i] - .6) / .4)
    km = sum(q['km'] * float(ss((t - q['u0']) / (q['u1'] - q['u0']))) for q in TRIPS); intro = float(ss(t / .5)); put(im, sprite(f'{km:,.0f} كم', 122), W/2, 235, intro)
    m = max((q['m'] for q in SH if q['t0'] <= t + .05), default=0); put(im, sprite(f'{MONTHS[m-1]} {YEAR}' if m else f'سنة {YEAR}', 50), W/2, 332, intro); put(im, sprite(f'رحلاتي في {YEAR}', 34, (205, 205, 205)), W/2, 392, intro)
    if s.get('end'):
        a = float(ss((t - s['t0'] - .5) / .5)); put(im, sprite(STAT[0], 46), W/2, 1520, a); put(im, sprite(STAT[1], 34, (215, 215, 215)), W/2, 1586, a)
    elif s['cap']: put(im, sprite(s['cap'], 42), W/2, 1550, max(0, w[i]*2 - 1))
    if DEMO: put(im, sprite('نموذج تجريبي · رحلات غير حقيقية', 28, (20, 16, 8), (255, 206, 84, 240)), W/2, 128)
    put(im, sprite('ESA WorldCover 2021 · Copernicus Sentinel · Terrain Tiles · OpenStreetMap · Overture Maps', 17, (150, 150, 150)), W/2, 1868)
    if t > END - .5: im *= max(0, (END - t) / .5)
    return np.clip(im, 0, 255).astype('uint8')

def job(a):
    lo, hi, f = a; p = subprocess.Popen(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-', '-c:v', 'libx264', '-threads', '1', '-preset', 'veryfast', '-crf', '14', '-pix_fmt', 'yuv420p', f], stdin=subprocess.PIPE)
    for i in range(lo, hi): p.stdin.write(frame(i / FPS).tobytes())
    p.stdin.close(); assert p.wait() == 0; return f

if __name__ == '__main__':
    ap = argparse.ArgumentParser(); ap.add_argument('file'); ap.add_argument('--year', type=int, default=2026); ap.add_argument('--song'); ap.add_argument('--bpm', type=float); ap.add_argument('--start', type=float, default=0)
    ap.add_argument('--still'); ap.add_argument('--show-home', action='store_true'); ap.add_argument('--out', default=HERE + '/out/travel.mp4'); a = ap.parse_args()
    os.makedirs(HERE + '/out', exist_ok=True); DEMO = os.path.basename(a.file).startswith('demo'); YEAR = a.year
    TEX, DEM = prepare(); TRIPS, SH, home = plan(a); nb = sum(s['n'] for s in SH)
    if a.song:
        b = beat.beats_of(a.song, a.bpm); b = b[b >= a.start]; off = float(b[0]); BT = b - off; assert len(BT) > nb, 'الأغنية أقصر من الفيديو'; wav = a.song
    else: off = 0; wav = HERE + '/out/beat.wav'; BT = beat.synth(wav, nb)
    BPM = 60 / float(np.median(np.diff(BT))); schedule(SH, BT); END = float(BT[nb]); choose_labels()
    yy = np.arange(H)[:, None]; VIG = (np.clip((yy - 210) / 480, .0, 1)**1.3 * np.clip((1800 - yy) / 480, .0, 1)**.8 * (1 - .35*(np.abs(np.arange(W) - W/2)[None] / (W/2))**3))[..., None].astype('float32')
    s = np.zeros((44, 16, 4), 'float32'); s[:34, 7:9] = 255; cv2.circle(s, (8, 38), 5, (255,)*4, -1, cv2.LINE_AA); STEM = (s[..., :3]*0 + 255, s[..., 3] / 255)
    far = {near(p) for t in TRIPS if t['far'] for p in (t['a'], t['b'])} - {'', CITY_AR}; loc = sum(not t['far'] for t in TRIPS)
    STAT = (f'مشاوير {CITY_AR}: {loc} · مدن زرتها: {len(far)}', f'بالسيارة {sum(t["km"] for t in TRIPS if not t["fly"]):,.0f} كم · بالطائرة {sum(t["km"] for t in TRIPS if t["fly"]):,.0f} كم')
    print(len(TRIPS), 'trips', nb, 'beats', round(BPM, 1), 'BPM', round(END, 2), 's', STAT, [(s['m'], s['n'], round(s['t0'], 2)) for s in SH], flush=True)
    if a.still:
        import time
        for x in a.still.split(','): z = time.time(); Image.fromarray(frame(float(x))).save(f'{HERE}/out/still_{x}.png'); print(x, round(time.time() - z, 2))
        sys.exit()
    N = round(END * FPS); ch = [(i, min(i + 60, N), f'{HERE}/out/p{i:05d}.mp4') for i in range(0, N, 60)]
    with get_context('fork').Pool(os.cpu_count()) as p: fs = p.map(job, ch, chunksize=1)
    open(HERE + '/out/l.txt', 'w').write(''.join(f"file '{f}'\n" for f in fs))
    subprocess.check_call(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', HERE + '/out/l.txt', '-ss', str(off), '-i', wav, '-map', '0:v', '-map', '1:a', '-t', str(END), '-af', f'afade=t=out:st={END-1}:d=1', '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', a.out])
    for f in fs: os.remove(f)
    print('done', a.out)
