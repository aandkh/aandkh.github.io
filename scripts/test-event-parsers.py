import contextlib,importlib.util,io,json,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
ROOT=Path(__file__).resolve().parent

def module(name):
 spec=importlib.util.spec_from_file_location(name,ROOT/('refresh-'+name+'.py'));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
movies=module('movies');sports=module('sports');venues=module('venue-events')
class EventParsers(unittest.TestCase):
 def test_retired_theater_is_not_a_source_or_fallback(self):
  self.assertNotIn('galleria-6-cinemas',movies.THEATERS)
  self.assertTrue(movies.excluded_venue({'venue':'Galleria 6 Cinemas'}))
  self.assertTrue(movies.excluded_venue({'sourceUrl':'https://feverup.com/movies/en/united-states/movie-theaters/galleria-6-cinemas?date=2026-11-16'}))
  self.assertFalse(movies.excluded_venue({'venue':'Chase Park Plaza Cinemas'}))
 def test_movie_date_only_remains_until_local_midnight(self):
  prior=movies.NOW
  try:
   movies.NOW=movies.dt.datetime.fromisoformat('2026-03-09T04:59:59+00:00')
   self.assertTrue(movies.future({'properties':{'start':'2026-03-08'}}))
   movies.NOW=movies.dt.datetime.fromisoformat('2026-03-09T05:00:00+00:00')
   self.assertFalse(movies.future({'properties':{'start':'2026-03-08'}}))
  finally:movies.NOW=prior
 def test_fever_correct_date_and_optional_facts(self):
  d={'/countries/united-states/venues/local/':{'name':'Local','latitude':38.6,'longitude':-90.2,'address':'Local St'},'movie_sessions_for_date/2026-11-16/':[{'title':'Film','screenFormatSessions':[{'sessions':[{'sessionId':1,'time':'2026-11-16T19:00:00-06:00'}]}]}]}
  text='<script id="serverapp-state" type="application/json">'+json.dumps(d)+'</script>'
  p=movies.parse_fever(text,'local','2026-11-16')[0]['properties'];self.assertEqual(p['title'],'Film');self.assertNotIn('runtimeMinutes',p);self.assertNotIn('contentRating',p)
  with self.assertRaises(ValueError):movies.parse_fever(text,'local','2026-11-17')
 def test_sidearm_home_only_timezone_and_tba(self):
  def event(venue,time):return {'@type':'SportsEvent','location':{'name':venue},'startDate':time,'awayTeam':{'name':'Visitors'}}
  data=[event('Chaifetz Arena (Basketball)','2027-03-15T19:00:00'),event('Chaifetz Arena (Basketball)','2027-03-16T00:00:00'),event('Away venue','2027-03-17T19:00:00')]
  text='<script type="application/ld+json">'+json.dumps(data)+'</script>';rows=sports.parse_sidearm(text,'slu','SLU','chaifetz','https://example.org')
  self.assertEqual(len(rows),2);self.assertTrue(rows[0]['properties']['start'].endswith('-05:00'));self.assertEqual(rows[1]['properties']['start'],'2027-03-16');self.assertTrue(rows[1]['properties']['timeTBA'])
 def test_slsc_excludes_canceled_recurrence_date(self):
  event={'title':'OMNIMAX: Film','start':'2026-11-16T19:00:00-06:00','permalink':'https://example.org/film','details':'RATING: G RUNTIME: Approx. 45 minutes.','rset':json.dumps([{'type':'EXDATE','EXDATE':{'date':'2026-11-16T00:00:00'}}])}
  self.assertEqual(movies.parse_slsc('eventSources: '+json.dumps([[event]])),[])
  event['rset']=json.dumps([{'type':'EXDATE','EXDATE':{'date':'2026-11-16T20:00:00-06:00'}}])
  self.assertEqual(len(movies.parse_slsc('eventSources: '+json.dumps([[event]]))),1)
  event['rset']='[]';p=movies.parse_slsc('eventSources: '+json.dumps([[event]]))[0]['properties'];self.assertEqual(p['runtimeMinutes'],45);self.assertEqual(p['contentRating'],'G')
 def test_sparse_omnimax_bulk_calendar_keeps_last_verified_future_keys(self):
  # One future row from the published December 26 schedule, exact widget
  # fixtures, and a separate explicit cancellation. No external requests.
  url='https://www.slsc.org/event/omnimax-secrets-of-the-sea/'
  title='Secrets of the Sea'
  old_checked='2026-12-18T12:03:04+00:00'
  now=movies.dt.datetime.fromisoformat('2026-12-25T12:00:00+00:00')
  matching='2026-12-26T10:00:00-06:00'
  cancelled='2026-12-26T13:15:00-06:00'
  authentic={'title':'OMNIMAX: Lost Wolves of Yellowstone','start':'2026-12-26T11:00:00-06:00',
             'permalink':'https://www.slsc.org/event/omnimax-lost-wolves-of-yellowstone-3/',
             'details':'RUNTIME: Approx. 45 minutes.','rset':'[]'}
  cancel={'title':'OMNIMAX: '+title,'start':cancelled,'permalink':url,
          'rset':json.dumps([{'type':'EXDATE','EXDATE':{'date':cancelled}}])}
  bulk='eventSources: '+json.dumps([[authentic,cancel]])
  widget=''
  for name,start in [(title,'2026-12-26T16:00:00+00:00'),(title,cancelled),
                     ('Deep Sky','2026-12-26T15:45:00-06:00'),('Dune: Part Three','2026-12-26T17:30:00-06:00')]:
   stamp=int(movies.dt.datetime.fromisoformat(start).timestamp())
   widget+=f'<a href="{url}?eventstart={stamp}">OMNIMAX: {name}</a>'
  def previous(start):
   return movies.feature(title,start,'Saint Louis Science Center OMNIMAX',[-90.27,38.63],url,
                         'slsc','SLSC calendar',runtimeMinutes=45,contentRating='G',sourceCheckedAt=old_checked)
  prior=[previous(matching),previous(cancelled),previous('2027-01-30T10:00:00-06:00'),
         previous('2026-12-25T06:00:00-06:00')]
  self.assertEqual(len(movies.parse_slsc_upcoming(widget)),4)
  def get(url):
   if url==movies.SLSC:return bulk
   return widget
  with tempfile.TemporaryDirectory() as directory, contextlib.redirect_stdout(io.StringIO()):
   root=Path(directory)
   (root/'movie-screenings.json').write_text(json.dumps({'features':prior}))
   with patch.multiple(movies,ROOT=root,NOW=now,CHECKED=now.isoformat(),THEATERS=[]),patch.object(movies,'get',get):
    movies.main()
   result=json.loads((root/'movie-screenings.json').read_text())
  health={s['source']:s for s in result['sources']}
  self.assertEqual(health['slsc']['status'],'partial')
  self.assertEqual(health['slsc']['retainedCount'],2)
  self.assertEqual(health['slsc']['count'],1)
  self.assertEqual(health['slsc']['missingFutureCount'],2)
  self.assertEqual(health['slsc']['previousThrough'],'2027-01-30')
  self.assertEqual(health['slsc']['bulkThrough'],'2026-12-26')
  self.assertNotIn('checkedAt',health['slsc'])
  rows={x['properties']['start']:x['properties'] for x in result['features']}
  self.assertEqual(len(rows),5)
  self.assertNotIn(cancelled,rows)
  self.assertNotIn(prior[-1]['properties']['start'],rows)
  self.assertEqual(rows[matching]['id'],prior[0]['properties']['id'])
  self.assertEqual(rows[matching]['runtimeMinutes'],45)
  self.assertEqual(rows[matching]['sourceCheckedAt'],old_checked)
  self.assertEqual(rows[matching]['widgetCheckedAt'],now.isoformat())
  self.assertEqual(rows[authentic['start']]['sourceCheckedAt'],now.isoformat())
 def test_funnybone_retains_still_linked_card_when_time_temporarily_missing(self):
  html='''
  <div class="schedule"><h3>Parsed Show</h3><div class="performanceRow"><span class="performanceDate">TUESDAY, DECEMBER 15</span><span class="performanceTime">Show: 7:30 PM</span><a class="performanceTicketBtn" href="https://tickets.example/parsed"></a></div></div>
  <div class="schedule"><h3>Still Linked Show</h3><h5>Sun, Dec 13</h5><a class="btnTickets" href="https://tickets.example/retained"></a></div>
  '''
  rows,retained=venues.extract('funny',html)
  self.assertEqual(len(rows),1)
  self.assertEqual(retained,{'https://tickets.example/retained'})
 def test_funnybone_sold_out_keeps_performance_and_shared_id(self):
  html='''<div class="schedule"><h3>Comedy Show</h3><a class="btnMoreInfo" href="/show">More info</a>
  <div class="performanceRow"><span class="performanceDate">TUESDAY, DECEMBER 15</span>
  <span class="performanceTime">Show: 7:30 PM</span>{button}</div></div>'''
  available,_=venues.extract('funny',html.format(button='<a class="performanceTicketBtn" href="https://tickets.example/show">Tickets</a>'))
  sold,retained=venues.extract('funny',html.format(button='<span class="performanceTicketBtn btnSoldOut">SOLD OUT</span>'))
  row=venues.merge_source('funny',available,sold,retained)[0]['properties']
  self.assertTrue(row['soldOut'])
  self.assertEqual(row['url'],'https://stlouisfunnybone.com/show')
  self.assertEqual(row['id'],available[0]['properties']['id'])
if __name__=='__main__':unittest.main()
