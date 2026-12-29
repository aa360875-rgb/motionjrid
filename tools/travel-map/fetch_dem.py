import math,numpy as np,cv2,urllib.request
from concurrent.futures import ThreadPoolExecutor
z=8;n=2**z
X=lambda lo:(lo+180)/360*n
Y=lambda la:(1-math.asinh(math.tan(math.radians(la)))/math.pi)/2*n
x0,x1,y0,y1=int(X(38)),int(X(50)),int(Y(38.5)),int(Y(28))
def g(a):
    x,y=a
    for _ in range(4):
        try:
            d=urllib.request.urlopen(f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",timeout=30).read()
            i=cv2.imdecode(np.frombuffer(d,'uint8'),1).astype('float32'); return x,y,i[...,2]*256+i[...,1]+i[...,0]/256-32768
        except Exception as e: err=e
    raise err
A=np.zeros(((y1-y0+1)*256,(x1-x0+1)*256),'float32')
with ThreadPoolExecutor(16) as ex:
    for x,y,i in ex.map(g,[(x,y) for x in range(x0,x1+1) for y in range(y0,y1+1)]): A[(y-y0)*256:(y-y0+1)*256,(x-x0)*256:(x-x0+1)*256]=i
M=math.pi*6378137; f=lambda t:t/n*2*M-M
np.savez('cache/dem',dem=A,ext=np.array([f(x0),-f(y1+1),f(x1+1),-f(y0)])); print(A.shape,A.min(),A.max())
