import importlib.util,json,unittest
from pathlib import Path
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
  event['rset']='[]';p=movies.parse_slsc('eventSources: '+json.dumps([[event]]))[0]['properties'];self.assertEqual(p['runtimeMinutes'],45);self.assertEqual(p['contentRating'],'G')
 def test_empty_omnimax_bulk_calendar_is_partial_not_authoritative(self):
  self.assertTrue(movies.partial_source('slsc',[]))
  self.assertFalse(movies.partial_source('slsc-upcoming',[]))
  future={'properties':{'start':(movies.NOW+movies.dt.timedelta(days=1)).isoformat()}}
  self.assertFalse(movies.partial_source('slsc',[future]))
 def test_funnybone_retains_still_linked_card_when_time_temporarily_missing(self):
  html='''
  <div class="schedule"><h3>Parsed Show</h3><div class="performanceRow"><span class="performanceDate">TUESDAY, DECEMBER 15</span><span class="performanceTime">Show: 7:30 PM</span><a class="performanceTicketBtn" href="https://tickets.example/parsed"></a></div></div>
  <div class="schedule"><h3>Still Linked Show</h3><h5>Sun, Dec 13</h5><a class="btnTickets" href="https://tickets.example/retained"></a></div>
  '''
  rows,retained=venues.extract('funny',html)
  self.assertEqual(len(rows),1)
  self.assertEqual(retained,{'https://tickets.example/retained'})
if __name__=='__main__':unittest.main()
