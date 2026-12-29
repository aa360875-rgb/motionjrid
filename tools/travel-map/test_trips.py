import json, os, tempfile, trips
def P(d):
    f = tempfile.mktemp('.json'); json.dump(d, open(f, 'w')); r = trips.parse(f, 2026); os.remove(f); return r
assert P([]) == ([], None)
i = [dict(startTime='2026-02-01T08:00:00.000+03:00', endTime='2026-02-01T08:30:00.000+03:00', activity=dict(start='geo:33.32,44.45', end='geo:33.36,44.40', distanceMeters='7000', topCandidate=dict(type='in passenger vehicle'))),
     dict(startTime='2026-02-01T08:00:00Z', endTime='2026-02-01T10:00:00Z', timelinePath=[]),
     dict(startTime='2026-02-01T06:00:00+03:00', endTime='2026-02-01T10:00:00+03:00', timelinePath=[dict(point='geo:33.34,44.42', durationMinutesOffsetFromStartTime='135')]),
     dict(startTime='2026-02-01T09:00:00+03:00', endTime='2026-02-01T19:00:00+03:00', visit=dict(topCandidate=dict(placeLocation='geo:33.32,44.45')))]
a, h = P(i); assert len(a) == 1 and a[0]['pts'] == [(44.45, 33.32), (44.42, 33.34), (44.40, 33.36)] and a[0]['dist'] == 7000 and h == (44.45, 33.32)
n = dict(semanticSegments=[dict(startTime='2026-02-01T08:00:00.000+03:00', endTime='2026-02-01T08:30:00.000+03:00', timelinePath=[dict(point='33.34°, 44.42°', time='2026-02-01T08:10:00.000+03:00')]),
     dict(startTime='2026-02-01T08:00:00.000+03:00', endTime='2026-02-01T08:30:00.000+03:00', activity=dict(start=dict(latLng='33.32°, 44.45°'), end=dict(latLng='33.36°, 44.40°'), distanceMeters=7000.0, topCandidate=dict(type='FLYING'))),
     dict(startTime='2026-02-01T09:00:00+03:00', endTime='2026-02-01T19:00:00+03:00', visit=dict(topCandidate=dict(placeLocation=dict(latLng='33.32°, 44.45°'))))])
a, h = P(n); assert len(a[0]['pts']) == 3 and a[0]['fly'] and h == (44.45, 33.32); print('parsers ok')
