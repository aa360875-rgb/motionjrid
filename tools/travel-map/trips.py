"""Google Maps Timeline export -> road-matched trips.

Reads the iPhone export (a JSON list), the Android export (semanticSegments)
and the old Takeout format (timelineObjects)."""
import json, math, re, sys
from datetime import datetime, timedelta
import numpy as np, pyarrow.parquet as pq, shapely
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import dijkstra
from scipy.spatial import cKDTree

R = 6378137.0
SPEED = dict(motorway=110, trunk=95, primary=70, secondary=55, tertiary=45, residential=28,
             unclassified=30, living_street=15, service=12)

def merc(lon, lat):
    return np.radians(lon) * R, R * np.log(np.tan(np.pi / 4 + np.radians(lat) / 2))

def hav(a, b):
    la1, la2 = math.radians(a[1]), math.radians(b[1])
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin(math.radians(b[0] - a[0]) / 2) ** 2
    return 2 * 6371008.8 * math.asin(math.sqrt(h))

def length(p):
    return sum(hav(p[i], p[i + 1]) for i in range(len(p) - 1))

def ll(v):
    if isinstance(v, dict):
        if 'latitudeE7' in v: return v['longitudeE7'] / 1e7, v['latitudeE7'] / 1e7
        v = v.get('latLng') or v.get('placeLocation') or ''
        if isinstance(v, dict): return ll(v)
    n = re.findall(r'-?\d+\.?\d*', v or '')
    return (float(n[1]), float(n[0])) if len(n) >= 2 else None

def when(s):
    return datetime.fromisoformat(s.replace('Z', '+00:00'))

def parse(path, year):
    d = json.load(open(path, encoding='utf-8'))
    segs = d if isinstance(d, list) else d.get('semanticSegments')
    acts, pts, visits = [], [], []
    if segs is None:
        for o in d.get('timelineObjects', []):
            a = o.get('activitySegment')
            if not a: continue
            t = a['duration']
            acts.append(dict(t0=when(t['startTimestamp']), t1=when(t['endTimestamp']), a=ll(a['startLocation']),
                             b=ll(a['endLocation']), dist=a.get('distance'), mode=a.get('activityType', '')))
            for w in a.get('waypointPath', {}).get('waypoints', []):
                pts.append((when(t['startTimestamp']), (w['lngE7'] / 1e7, w['latE7'] / 1e7)))
    for s in segs or []:
        t0, t1 = when(s['startTime']), when(s['endTime'])
        if s.get('activity'):
            a = s['activity']
            acts.append(dict(t0=t0, t1=t1, a=ll(a.get('start')), b=ll(a.get('end')),
                             dist=float(a.get('distanceMeters') or 0), mode=(a.get('topCandidate') or {}).get('type', '')))
        if s.get('visit'):
            p = ll((s['visit'].get('topCandidate') or {}).get('placeLocation'))
            if p: visits.append((p, (t1 - t0).total_seconds()))
        for q in s.get('timelinePath') or []:
            t = when(q['time']) if 'time' in q else t0 + timedelta(minutes=float(q['durationMinutesOffsetFromStartTime']))
            p = ll(q.get('point'))
            if p: pts.append((t, p))
    pts.sort(key=lambda x: x[0]); ts = [p[0].timestamp() for p in pts]
    out = []
    for a in sorted(acts, key=lambda a: a['t0']):
        if a['t0'].year != year or not a['a'] or not a['b']: continue
        i, j = np.searchsorted(ts, [a['t0'].timestamp(), a['t1'].timestamp()])
        a['pts'] = [a['a']] + [p[1] for p in pts[i:j]] + [a['b']]
        a['fly'] = 'fly' in a['mode'].lower()
        out.append(a)
    home = None
    if visits:
        acc = {}
        for p, s in visits: k = (round(p[0], 3), round(p[1], 3)); acc[k] = acc.get(k, 0) + s
        home = max(acc, key=acc.get)
    return out, home

class Roads:
    def __init__(self, path):
        T = pq.read_table(path); cls = T['class'].to_pylist(); con = T['connectors'].to_pylist()
        geo = shapely.from_wkb(T['geometry'].to_numpy(zero_copy_only=False))
        ids, xy, I, J, W, self.geom = {}, [], [], [], [], {}
        for g, c, k in zip(geo, cls, con):
            v = SPEED.get(c)
            if not v or not k or len(k) < 2: continue
            C = shapely.get_coordinates(g); s = np.r_[0, np.cumsum(np.hypot(np.diff(C[:, 0]) * .83, np.diff(C[:, 1])))]
            if s[-1] == 0: continue
            s /= s[-1]; k = sorted(k, key=lambda q: q['at'])
            for p, q in zip(k, k[1:]):
                if q['at'] <= p['at']: continue
                f = lambda t: [np.interp(t, s, C[:, 0]), np.interp(t, s, C[:, 1])]
                P = np.vstack([f(p['at']), C[(s > p['at']) & (s < q['at'])], f(q['at'])])
                n = []
                for z, e in ((p, P[0]), (q, P[-1])):
                    if z['connector_id'] not in ids: ids[z['connector_id']] = len(xy); xy.append(e)
                    n.append(ids[z['connector_id']])
                if n[0] == n[1]: continue
                m = np.hypot(np.diff(P[:, 0]) * .83, np.diff(P[:, 1])).sum() * 111.32
                key = (min(n), max(n)); w = m / v
                if key in self.geom and self.geom[key][0] <= w: continue
                self.geom[key] = (w, P if n[0] < n[1] else P[::-1])
        self.xy = np.array(xy); K = np.array(list(self.geom)); W = np.array([v[0] for v in self.geom.values()])
        self.G = csr_matrix((np.r_[W, W], (np.r_[K[:, 0], K[:, 1]], np.r_[K[:, 1], K[:, 0]])), shape=(len(xy),) * 2)
        from scipy.sparse.csgraph import connected_components
        lab = connected_components(self.G)[1]; self.main = np.flatnonzero(lab == np.bincount(lab).argmax())
        self.tree = cKDTree(self.xy[self.main] * [.83, 1])

    def route(self, a, b):
        d, i = self.tree.query([[a[0] * .83, a[1]], [b[0] * .83, b[1]]]); s, t = self.main[i]
        if s == t or max(d) > .05: return [a, b]
        lim = hav(a, b) / 1000 / 12 + .4
        _, pre = dijkstra(self.G, indices=s, return_predecessors=True, limit=lim)
        if pre[t] < 0: return [a, b]
        out, n = [], t
        while n != s:
            p = pre[n]; P = self.geom[(min(n, p), max(n, p))][1]
            out.append(P if n > p else P[::-1]); n = p
        return [tuple(c) for P in reversed(out) for c in P]

    def match(self, pts):
        keep = [pts[0]]
        for p in pts[1:-1]:
            if hav(keep[-1], p) > 400: keep.append(p)
        keep.append(pts[-1]); out = []
        for a, b in zip(keep, keep[1:]):
            r = self.route(a, b); direct = hav(a, b)
            out += r if length(r) < 2.2 * direct + 800 else [a, b]
        return out

def trim_home(p, home, r=500):
    if not home: return p
    k = [i for i, q in enumerate(p) if hav(q, home) > r]
    return p[k[0]:k[-1] + 1] if k else []
