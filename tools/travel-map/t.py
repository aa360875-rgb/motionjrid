import time,trips;t=time.time()
A,h=trips.parse('demo.json',2026);print(len(A),h)
R=trips.Roads('cache/roads.parquet');print(R.xy.shape,len(R.main),time.time()-t)
for a in A[-3:]+[x for x in A if trips.hav(x['a'],x['b'])>60000][:5]:
    if a['fly']:continue
    p=R.match(a['pts']);print(a['t0'].month,len(p),round(trips.length(p)/1000,1),round(trips.hav(a['a'],a['b'])/1000,1),time.time()-t)
