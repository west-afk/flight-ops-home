'use strict';
// Publishes the FAA temporary flight restriction list, with each restriction's outline already read,
// for the phone web app. Web pages are not allowed to read the FAA site, so a scheduled GitHub job runs
// this every few minutes and the app reads the copy from its own address.
// Usage: node tfr-relay.js <output file> [path to airspace.js]
const fs = require('fs');
const path = require('path');

const out = process.argv[2];
if (!out) { console.error('usage: node tfr-relay.js <output file> [airspace.js]'); process.exit(2); }
const air = require(path.resolve(process.argv[3] || path.join(__dirname, '..', 'src', 'airspace.js')));

(async () => {
  const list = await air.tfrList();
  const detailed = await air.tfrDetails(list);
  const failed = detailed.filter((x) => !x.d).length;
  // Keep the old copy if the FAA answered with nothing usable, so a bad minute does not wipe the list.
  if (!list.length || failed === list.length) throw new Error('FAA list empty or every detail failed (' + failed + '/' + list.length + ')');
  const slim = detailed.map(({ t, d }) => ({
    t: { notam_id: t.notam_id, type: t.type, state: t.state, description: t.description, mod_date: t.mod_date },
    d: d && { windows: d.windows, areas: d.areas.map((a) => a.kind === 'circle'
      ? { kind: 'circle', lat: +a.lat.toFixed(5), lon: +a.lon.toFixed(5), radiusNm: +a.radiusNm.toFixed(3), sub: a.sub }
      : { kind: 'poly', pts: a.pts.map((p) => [+p[0].toFixed(5), +p[1].toFixed(5)]), sub: a.sub }),
    text: d.text.slice(0, 1200), schedule: d.schedule, lowFt: d.lowFt, highFt: d.highFt }
  }));
  const body = JSON.stringify({ asOf: new Date().toISOString(), source: 'tfr.faa.gov', total: list.length, failed, list: slim });
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out + '.tmp', body);
  fs.renameSync(out + '.tmp', out);
  console.log('tfr copy: ' + list.length + ' restrictions, ' + failed + ' without detail, ' + Math.round(body.length / 1024) + ' KB');
})().catch((e) => { console.error('tfr relay failed: ' + e.message); process.exit(1); });
