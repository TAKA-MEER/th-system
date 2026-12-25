#!/usr/bin/env python3
"""残っている深度の画像（docs/plan/depth-camera/depth_upright.png）から距離を逆算し、障害物検知の見込みを測る。

生の深度は残っていないので、赤（近い）〜青（遠い）の色を 0.2〜5 m の直線として戻す（刻みは約 1 cm。5 m 以上は飽和）。
結果は docs/plan/depth-camera-usage.md §2。octomap_bench.cpp が読む点群（pts*.bin）も書く。
  python3 feasibility.py <depth_upright.png> <出力先フォルダ>
"""
import sys

import cv2
import numpy as np
im=cv2.imread(sys.argv[1])[:, :, ::-1].astype(float)
R,G,B=im[...,0],im[...,1],im[...,2]
valid=im.sum(2)>0
t=np.where(R>=B,G/255/2,1-G/255/2)   # G は 0→255→0 で刻みが細かい
sat=(B>=254)&(G<3)                    # 5m 以上は飽和
z=0.2+4.8*t; ok=valid&~sat
print('有効',valid.mean().round(3),'5m飽和',sat.mean().round(3))
H,W=z.shape; v,u=np.mgrid[0:H,0:W]; f=425.
xr=(u-W/2)/f*z; yd=(v-H/2)/f*z
def world(pitch,h,roll=0.):
    a=np.radians(pitch); fw=z*np.cos(a)+yd*np.sin(a); hg=h+z*np.sin(a)-yd*np.cos(a)
    return fw,hg
# 床を使って姿勢を推定（中央・下側）
fl=ok&(v>700)
A=np.c_[xr[fl],yd[fl],np.ones(fl.sum())]; c,*_=np.linalg.lstsq(A,z[fl],rcond=None)
# z=c0 x+c1 y+c2 → 法線
n=np.array([c[0],c[1],-1]);d=c[2]; nn=np.linalg.norm(n); n/=nn; d/=nn
if n[1]>0: n=-n; d=-d
P=np.stack([xr,yd,z],-1); hg=P@n; h0=-np.median(hg[fl]); hg=hg+h0
print('推定 高さ %.3f 上向き %.1f 傾き %.1f'%(h0,np.degrees(np.arcsin(n[2])),np.degrees(np.arcsin(n[0]))),'(記録 0.570 / 15.2 / 1.1)')
fa=np.array([0,0,1.])-n[2]*n; fa/=np.linalg.norm(fa); la=np.cross(fa,n)
fw=P@fa; lt=P@la
print('--- 床の高さのばらつき（|h|<0.12 の点）')
for a,b in [(1,1.5),(1.5,2),(2,2.5),(2.5,3),(3,4),(4,5)]:
    m=ok&(fw>=a)&(fw<b)&(abs(hg)<.12)
    if m.sum()>50: print(a,b,m.sum(),'mean %.3f std %.3f p99|h| %.3f'%(hg[m].mean(),hg[m].std(),np.percentile(abs(hg[m]),99)))
cell=.05
def cells(m): return set(map(tuple,np.floor(np.c_[fw[m],lt[m]]/cell).astype(int)))
def cnt(m,k):
    q=np.floor(np.c_[fw[m],lt[m]]/cell).astype(int); uq,c=np.unique(q,axis=0,return_counts=True); return set(map(tuple,uq[c>=k]))
rng=ok&(fw>.3)&(fw<4)
print('--- 天井', np.percentile(hg[ok&(hg>2.2)&(fw<3)],[1,5,50]).round(2))
for step,k in [(1,8),(4,2)]:
    dm=np.zeros_like(ok); dm[::step,::step]=True
    band=cnt(rng&dm&(hg>.10)&(hg<2.0),k); lid=cnt(rng&(abs(hg-.32)<.03),2)
    near=set((a+i,b+j) for a,b in lid for i in(-2,-1,0,1,2) for j in(-2,-1,0,1,2))
    print('間引き',step,'障害物セル',len(band),'うち LiDAR 高さから10cm以内に無い',len(band-near))
print('--- 方位ごとの最も近い物（10〜200cm の帯 と 32cm の面）')
az=np.degrees(np.arctan2(lt,fw)); dist=np.hypot(fw,lt)
for a in range(-26,27,4):
    s=rng&(az>=a-2)&(az<a+2)
    b=s&(hg>.10)&(hg<2.0); l=s&(abs(hg-.32)<.03)
    kb=np.partition(dist[b],50)[50] if b.sum()>60 else np.nan
    kl=np.partition(dist[l],3)[3] if l.sum()>8 else np.nan
    hh=np.median(hg[b][dist[b]<kb+.1]) if b.sum()>60 else np.nan
    print(a,'3D %.2f m (高さ %.2f) / LiDAR面 %.2f m'%(kb,hh,kl))
print('--- 姿勢の誤差で床が何 cm の偽障害物になるか')
for e in (1,1.5,2.5,4.4):
    r=[]
    for th in (.05,.10,.15): r.append('%.0fcm超え %.1fm先から'%(th*100, th/np.tan(np.radians(e))))
    print(e,'deg',r)
for step in (1,2,4):
    m=ok[::step,::step]&(hg[::step,::step]<2.3); 
    pts=np.c_[fw[::step,::step][m],lt[::step,::step][m],hg[::step,::step][m]].astype(np.float32)
    pts.tofile(sys.argv[2] + '/pts%d.bin' % step); print(step,len(pts))
