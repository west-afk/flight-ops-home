'use strict';
// Publishes the list of US airports that send METAR reports (from the Aviation Weather Center) for the
// phone web app, which cannot read that site directly. The app uses it to pick the same nearby airports
// the desktop app shows, then reads each airport's latest report from the National Weather Service.
// Usage: node stations-relay.js <output file>
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const out = process.argv[2];
if (!out) { console.error('usage: node stations-relay.js <output file>'); process.exit(2); }
const SRC = 'https://aviationweather.gov/data/cache/stations.cache.json.gz';
const US = new Set(['US', 'PR', 'VI', 'GU', 'AS', 'MP']);

async function get() {
  let last = null;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(SRC, { headers: { 'User-Agent': 'FlightOperationsHome (flight test team app)' }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error('answered ' + r.status);
      const buf = Buffer.from(await r.arrayBuffer());
      // The file is gzip; some servers already unpack it on the way.
      const txt = buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf).toString('utf8') : buf.toString('utf8');
      return JSON.parse(txt);
    } catch (e) { last = e; await new Promise((res) => setTimeout(res, 2000 * (i + 1))); }
  }
  throw new Error('could not read the station list: ' + (last && last.message));
}

(async () => {
  const list = await get();
  const seen = new Set(), rows = [];
  for (const s of list) {
    if (!s || !s.icaoId || seen.has(s.icaoId) || !US.has(s.country) || !Array.isArray(s.siteType) || s.siteType.indexOf('METAR') < 0) continue;
    if (typeof s.lat !== 'number' || typeof s.lon !== 'number') continue;
    seen.add(s.icaoId);
    rows.push([s.icaoId, +s.lat.toFixed(4), +s.lon.toFixed(4), String(s.site || ''), String(s.state || ''), String(s.country || '')]);
  }
  if (rows.length < 1500) throw new Error('only ' + rows.length + ' stations, keeping the old list');
  rows.sort((a, b) => a[0].localeCompare(b[0]));
  const body = JSON.stringify({ asOf: new Date().toISOString(), source: 'aviationweather.gov', fields: ['id', 'lat', 'lon', 'site', 'state', 'country'], rows });
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out + '.tmp', body);
  fs.renameSync(out + '.tmp', out);
  console.log('stations: ' + rows.length + ', ' + Math.round(body.length / 1024) + ' KB');
})().catch((e) => { console.error('stations relay failed: ' + e.message); process.exit(1); });
