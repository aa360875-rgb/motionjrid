"""Original 110 BPM backing track (numpy only), or beat times of any song."""
import numpy as np, wave
SR = 44100
def beats_of(song, bpm=None):
    """Beat times on a steady grid, scored on the low end (kick); bpm overrides the tempo guess."""
    import librosa
    y, sr = librosa.load(song, sr=22050, mono=True); hop = 256
    S = librosa.feature.melspectrogram(y=y, sr=sr, hop_length=hop, n_mels=64)
    on = librosa.onset.onset_strength(S=librosa.power_to_db(S[:6]), sr=sr) + .3 * librosa.onset.onset_strength(S=librosa.power_to_db(S), sr=sr)
    on = np.maximum(on - on.mean(), 0); tt = np.arange(len(on)) * hop / sr; dur = len(y) / sr
    def score(b):
        p = 60 / b; ph = np.arange(0, p, .01); g = ph[:, None] + np.arange(int(dur / p) - 1) * p
        v = np.interp(g, tt, on).mean(1); return v.max() * np.exp(-.5 * (np.log2(b / 115) / .6) ** 2), ph[v.argmax()]
    c = [bpm] if bpm else np.arange(75, 170, .25); b = max(c, key=lambda q: score(q)[0])
    b = max(np.arange(b - .3, b + .3, .02), key=lambda q: score(q)[0]); ph = score(b)[1]
    _, k = librosa.beat.beat_track(onset_envelope=on, sr=sr, hop_length=hop, bpm=float(b), units='time', tightness=400, trim=False)
    grid = np.arange(ph, dur, 60 / b)
    near = np.array([k[np.abs(k - g).argmin()] for g in grid]) if len(k) else grid
    return np.where(np.abs(near - grid) < .05, near, grid)
def synth(path, nb, bpm=110, seed=7):
    q = 60 / bpm; n = int((nb * q + 1.5) * SR); L = np.zeros(n); Rr = np.zeros(n); side = np.ones(n); rng = np.random.default_rng(seed)
    def add(sig, t, pan=0, g=1.0):
        i = int(t * SR); k = min(len(sig), n - i)
        if k > 0: L[i:i+k] += sig[:k] * g * (1 - max(pan, 0)); Rr[i:i+k] += sig[:k] * g * (1 + min(pan, 0))
    T = lambda d: np.arange(int(d * SR)) / SR
    def lp(x, a):
        from scipy.signal import butter, sosfilt
        return sosfilt(butter(2, a, fs=SR, output='sos'), x)
    def hp(x, a):
        from scipy.signal import butter, sosfilt
        return sosfilt(butter(2, a, 'high', fs=SR, output='sos'), x)
    hz = lambda m: 440 * 2 ** ((m - 69) / 12)
    chords = [(45, [57, 60, 64, 71]), (41, [57, 60, 65, 69]), (48, [55, 60, 64, 67]), (43, [55, 59, 62, 69])]
    for b in range(0, nb, 4):
        root, ch = chords[(b // 4) % 4]; d = 4 * q; t = T(d + .3); full = 4 <= b < nb - 4
        env = np.minimum(1, t / .08) * np.clip((d + .3 - t) / .3, 0, 1)
        for v, m in enumerate(ch):
            for det, pan in ((-.08, -.5), (.08, .5)):
                s = 2 * ((hz(m + det) * t + v * .37) % 1) - 1
                add(lp(s, 1700 if full else 750) * env, b * q, pan, .05)
        if full:
            for e in range(8):
                tt = T(q / 2 * .9); s = np.tanh(2.2 * np.sin(2*np.pi*hz(root - 12) * tt)) * np.exp(-tt * 3)
                add(s, (b + e / 2) * q, 0, .22 if e % 2 else .1)
        for k in range(16):
            m = ch[[0, 2, 1, 3, 2, 1, 3, 2][k % 8]] + 12 + (12 if k % 5 == 0 else 0); tt = T(.32)
            s = (np.sin(2*np.pi*hz(m)*tt) + .4*np.sin(4*np.pi*hz(m)*tt)) * np.exp(-tt * 13)
            for r in range(3): add(s, (b + k / 4 + r * .75) * q, (-1) ** (k + r) * .45, .075 * .4 ** r)
    for b in range(nb):
        t0 = b * q; i = int(t0 * SR); m = int(q * SR)
        if 4 <= b < nb - 4:
            side[i:i+m] = np.minimum(side[i:i+m], .35 + .65 * np.minimum(1, np.arange(len(side[i:i+m])) / (m * .6)))
    L *= side; Rr *= side
    for b in range(nb):
        t0 = b * q; tt = T(.38)
        if 4 <= b < nb - 4 or b in (0, nb - 4):
            add(np.sin(2*np.pi*(48*tt + 110/28*(1-np.exp(-28*tt)))) * np.exp(-tt * 8), t0, 0, .62)
        if 4 <= b < nb - 4:
            if b % 2: c = T(.22); add(hp(rng.standard_normal(len(c)), 1300) * np.exp(-c * 22), t0, 0, .16)
            for e in (0, .25, .5, .75):
                c = T(.06); add(hp(rng.standard_normal(len(c)), 7500) * np.exp(-c * 70), t0 + e * q, .2, .1 if e == .5 else .04)
    r = T(3 * q); add(hp(rng.standard_normal(len(r)), 1500) * (r / r[-1]) ** 2.5, q, 0, .12)
    for b in (4, nb - 4): c = T(2.2); add(hp(rng.standard_normal(len(c)), 3500) * np.exp(-c * 2.2), b * q, 0, .1)
    x = np.stack([L, Rr], 1); x = np.tanh(x * 1.25 / max(1e-9, np.percentile(abs(x), 99.9))) * .86
    f = int(1.4 * SR); x[-f:] *= np.linspace(1, 0, f)[:, None] ** 1.5
    w = wave.open(path, 'wb'); w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((x * 32767).astype('<i2').tobytes()); w.close()
    return np.arange(nb + 1) * q
