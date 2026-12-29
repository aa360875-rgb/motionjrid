import os,time,numpy as np
os.environ.update(AWS_NO_SIGN_REQUEST='YES',GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR',GDAL_HTTP_MAX_RETRY='4',GDAL_HTTP_MULTIRANGE='YES',CURL_CA_BUNDLE='/root/.ccr/ca-bundle.crt')
import rasterio,cv2,math
from rasterio.warp import reproject,Resampling
from rasterio.transform import from_bounds
from concurrent.futures import ThreadPoolExecutor
R=6378137
mx=lambda lo:math.radians(lo)*R
my=lambda la:R*math.log(math.tan(math.pi/4+math.radians(la)/2))
B='/vsicurl/https://esa-worldcover-s2.s3.eu-central-1.amazonaws.com/rgbnir/2021/'
def tile(a):
    la,lo,kw=a; n=f"N{la:02d}E{lo:03d}"
    try:
        with rasterio.Env(),rasterio.open(f"{B}N{la:02d}/ESA_WorldCover_10m_2021_v200_{n}_S2RGBNIR.tif",overview_level=kw['ov']) if kw['ov'] is not None else rasterio.open(f"{B}N{la:02d}/ESA_WorldCover_10m_2021_v200_{n}_S2RGBNIR.tif") as s:
            b=kw['b']; T=kw['t']
            c0=max(0,int((mx(lo)-T.c)/T.a)-1); c1=min(kw['w'],int((mx(lo+1)-T.c)/T.a)+2)
            r0=max(0,int((my(la+1)-T.f)/T.e)-1); r1=min(kw['h'],int((my(la)-T.f)/T.e)+2)
            out=np.zeros((4,r1-r0,c1-c0),'float32'); win=rasterio.windows.from_bounds(max(b[0],lo),max(b[1],la),min(b[2],lo+1),min(b[3],la+1),s.transform)
            d=s.read([1,2,3,4],window=win).astype('float32')
            reproject(d,out,src_transform=s.window_transform(win),src_crs=s.crs,dst_transform=T*rasterio.Affine.translation(c0,r0),dst_crs='EPSG:3857',resampling=Resampling.bilinear,src_nodata=0,dst_nodata=0)
            return r0,r1,c0,c1,out
    except Exception as e:
        print(n,str(e)[:90],flush=True)
def build(name,b,w,ov):
    t0=time.time(); x0,x1,y0,y1=mx(b[0]),mx(b[2]),my(b[1]),my(b[3]); h=round(w*(y1-y0)/(x1-x0))
    kw=dict(b=b,w=w,h=h,ov=ov,t=from_bounds(x0,y0,x1,y1,w,h)); acc=np.zeros((4,h,w),'float32')
    js=[(la,lo,kw) for la in range(math.floor(b[1]),math.ceil(b[3])) for lo in range(math.floor(b[0]),math.ceil(b[2]))]
    with ThreadPoolExecutor(8) as ex:
        for o in ex.map(tile,js):
            if o is not None: r0,r1,c0,c1,p=o; np.maximum(acc[:,r0:r1,c0:c1],p,out=acc[:,r0:r1,c0:c1])
    np.savez(name,img=acc.transpose(1,2,0).astype('uint16'),ext=np.array([x0,y0,x1,y1])); print(name,acc.shape,np.percentile(acc[acc>0],[1,50,99]),time.time()-t0,flush=True)
L={'city':((44.05,33.05,44.75,33.6),6000,None),'mid':((42.6,31.9,46.2,34.9),5000,2),'iraq':((38,28,50,38.5),4500,3)}
import sys
for k in sys.argv[1:] or L: build('cache/'+k,*L[k])
