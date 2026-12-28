import assert from 'node:assert/strict';
import {enrichRivers, sortRivers} from '../river-insights.js';

const minute = 60_000;
const start = Date.parse('2030-01-01T12:00:00Z');
let now = start;
Date.now = () => now;
const iso = time => new Date(time).toISOString();
const snapshot = (meanFt, checkedAt, expiresAt) => ({
 checkedAt: iso(checkedAt), expiresAt: iso(expiresAt),
 baselines: {'07010000': {meanFt, days: 30}, '05587450': {meanFt: 8.5, days: 30}},
});
let published = snapshot(5, start, start + 15 * minute);
let baselineRequests = 0, stationRequests = 0;
let unavailable = false;

globalThis.fetch = async (path, options) => {
 if (path === './river-stations.json') {
  stationRequests++;
  return Response.json({'07010000': {name: 'Mississippi River', drainageSqMi: 100}});
 }
 assert.equal(path, './river-baselines.json');
 assert.equal(options.cache, 'no-cache');
 assert(options.signal instanceof AbortSignal);
 baselineRequests++;
 if (unavailable) throw Error('Temporary fetch failure');
 return Response.json(published);
};

const gauge = id => ({
 type: 'Feature', geometry: {type: 'Point', coordinates: [-90.2, 38.6]},
 properties: {id, title: id + ' · 7 ft', description: 'Gauge height.'},
});
const result = {features: [gauge('USGS-07010000'), gauge('USGS-05587450')]};
const ranked = value => sortRivers(value.features, [-90.2, 38.6]).map(row => row.properties);
let rows = ranked(await enrichRivers(result));
assert.deepEqual(rows.map(row => row.deviationFt), [2, -1.5]);
assert.match(rows[0].description, /^\+2\.00 ft/);
assert.match(rows[0].title, /^Mississippi/);

now += minute;
published = snapshot(6, now, start + 30 * minute);
await enrichRivers(result);
assert.equal(baselineRequests, 1, 'reuse an in-date response between refreshes');

now = start + 5 * minute;
const refreshed = await Promise.all([enrichRivers(result), enrichRivers(result)]);
rows = ranked(refreshed[0]);
assert.deepEqual(rows.map(row => row.deviationFt), [-1.5, 1], 'same-page refresh updates deviation and rank');
assert.match(rows[1].description, /^\+1\.00 ft/);
assert.equal(rows[1].baselineCheckedAt, published.checkedAt);
assert.deepEqual(refreshed[0], refreshed[1]);
assert.equal(baselineRequests, 2, 'concurrent refreshes share a request');

unavailable = true;
now = start + 10 * minute;
assert.deepEqual(ranked(await enrichRivers(result)).map(row => row.deviationFt), [-1.5, 1]);
assert.equal(baselineRequests, 3);
now = start + 15 * minute;
assert.equal((await enrichRivers(result)).riverComparison.compared, 2, 'replacement outlives original expiry');

now = start + 30 * minute;
const expired = await enrichRivers(result);
assert.equal(expired.riverComparison.compared, 0);
assert(expired.features.every(row => row.properties.deviationFt === undefined));
assert.equal(stationRequests, 1);
console.log('PASS: same-page baseline revalidation, rank, coalescing, last-good fallback and expiry');
