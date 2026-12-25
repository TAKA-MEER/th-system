// 3D の障害物地図（色付き OctoMap）の計算量と大きさの見積もり。feasibility.py が書いた点群を /s に置いて回す。
//   g++ -O2 -o /tmp/o octomap_bench.cpp -loctomap -loctomath && /tmp/o
#include <octomap/ColorOcTree.h>
#include <chrono>
#include <fstream>
#include <cstdio>
#include <vector>
#include <cmath>
using namespace octomap;
int main(){ for(double res:{0.05,0.10}) for(int s:{2,4}){
 std::ifstream f("/s/pts"+std::to_string(s)+".bin",std::ios::binary); std::vector<float> d; float x; while(f.read((char*)&x,4)) d.push_back(x);
 ColorOcTree t(res); Pointcloud pc; double tot=0; int N=60;
 // 1 枚を、0.1 m ずつ進み 6 度ずつ向きを変えた 60 か所から見たことにして積む（計算量と大きさの見積もり用）
 for(int k=0;k<N;k++){ double a=k*6*M_PI/180, px=k*0.1, py=0; Pointcloud q; std::vector<point3d> v;
  for(size_t i=0;i<d.size();i+=3){ point3d p(px+cos(a)*d[i]-sin(a)*d[i+1], py+sin(a)*d[i]+cos(a)*d[i+1], d[i+2]); q.push_back(p); v.push_back(p);} 
  auto t0=std::chrono::steady_clock::now(); t.insertPointCloud(q,point3d(px,py,0.57),4.0,true,true);
  for(auto&p:v) t.integrateNodeColor(p.x(),p.y(),p.z(),120,130,140);
  tot+=std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now()-t0).count(); }
 t.updateInnerOccupancy(); size_t occ=0,all=0; for(auto it=t.begin_leafs();it!=t.end_leafs();++it){all++; if(t.isNodeOccupied(*it))occ++;}
 char n[64]; sprintf(n,"/s/o_%g_%d.ot",res,s); t.write(n); std::ifstream g(n,std::ios::ate|std::ios::binary);
 printf("res %.2f step1/%d pts %zu: %.1f ms/frame(1core) leaf %zu occ %zu mem %.1fMB file %.1fMB\n",res,s,d.size()/3,tot/N,all,occ,t.memoryUsage()/1e6,g.tellg()/1e6);
}}
