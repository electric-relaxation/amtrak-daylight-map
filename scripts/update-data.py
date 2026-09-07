"""Compile official Amtrak GTFS into a compact, browser-ready snapshot (Python stdlib)."""
import csv, io, json, math, zipfile, urllib.request, argparse, datetime, pathlib, hashlib
from collections import defaultdict
ROOT=pathlib.Path(__file__).resolve().parents[1]
URL='https://content.amtrak.com/content/gtfs/GTFS.zip'
def distance(a,b):
 return math.hypot((a[0]-b[0])*math.cos(math.radians((a[1]+b[1])/2)),a[1]-b[1])*111.195

def simplify(p,eps=.0007):
 if len(p)<3:return p
 a,b=p[0],p[-1];dx=b[0]-a[0];dy=b[1]-a[1];den=dx*dx+dy*dy
 best,idx=0,0
 for i,c in enumerate(p[1:-1],1):
  t=max(0,min(1,((c[0]-a[0])*dx+(c[1]-a[1])*dy)/den)) if den else 0
  d=(c[0]-a[0]-t*dx)**2+(c[1]-a[1]-t*dy)**2
  if d>best:best,idx=d,i
 if best>eps*eps:return simplify(p[:idx+1],eps)[:-1]+simplify(p[idx:],eps)
 return [a,b]

def main():
 parser=argparse.ArgumentParser();parser.add_argument('--zip');args=parser.parse_args()
 raw=pathlib.Path(args.zip).read_bytes() if args.zip else urllib.request.urlopen(URL,timeout=90).read()
 z=zipfile.ZipFile(io.BytesIO(raw))
 def read(n):return list(csv.DictReader(io.TextIOWrapper(z.open(n),encoding='utf-8-sig'))) if n in z.namelist() else []
 routes={r['route_id']:r for r in read('routes.txt') if r['agency_id']=='51' and r['route_type']=='2'}
 agencies={a['agency_id']:a for a in read('agency.txt')}
 trips=[t for t in read('trips.txt') if t['route_id'] in routes]
 stops={s['stop_id']:{'id':s['stop_id'],'name':s['stop_name'],'lon':float(s['stop_lon']),'lat':float(s['stop_lat']),'tz':s['stop_timezone'] or 'America/New_York'} for s in read('stops.txt')}
 shapeids={t['shape_id'] for t in trips};rawshapes=defaultdict(list)
 for s in read('shapes.txt'):
  if s['shape_id'] in shapeids:rawshapes[s['shape_id']].append((int(s['shape_pt_sequence']),float(s['shape_pt_lon']),float(s['shape_pt_lat'])))
 shapes={}
 for k,v in rawshapes.items():
  p=simplify([[x,y] for _,x,y in sorted(v)])
  d=0;out=[]
  for i,c in enumerate(p):
   if i:d+=distance(p[i-1],c)
   out.append([round(c[0],5),round(c[1],5),round(d,3)])
  shapes[k]=out
 times=defaultdict(list);tids={t['trip_id'] for t in trips}
 def seconds(t):
  h,m,s=map(int,t.split(':'));return h*3600+m*60+s
 for t in read('stop_times.txt'):
  if t['trip_id'] in tids:times[t['trip_id']].append(t)
 result=[];snapcache={};maxsnap=0;omitted=[]
 patterns={}
 for t in trips:
  signature=(t['route_id'],tuple(x['stop_id'] for x in sorted(times[t['trip_id']],key=lambda x:int(x['stop_sequence']))))
  if t['shape_id'] in shapes:patterns[signature]=t['shape_id']
 for t in trips:
  p=shapes.get(t['shape_id']);ts=sorted(times[t['trip_id']],key=lambda x:int(x['stop_sequence']))
  if not p:
   signature=(t['route_id'],tuple(x['stop_id'] for x in ts))
   t['shape_id']=patterns.get(signature,'');p=shapes.get(t['shape_id'])
  if not p or len(ts)<2:
   omitted.append({'trip':t['trip_id'],'route':t['route_id'],'number':t['trip_short_name'],'reason':'No matching official geometry'});continue
  key=(t['shape_id'],tuple(x['stop_id'] for x in ts))
  if key not in snapcache:
   ds=[];lo=0;invalid=False
   for x in ts:
    s=stops[x['stop_id']];point=[s['lon'],s['lat']]
    # Snap onto segments, in travel order, preserving loops and direction.
    best=(float('inf'),lo,0)
    for i in range(lo,len(p)-1):
     a,b=p[i],p[i+1];dx=b[0]-a[0];dy=b[1]-a[1];den=dx*dx+dy*dy
     f=max(0,min(1,((point[0]-a[0])*dx+(point[1]-a[1])*dy)/den)) if den else 0
     err=distance(point,[a[0]+f*dx,a[1]+f*dy])
     if err<best[0]:best=(err,i,f)
    err,lo,f=best
    if err<=5:maxsnap=max(maxsnap,err)
    if err>5:invalid=True;break
    ds.append(round(p[lo][2]+f*(p[lo+1][2]-p[lo][2]),3))
   snapcache[key]=None if invalid else ds
  if snapcache[key] is None:
   omitted.append({'trip':t['trip_id'],'route':t['route_id'],'number':t['trip_short_name'],'reason':'Official shape does not cover scheduled stations'});continue
  st=[[x['stop_id'],seconds(x['arrival_time']),seconds(x['departure_time']),d] for x,d in zip(ts,snapcache[key])]
  if any(b[1]<a[2] or b[3]<a[3] for a,b in zip(st,st[1:])):raise ValueError('Nonmonotonic trip '+t['trip_id'])
  first,last=stops[st[0][0]],stops[st[-1][0]]
  dx=(last['lon']-first['lon'])*math.cos(math.radians(first['lat']));dy=last['lat']-first['lat']
  direction=('east' if dx>0 else 'west') if abs(dx)>abs(dy) else ('north' if dy>0 else 'south')
  result.append({'id':t['trip_id'],'route':t['route_id'],'service':t['service_id'],'number':t['trip_short_name'],'headsign':t['trip_headsign'],'shape':t['shape_id'],'direction':direction,'stops':st})
 # Recover missing/partial shapes by joining documented station-to-station paths.
 # Every reused segment comes from another validated Amtrak trip; no straight-line fallback.
 pairpaths={}
 for t in result:
  for i,a in enumerate(t['stops']):
   for b in t['stops'][i+1:]:
    key=(a[0],b[0]);length=b[3]-a[3]
    if length>0 and (key not in pairpaths or length<pairpaths[key][3]):pairpaths[key]=(t['shape'],a[3],b[3],length)
 def clip(shape,start,end):
  def point(d):
   for a,b in zip(shape,shape[1:]):
    if a[2]<=d<=b[2]:
     f=(d-a[2])/(b[2]-a[2] or 1);return [a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f,d]
   return shape[-1][:]
  return [point(start)]+[p for p in shape if start<p[2]<end]+[point(end)]
 recovered=0;remaining=[];original={t['trip_id']:t for t in trips}
 for missing in omitted:
  t=original[missing['trip']];ts=sorted(times[t['trip_id']],key=lambda x:int(x['stop_sequence']))
  segments=[pairpaths.get((a['stop_id'],b['stop_id'])) for a,b in zip(ts,ts[1:])]
  if len(ts)<2 or not all(segments):remaining.append(missing);continue
  joined=[];ds=[0.0];total=0
  for sh,start,end,length in segments:
   points=clip(shapes[sh],start,end)
   joined.extend([[round(p[0],5),round(p[1],5),round(total+p[2]-start,3)] for p in (points if not joined else points[1:])]);total+=length;ds.append(round(total,3))
  shapeid='recovered-'+hashlib.sha256(json.dumps(joined).encode()).hexdigest()[:16];shapes[shapeid]=joined
  st=[[x['stop_id'],seconds(x['arrival_time']),seconds(x['departure_time']),d] for x,d in zip(ts,ds)]
  first,last=stops[st[0][0]],stops[st[-1][0]];dx=(last['lon']-first['lon'])*math.cos(math.radians(first['lat']));dy=last['lat']-first['lat']
  direction=('east' if dx>0 else 'west') if abs(dx)>abs(dy) else ('north' if dy>0 else 'south')
  result.append({'id':t['trip_id'],'route':t['route_id'],'service':t['service_id'],'number':t['trip_short_name'],'headsign':t['trip_headsign'],'shape':shapeid,'direction':direction,'stops':st,'geometryReused':True});recovered+=1
 omitted=remaining
 calendars={r['service_id']:{'start':r['start_date'],'end':r['end_date'],'days':[int(r[d]) for d in ['sunday','monday','tuesday','wednesday','thursday','friday','saturday']]} for r in read('calendar.txt')}
 exceptions=defaultdict(dict)
 for r in read('calendar_dates.txt'):exceptions[r['service_id']][r['date']]=int(r['exception_type'])
 used={s[0] for t in result for s in t['stops']};feed=read('feed_info.txt')[0]
 data={'meta':{'source':URL,'version':feed['feed_version'],'validFrom':feed['feed_start_date'],'validTo':feed['feed_end_date'],'generated':datetime.datetime.now(datetime.timezone.utc).isoformat(),'sha256':hashlib.sha256(raw).hexdigest(),'timezone':agencies['51']['agency_timezone'],'maxStationSnapKm':round(maxsnap,3),'omittedTrips':omitted,'recoveredTrips':recovered},'routes':[{'id':k,'name':v['route_long_name'],'url':v['route_url']} for k,v in sorted(routes.items(),key=lambda kv:kv[1]['route_long_name'])],'stops':{k:stops[k] for k in sorted(used)},'trips':result,'shapes':shapes,'calendars':calendars,'exceptions':exceptions}
 if len(result)<1000 or len(used)<400:raise ValueError('Feed coverage unexpectedly small; previous snapshot retained')
 if any(not any(t['route']==r for t in result) for r in routes):raise ValueError('A route has no validated geometry; previous snapshot retained')
 out=ROOT/'public/data/amtrak.json';out.parent.mkdir(parents=True,exist_ok=True)
 temp=out.with_suffix('.tmp');temp.write_text(json.dumps(data,separators=(',',':')));temp.replace(out)
 print(f'{len(routes)} routes, {len(result)} trips, {len(used)} stations, {len(shapes)} shapes; {out.stat().st_size/1e6:.2f} MB; maximum station snap {maxsnap:.2f} km')
if __name__=='__main__':main()
