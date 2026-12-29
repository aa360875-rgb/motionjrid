"""Writes a DEMO file in the iPhone Timeline format. Invented trips between public places."""
import json, random
from datetime import datetime, timedelta
P = dict(جامعة=(44.401,33.367),منصور=(44.345,33.312),كرادة=(44.425,33.303),كاظمية=(44.340,33.380),زيونة=(44.455,33.325),
 مطار=(44.234,33.262),دورة=(44.397,33.255),صدر=(44.458,33.388),جادرية=(44.383,33.277),غزالية=(44.28,33.34),شعب=(44.42,33.41),
 كربلاء=(44.0249,32.616),نجف=(44.335,31.995),سامراء=(43.874,34.198),اربيل=(44.009,36.191),سليمانية=(45.437,35.557),بصرة=(47.78,30.508),حلة=(44.42,32.48),كوت=(45.82,32.51))
M = {1:['كربلاء'],2:[],3:['اربيل'],4:['سامراء'],5:[],6:['نجف'],7:['سليمانية'],8:[],9:['كربلاء'],10:['كوت'],11:[],12:['بصرة*']}
random.seed(4); out = []; loc = list(P)[:11]; home = 'زيونة'
g = lambda p: f'geo:{p[1]:.6f},{p[0]:.6f}'
def go(t, a, b, h, mode='in passenger vehicle'):
    out.append(dict(startTime=t.isoformat()+'+03:00', endTime=(t+timedelta(hours=h)).isoformat()+'+03:00',
        activity=dict(start=g(P[a]), end=g(P[b]), distanceMeters='0', topCandidate=dict(type=mode, probability='0.9'))))
for m, far in M.items():
    for k in range(5):
        a, b = random.sample(loc, 2); t = datetime(2026, m, 3+k*4, 9)
        go(t, home, a, .7); go(t+timedelta(hours=4), a, b, .7); go(t+timedelta(hours=8), b, home, .7)
    for c in far:
        fly = c.endswith('*'); c = c.strip('*'); t = datetime(2026, m, 26, 8); md = 'flying' if fly else 'in passenger vehicle'
        go(t, 'مطار' if fly else home, c, 4, md); go(t+timedelta(days=1), c, 'مطار' if fly else home, 4, md)
json.dump(out, open('demo.json', 'w'), ensure_ascii=False)
