'use strict';
// Publishes the current METAR from every US airport in the station list (from the Aviation Weather
// Center's bulk file) for the phone web app. The app decodes the text itself, exactly as the Aviation
// Weather Center does, and for each airport uses this copy or the National Weather Service's, whichever is newer.
// Usage: node metars-relay.js <output file> <stations.json>
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const out = process.argv[2], stFile = process.argv[3];
if (!out || !stFile) { console.error('usage: node metars-relay.js <output file> <stations.json>'); process.exit(2); }
const SRC = 'https://aviationweather.gov/data/cache/metars.cache.csv.gz';

// A small CSV reader: quoted fields may hold commas.
function csvLine(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

(async () => {
  const ids = new Set(JSON.parse(fs.readFileSync(stFile, 'utf8')).rows.map((r) => r[0]));
  let buf = null, last = null;
  for (let i = 0; i < 3 && !buf; i++) {
    try {
      const r = await fetch(SRC, { headers: { 'User-Agent': 'FlightOperationsHome (flight test team app)' }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error('answered ' + r.status);
      buf = Buffer.from(await r.arrayBuffer());
    } catch (e) { last = e; await new Promise((res) => setTimeout(res, 2000 * (i + 1))); }
  }
  if (!buf) throw new Error('could not read the METAR file: ' + (last && last.message));
  const text = buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf).toString('utf8') : buf.toString('utf8');
  const lines = text.split(/\r?\n/);
  const hi = lines.findIndex((l) => /^raw_text,station_id,observation_time/.test(l));
  if (hi < 0) throw new Error('the METAR file has no header line');
  const head = csvLine(lines[hi]), cRaw = head.indexOf('raw_text'), cId = head.indexOf('station_id'), cT = head.indexOf('observation_time');
  const best = new Map();
  for (const l of lines.slice(hi + 1)) {
    if (!l) continue;
    const f = csvLine(l), id = f[cId], t = Date.parse(f[cT]);
    if (!ids.has(id) || !isFinite(t) || !f[cRaw]) continue;
    const prev = best.get(id);
    if (!prev || t > prev[1]) best.set(id, [id, t, f[cRaw].replace(/^(METAR|SPECI)\s+/, '').trim()]);
  }
  const rows = Array.from(best.values()).sort((a, b) => a[0].localeCompare(b[0])).map((r) => [r[0], new Date(r[1]).toISOString(), r[2]]);
  if (rows.length < 800) throw new Error('only ' + rows.length + ' reports, keeping the old copy');
  const body = JSON.stringify({ asOf: new Date().toISOString(), source: 'aviationweather.gov', rows });
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out + '.tmp', body);
  fs.renameSync(out + '.tmp', out);
  console.log('metars: ' + rows.length + ', ' + Math.round(body.length / 1024) + ' KB');
})().catch((e) => { console.error('metars relay failed: ' + e.message); process.exit(1); });
