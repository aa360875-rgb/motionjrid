import pyarrow.dataset as ds, pyarrow.fs as fs, pyarrow.compute as pc, pyarrow.parquet as pq, time, pyarrow as pa
from concurrent.futures import ThreadPoolExecutor
t=time.time()
s=fs.S3FileSystem(anonymous=True,region='us-west-2')
P='overturemaps-us-west-2/release/2026-12-16.0/theme=transportation/type=segment/'
files=[f.path for f in s.get_file_info(fs.FileSelector(P)) if f.size]
W,S,E,N=38.7,29.0,48.7,37.5
def scan(f):
    pf=pq.ParquetFile(f,filesystem=s); md=pf.metadata; out=[]
    names={md.schema.column(i).path:i for i in range(md.num_columns)}
    for g in range(md.num_row_groups):
        r=md.row_group(g); st=lambda n:r.column(names[n]).statistics
        if st('bbox.xmax').max<W or st('bbox.xmin').min>E or st('bbox.ymax').max<S or st('bbox.ymin').min>N: continue
        out.append(g)
    return f,out
with ThreadPoolExecutor(24) as ex: res=[x for x in ex.map(scan,files) if x[1]]
print(len(files),'files',sum(len(x[1]) for x in res),'groups',time.time()-t,flush=True)
major=pa.array(['motorway','trunk','primary','secondary'])
def read(a):
    f,g=a
    T=pq.ParquetFile(f,filesystem=s).read_row_group(g,columns=['geometry','class','subtype','bbox','connectors'])
    b=T['bbox'].combine_chunks(); x0,x1,y0,y1=[pc.struct_field(b,k) for k in('xmin','xmax','ymin','ymax')]
    def inb(w,s_,e,n): return pc.and_(pc.and_(pc.greater(x1,w),pc.less(x0,e)),pc.and_(pc.greater(y1,s_),pc.less(y0,n)))
    c=T['class'].combine_chunks()
    m=pc.and_(pc.equal(T['subtype'].combine_chunks(),'road'),pc.or_(pc.and_(inb(W,S,E,N),pc.is_in(c,major)),inb(44.1,33.1,44.7,33.55)))
    return T.filter(pc.fill_null(m,False)).drop(['bbox','subtype'])
with ThreadPoolExecutor(8) as ex: tabs=list(ex.map(read,[(f,g) for f,gs in res for g in gs]))
T=pa.concat_tables(tabs); pq.write_table(T,'cache/roads.parquet'); print(T.num_rows,time.time()-t)
