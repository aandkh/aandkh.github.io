"""Refresh direct comedy calendars; merge reviewed mixed-venue events separately.
Requires beautifulsoup4. Usage: python scripts/refresh-venue-events.py [--snapshot-dir DIR]
Failures keep the last known snapshot; expired shows are filtered by the client.
"""
import argparse, datetime as dt, gzip, hashlib, json, re
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.parse import urljoin
from zoneinfo import ZoneInfo
from bs4 import BeautifulSoup
ROOT=Path(__file__).resolve().parents[1]
ZONE=ZoneInfo('America/Chicago')
NOW=dt.datetime.now(dt.timezone.utc)
SOURCES={
 'helium':('https://st-louis.heliumcomedy.com/events','Helium Comedy Club',[-90.3491,38.6357],'1151 Saint Louis Galleria, Richmond Heights, MO'),
 'funny':('https://stlouisfunnybone.com/events','Westport Funny Bone',[-90.4477,38.7010],'614 West Port Plaza, St. Louis, MO'),
}
def feature(key,title,start,url):
 source,venue,coords,address=SOURCES[key]
 end=start.astimezone(ZONE).replace(hour=0,minute=0,second=0,microsecond=0)+dt.timedelta(days=1)
 return {'type':'Feature','geometry':{'type':'Point','coordinates':coords},'properties':{
 'id':f'venue-comedy:{key}:{hashlib.sha256(url.encode()).hexdigest()[:16]}:{start.isoformat()}', 'title':title.removeprefix('Special Event: ').strip(),
 'start':start.isoformat(),'expiresAt':end.isoformat(),'description':f'{venue} · Check the official listing for tickets, admission requirements and changes.',
 'address':f'{venue}, {address}','source':f'Official {venue} calendar','sourceUrl':source,'url':url,'sourceCheckedAt':NOW.isoformat(),'venueSource':key}}
def extract(key,html):
 soup=BeautifulSoup(html,'html.parser');out=[];retained_urls=set()
 if key=='helium':
  for tag in soup.select('script[type="application/ld+json"]'):
   for e in json.loads(tag.string).get('Events',[]):
    if any(word in e['name'].lower() for word in ['bingo','academy','workshop']):continue
    out.append(feature(key,e['name'],dt.datetime.fromisoformat(e['startDate'].replace('Z','+00:00')),e['url']))
 else:
  for card in soup.select('.schedule'):
   title=card.select_one('h3').get_text(' ',strip=True)
   rows=card.select('.performanceRow')
   if not rows:
    ticket=card.select_one('.btnTickets[href]')
    if ticket:retained_urls.add(urljoin(SOURCES[key][0],ticket['href']))
   for row in rows:
    raw=row.select_one('.performanceDate').get_text(' ',strip=True).split(', ',1)[-1].title()
    day=dt.datetime.strptime(raw,'%B %d').replace(year=NOW.astimezone(ZONE).year)
    if day.month<NOW.astimezone(ZONE).month:day=day.replace(year=day.year+1)
    time=re.search(r'Show:\s*(\d+:\d+\s*[AP]M)',row.select_one('.performanceTime').get_text(' ',strip=True))
    if not time:continue
    clock=dt.datetime.strptime(time[1],'%I:%M %p').time();start=dt.datetime.combine(day.date(),clock,ZONE)
    ticket=row.select_one('.performanceTicketBtn')
    if ticket and 'btnSoldOut' in ticket.get('class',[]):
     info=card.select_one('.btnMoreInfo[href]')
     show=feature(key,title,start,urljoin(SOURCES[key][0],info['href']) if info else SOURCES[key][0])
     show['properties']['soldOut']=True
     show['properties']['description']+=' This performance is listed as sold out.'
    else:
     show=feature(key,title,start,ticket['href'])
    out.append(show)
 if not out:raise ValueError(f'{key}: no shows parsed; keep previous records')
 return out,retained_urls

def merge_source(key,previous,shows,retained_urls):
 prior=[f for f in previous if f['properties'].get('venueSource')==key]
 if key=='funny':
  by_performance={(p['title'],p['start']):p for f in prior if (p:=f['properties'])}
  for f in shows:
   p=f['properties'];old=by_performance.get((p['title'],p['start']))
   if old and (old.get('soldOut') or p.get('soldOut')):p['id']=old['id']
 parsed_urls={f['properties']['url'] for f in shows}
 parsed_ids={f['properties']['id'] for f in shows}
 retained=[f for f in prior if f['properties']['url'] in retained_urls and f['properties']['url'] not in parsed_urls and f['properties']['id'] not in parsed_ids and dt.datetime.fromisoformat(f['properties']['expiresAt'].replace('Z','+00:00'))>NOW]
 if retained:print(f'WARNING: {key}: retained {len(retained)} still-linked future show(s) whose current card omitted parseable time')
 return [f for f in previous if f['properties'].get('venueSource')!=key]+shows+retained

if __name__=='__main__':
 parser=argparse.ArgumentParser();parser.add_argument('--snapshot-dir');args=parser.parse_args()
 path=ROOT/'comedy-calendar.json';data=json.loads(path.read_text()) if path.exists() else {'features':[]}
 for key,(url,*_) in SOURCES.items():
  try:
   raw=Path(args.snapshot_dir,f'{key}.html').read_bytes() if args.snapshot_dir else urlopen(Request(url,headers={'User-Agent':'Andymap calendar refresh'}),timeout=30).read()
   if raw[:2]==b'\x1f\x8b':raw=gzip.decompress(raw)
   shows,retained_urls=extract(key,raw)
   data['features']=merge_source(key,data['features'],shows,retained_urls)
   print(key,len(shows))
  except Exception as error:print(f'WARNING: {key}: {error}')
 data['features']=[f for f in data['features'] if dt.datetime.fromisoformat(f['properties']['expiresAt'].replace('Z','+00:00'))>NOW]
 data['note']='Official venue calendar snapshots. Partial regional coverage; verify changes with the venue. Separate performances are retained.'
 path.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n')
