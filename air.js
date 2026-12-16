(function () {
var module = { exports: {} };
'use strict';
// Live weather and airspace lookups for the Weather & Airspace page.
// They run here in the app because the FAA and Aviation Weather servers refuse requests that come
// straight from a web page. No account or key is needed for any of them:
//   - National Weather Service (api.weather.gov): forecast, hourly forecast, active alerts
//   - Aviation Weather Center (aviationweather.gov): METAR observations, airport lookup
//   - FAA (tfr.faa.gov): the temporary flight restriction list and each restriction's detail file
//   - US Census Bureau (TIGERweb): counties, states, towns and cities, ZIP code areas, for place suggestions
const UA = 'FlightOperationsHome (flight test team app)';
// The same file runs in the desktop app and, wrapped, in the phone web app. A web page cannot read the
// Aviation Weather or FAA servers, so there airport reports come from the National Weather Service (the
// same METAR text, decoded here) and the restriction list comes from a copy published next to the app.
const WEB = typeof window !== 'undefined' && typeof window.document !== 'undefined';
const RELAY_URL = 'data/tfr.json';
const STATIONS_URL = 'data/stations.json';
const METARS_URL = 'data/metars.json';
const cache = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function coded(message, code, extra) { return Object.assign(new Error(message), { code: code || 'error' }, extra || {}); }

async function fetchText(url, opts) {
  opts = opts || {};
  const ttl = opts.ttl || 0, tries = opts.tries || 3, timeout = opts.timeout || 15000;
  const hit = cache.get(url);
  if (ttl && hit && Date.now() - hit.t < ttl) return hit.v;
  let last = coded('Could not reach the service.', 'network');
  for (let i = 0; i < tries; i++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeout);
    try {
      const r = await fetch(url, { signal: ac.signal, cache: opts.noStore ? 'no-store' : 'default', headers: Object.assign(WEB ? {} : { 'User-Agent': UA, Accept: '*/*' }, opts.headers || {}) });
      if (r.ok) {
        const v = await r.text();
        if (ttl) {
          if (cache.size > 400) cache.delete(cache.keys().next().value);
          cache.set(url, { t: Date.now(), v });
        }
        return v;
      }
      last = coded('The service answered ' + r.status + '.', 'http', { status: r.status });
      if (r.status < 500 && r.status !== 429) break;
    } catch (e) {
      last = coded(e && e.name === 'AbortError' ? 'The service took too long to answer.' : 'Could not reach the service.', 'network');
    } finally { clearTimeout(timer); }
    if (i < tries - 1) await sleep(500 * (i + 1));
  }
  throw last;
}
function parseJson(t) { t = String(t || '').trim(); return t ? JSON.parse(t) : []; }
async function settle(p) {
  try { return { ok: true, data: await p }; }
  catch (e) { return { ok: false, error: (e && e.message) || 'Unavailable', code: (e && e.code) || 'error' }; }
}

/* ---------- geometry ---------- */
const NM_PER_DEG = 60;
function rad(d) { return d * Math.PI / 180; }
function distNm(la1, lo1, la2, lo2) {
  const dLa = rad(la2 - la1), dLo = rad(lo2 - lo1);
  const a = Math.sin(dLa / 2) ** 2 + Math.cos(rad(la1)) * Math.cos(rad(la2)) * Math.sin(dLo / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(a)));
}
function compass(la1, lo1, la2, lo2) {
  const y = Math.sin(rad(lo2 - lo1)) * Math.cos(rad(la2));
  const x = Math.cos(rad(la1)) * Math.sin(rad(la2)) - Math.sin(rad(la1)) * Math.cos(rad(la2)) * Math.cos(rad(lo2 - lo1));
  const b = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(b / 45) % 8];
}
// Flat projection around the location, in nautical miles. Accurate enough for restrictions within a few hundred miles.
function project(lat0, lon0, la, lo) { return [(lo - lon0) * Math.cos(rad(lat0)) * NM_PER_DEG, (la - lat0) * NM_PER_DEG]; }
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
function inPoly(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
    if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/* ---------- place search ---------- */
const STATES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming' };

function parseLatLon(q) {
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(q);
  if (!m) return null;
  const lat = +m[1], lon = +m[2];
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { lat, lon };
}

// Census state codes, used to tell places in different states apart and to name them.
const FIPS = { '01': 'AL', '02': 'AK', '04': 'AZ', '05': 'AR', '06': 'CA', '08': 'CO', '09': 'CT', '10': 'DE', '11': 'DC', '12': 'FL', '13': 'GA', '15': 'HI', '16': 'ID', '17': 'IL', '18': 'IN', '19': 'IA', '20': 'KS', '21': 'KY', '22': 'LA', '23': 'ME', '24': 'MD', '25': 'MA', '26': 'MI', '27': 'MN', '28': 'MS', '29': 'MO', '30': 'MT', '31': 'NE', '32': 'NV', '33': 'NH', '34': 'NJ', '35': 'NM', '36': 'NY', '37': 'NC', '38': 'ND', '39': 'OH', '40': 'OK', '41': 'OR', '42': 'PA', '44': 'RI', '45': 'SC', '46': 'SD', '47': 'TN', '48': 'TX', '49': 'UT', '50': 'VT', '51': 'VA', '53': 'WA', '54': 'WV', '55': 'WI', '56': 'WY', '60': 'AS', '66': 'GU', '69': 'MP', '72': 'PR', '78': 'VI' };
const EXTRA_STATES = { AS: 'American Samoa', GU: 'Guam', MP: 'Northern Mariana Islands', PR: 'Puerto Rico', VI: 'U.S. Virgin Islands' };
const FIPS_OF = Object.keys(FIPS).reduce((o, k) => { o[FIPS[k]] = k; return o; }, {});
const stateName = (ab) => STATES[ab] || EXTRA_STATES[ab] || ab;
const TIGER = 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/';
const PLACE_KIND = { city: 'City', town: 'Town', village: 'Village', borough: 'Borough', cdp: 'Community', municipality: 'Municipality', 'city and borough': 'City and borough', 'urban county': 'Urban county', 'consolidated government': 'Consolidated city' };

// Reads a state typed as an abbreviation or a full name at the end of the text: "Mesa AZ", "Fort Meade, Maryland".
function splitRegion(q, noInfer) {
  let name = q, region = '', inferred = false;
  if (q.indexOf(',') > -1) { name = q.split(',')[0].trim(); region = q.split(',').slice(1).join(',').trim(); }
  else if (!noInfer) {
    const words = q.split(/\s+/);
    for (const n of [2, 1]) {
      if (words.length <= n) continue;
      const tail = words.slice(-n).join(' ').toLowerCase();
      const ab = Object.keys(STATES).concat(Object.keys(EXTRA_STATES)).find((k) => k.toLowerCase() === tail || stateName(k).toLowerCase() === tail);
      if (ab && (n === 2 || tail.length === 2 || stateName(ab).toLowerCase() === tail)) { name = words.slice(0, -n).join(' '); region = ab; inferred = true; break; }
    }
  }
  let st = '';
  const r = region.toLowerCase();
  if (r) st = Object.keys(STATES).concat(Object.keys(EXTRA_STATES)).find((k) => k.toLowerCase() === r || stateName(k).toLowerCase() === r) || '';
  return { name: name.trim(), state: st, inferred: inferred && !!st };
}
// Only plain name characters go into the query text.
const safeLike = (s) => String(s).toUpperCase().replace(/[^A-Z0-9 .'\-]/g, '').replace(/\s+/g, ' ').trim().replace(/'/g, "''");
// People type "st marys" or "prince georges"; the Census writes "St. Mary's" and "Prince George's".
function likeAny(text) {
  const base = safeLike(text), v = new Set([base]);
  const add = (f) => Array.from(v).forEach((x) => { const y = f(x); if (y !== x) v.add(y); });
  add((x) => x.replace(/(^| )SAINT( |$)/g, '$1ST$2'));
  add((x) => x.replace(/(^| )ST( |$)/g, '$1ST.$2'));
  add((x) => (/'/.test(x) ? x : x.replace(/([A-Z])S( |$)/g, "$1%S$2")));
  return '(' + Array.from(v).slice(0, 6).map((x) => "UPPER(BASENAME) LIKE '" + x + "%'").join(' OR ') + ')';
}
const num = (v) => { const n = parseFloat(v); return isFinite(n) ? n : null; };

async function tiger(svc, layer, where, fields, n) {
  const url = TIGER + svc + '/MapServer/' + layer + '/query?where=' + encodeURIComponent(where) + '&outFields=' + fields + '&returnGeometry=false&resultRecordCount=' + (n || 8) + '&f=json';
  const j = JSON.parse(await fetchText(url, { ttl: 3600e3, tries: 2, timeout: 9000 }));
  if (j.error) throw coded('The Census place service could not answer.', 'network');
  return (j.features || []).map((f) => f.attributes);
}

// Suggestions while typing: counties, states, towns and cities, ZIP codes and airport codes, all from US government services.
async function suggest(q, opts) {
  opts = opts || {};
  q = String(q == null ? '' : q).trim().replace(/\s+/g, ' ');
  if (q.length < 2) return [];
  if (q.length > 120) throw coded('That is too long to search for.', 'bad_input');
  const ll = parseLatLon(q);
  if (ll) return [{ name: ll.lat.toFixed(4) + ', ' + ll.lon.toFixed(4), detail: 'Coordinates', kind: 'coords', lat: ll.lat, lon: ll.lon }];

  let inferred = false, sfxText = null;
  const jobs = [], tag = [];
  const add = (kind, p) => { tag.push(kind); jobs.push(p); };

  if (/^\d{3,5}$/.test(q)) {
    add('zip', tiger('PUMA_TAD_TAZ_UGA_ZCTA', 1, "ZCTA5 LIKE '" + q + "%'", 'ZCTA5,CENTLAT,CENTLON', 6));
  } else {
    if (/^[A-Za-z]{3,4}$/.test(q)) {
      const id = (q.length === 3 ? 'K' + q : q).toUpperCase();
      add('airport', WEB ? nwsStation(id) : fetchText('https://aviationweather.gov/api/data/airport?ids=' + encodeURIComponent(id) + '&format=json', { ttl: 3600e3, tries: 1, timeout: 6000 }).then(parseJson));
    }
    const rg = splitRegion(q, opts.noInfer);
    inferred = rg.inferred;
    sfxText = null;
    // "Baltimore County", and half-typed endings such as "Baltimore co" or "Baltimore coun".
    const sfx = opts.noSfx ? null : /\s+(co|cou|coun|count|county|par|pari|paris|parish|bor|boro|borou|boroug|borough)\.?$/i.exec(rg.name);
    const wantCounty = !!sfx && /^(county|parish|borough)$/i.test(sfx[1]);
    const cName = sfx ? rg.name.slice(0, sfx.index).trim() : rg.name;
    if (sfx) sfxText = cName + (rg.state ? ', ' + rg.state : '');
    const like = safeLike(rg.name), cLike = safeLike(cName);
    if (cLike.length >= 2 || like.length >= 2) {
      const stF = rg.state ? " AND STATE='" + FIPS_OF[rg.state] + "'" : '';
      if (cLike.length >= 2) add('county', tiger('State_County', 1, likeAny(cName) + stF, 'BASENAME,NAME,STATE,CENTLAT,CENTLON', 8));
      if (!wantCounty && like.length >= 2) {
        add('place', tiger('Places_CouSub_ConCity_SubMCD', 4, likeAny(rg.name) + stF, 'BASENAME,NAME,STATE,CENTLAT,CENTLON', 10));
        add('cdp', tiger('Places_CouSub_ConCity_SubMCD', 5, likeAny(rg.name) + stF, 'BASENAME,NAME,STATE,CENTLAT,CENTLON', 10));
      }
      if (!rg.state && !wantCounty) {
        const ab = q.length === 2 ? Object.keys(STATES).concat(Object.keys(EXTRA_STATES)).find((k) => k === q.toUpperCase()) : '';
        add('state', tiger('State_County', 0, ab ? "STUSAB='" + ab + "'" : "UPPER(BASENAME) LIKE '" + like + "%'", 'BASENAME,NAME,STATE,CENTLAT,CENTLON', 5));
      }
    }
    q = { name: rg.name, state: rg.state, raw: q };
  }

  const done = await Promise.allSettled(jobs);
  const out = [], seen = new Set();
  const nameKey = typeof q === 'object' ? q.name.toUpperCase() : q;
  const push = (it, rank) => {
    if (it.lat == null || it.lon == null) return;
    const key = it.kind + '|' + it.name + '|' + it.detail;
    if (seen.has(key)) return; seen.add(key);
    const exact = String(it.base || it.name).toUpperCase() === nameKey ? 0 : 1;
    out.push(Object.assign({ _s: exact * 10 + rank }, it));
  };
  done.forEach((d, i) => {
    if (d.status !== 'fulfilled') return;
    const kind = tag[i];
    if (kind === 'zip') d.value.forEach((a) => push({ name: 'ZIP ' + a.ZCTA5, detail: 'ZIP code area', kind: 'zip', lat: num(a.CENTLAT), lon: num(a.CENTLON), base: a.ZCTA5 }, 3));
    else if (kind === 'airport') d.value.forEach((a) => {
      if (typeof a.lat === 'number' && typeof a.lon === 'number') push({ name: (a.icaoId || '') + (a.name ? ' ' + a.name : ''), detail: 'Airport' + (a.state ? ', ' + a.state : ''), kind: 'airport', lat: a.lat, lon: a.lon, icao: a.icaoId, base: a.icaoId }, 0);
    });
    else d.value.forEach((a) => {
      const ab = FIPS[a.STATE] || '', st = stateName(ab);
      if (kind === 'state') push({ name: a.NAME, detail: 'State', kind: 'state', lat: num(a.CENTLAT), lon: num(a.CENTLON), base: a.BASENAME }, 1);
      else if (kind === 'county') push({ name: a.NAME, detail: 'County, ' + st, kind: 'county', lat: num(a.CENTLAT), lon: num(a.CENTLON), base: a.BASENAME }, 2);
      else {
        const suffix = String(a.NAME || '').slice(String(a.BASENAME || '').length).trim().toLowerCase();
        const label = kind === 'cdp' ? 'Community' : (PLACE_KIND[suffix] || 'Place');
        push({ name: a.BASENAME, detail: label + ', ' + st, kind: kind === 'cdp' ? 'community' : 'place', lat: num(a.CENTLAT), lon: num(a.CENTLON), base: a.BASENAME }, kind === 'cdp' ? 3 : 2);
      }
    });
  });
  if (!out.length && done.length && done.every((d) => d.status === 'rejected')) {
    throw coded('Could not look that place up right now. Check your connection, or type latitude and longitude.', 'network');
  }
  // "baltimore co" can read as the state Colorado. When a guessed state finds nothing, try the words as typed.
  if (!out.length && inferred && !opts.noInfer) return suggest(typeof q === 'object' ? q.raw : q, { noInfer: true });
  // "new orleans parish" is really the city: when the ending finds nothing, search the name alone.
  if (!out.length && sfxText && !opts.noSfx) return suggest(sfxText, { noInfer: true, noSfx: true });
  out.sort((a, b) => a._s - b._s || String(a.name).length - String(b.name).length || String(a.name).localeCompare(String(b.name)));
  return out.slice(0, 8).map((x) => { delete x._s; delete x.base; return x; });
}

// Pressing Enter: the same list, but an empty answer is an error the page can show.
async function search(q) {
  q = String(q == null ? '' : q).trim();
  if (!q) throw coded('Type a place, an airport code, or latitude and longitude.', 'bad_input');
  if (q.length === 1) throw coded('Type at least two letters.', 'bad_input');
  const res = await suggest(q);
  if (!res.length) throw coded('No match for "' + q + '". Try a town, county, state, ZIP code, airport code like KDCA, or latitude and longitude.', 'not_found');
  return res;
}

/* ---------- weather: NWS forecast and alerts, nearest METARs ---------- */
function checkLatLon(lat, lon) {
  lat = Number(lat); lon = Number(lon);
  if (!isFinite(lat) || !isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) throw coded('That location is not valid.', 'bad_input');
  return { lat, lon };
}
const SEV = { Extreme: 0, Severe: 1, Moderate: 2, Minor: 3, Unknown: 4 };
const NWS_HEAD = { Accept: 'application/geo+json' };

async function metars(lat, lon) {
  // Wider searches sometimes leave out an airport a smaller one found, so every airport found is kept.
  const byId = new Map();
  for (const d of [0.6, 1.5, 3]) {
    const dLon = d / Math.max(0.2, Math.cos(rad(lat)));
    const bbox = [(lat - d).toFixed(3), (lon - dLon).toFixed(3), (lat + d).toFixed(3), (lon + dLon).toFixed(3)].join(',');
    parseJson(await fetchText('https://aviationweather.gov/api/data/metar?bbox=' + bbox + '&format=json', { ttl: 180e3 }))
      .filter((r) => typeof r.lat === 'number' && typeof r.lon === 'number' && r.icaoId)
      .forEach((r) => { const o = byId.get(r.icaoId); if (!o || (r.obsTime || 0) > (o.obsTime || 0)) byId.set(r.icaoId, r); });
    if (byId.size >= 3) break;
  }
  const rows = Array.from(byId.values());
  if (!rows.length) throw coded('No airport weather reports within about 200 nautical miles.', 'none');
  const now = Date.now();
  const list = rows.map((r) => {
    const clouds = Array.isArray(r.clouds) ? r.clouds : [];
    const ceil = clouds.filter((c) => /^(BKN|OVC|OVX|VV)$/.test(c.cover) && typeof c.base === 'number').map((c) => c.base);
    return {
      id: r.icaoId, name: r.name || r.icaoId,
      distNm: Math.round(distNm(lat, lon, r.lat, r.lon) * 10) / 10, dir: compass(lat, lon, r.lat, r.lon),
      obsTime: r.obsTime ? new Date(r.obsTime * 1000).toISOString() : null,
      ageMin: r.obsTime ? Math.max(0, Math.round((now - r.obsTime * 1000) / 60000)) : null,
      raw: r.rawOb || '', cat: r.fltCat || null,
      tempC: typeof r.temp === 'number' ? r.temp : null, dewC: typeof r.dewp === 'number' ? r.dewp : null,
      wdir: r.wdir == null ? null : r.wdir, wspd: typeof r.wspd === 'number' ? r.wspd : null, wgst: typeof r.wgst === 'number' ? r.wgst : null,
      vis: r.visib == null ? null : String(r.visib),
      altimInHg: typeof r.altim === 'number' ? Math.round(r.altim * 0.02953 * 100) / 100 : null,
      clouds: clouds.map((c) => ({ cover: c.cover, base: typeof c.base === 'number' ? c.base : null })),
      ceilingFt: ceil.length ? Math.min.apply(null, ceil) : null, wx: r.wxString || ''
    };
  });
  list.sort((a, b) => a.distNm - b.distNm);
  return list.slice(0, 4);
}

// "5 to 10 mph" -> 10. The forecast gives steady wind as text.
function mphOf(s) { const m = /(\d+)(?:\s*to\s*(\d+))?\s*mph/.exec(String(s || '')); return m ? +(m[2] || m[1]) : null; }
function durMs(d) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(String(d || ''));
  return m ? (((+m[1] || 0) * 24 + (+m[2] || 0)) * 3600e3 + (+m[3] || 0) * 60e3) || 3600e3 : 3600e3;
}
// The hourly forecast has no gusts, sky cover or dew point. The raw forecast grid does, as stretches of time with a value.
function gridSpans(prop, conv) {
  const u = String((prop || {}).uom || '');
  return ((prop || {}).values || []).filter((x) => typeof x.value === 'number').map((x) => {
    const parts = String(x.validTime).split('/'), a = Date.parse(parts[0]);
    return { a: a, b: a + durMs(parts[1]), v: conv(x.value, u) };
  });
}
function gridLookup(text) {
  const g = JSON.parse(text).properties || {};
  const mph = (v, u) => v * (/m_s/.test(u) ? 2.23694 : /kn/.test(u) ? 1.15078 : /mi_h/.test(u) ? 1 : 0.621371);
  const degF = (v, u) => (/degC/.test(u) ? v * 9 / 5 + 32 : v);
  const pct = (v) => v;
  const sets = { gust: gridSpans(g.windGust, mph), sky: gridSpans(g.skyCover, pct), dew: gridSpans(g.dewpoint, degF) };
  return (key, ms) => { const hit = (sets[key] || []).find((p) => ms >= p.a && ms < p.b); return hit ? Math.round(hit.v) : null; };
}

/* ---------- phone web app: airport reports from the National Weather Service ---------- */
// An airport code typed in the search box, looked up in the weather service's station list.
async function nwsStation(id) {
  try {
    const hit = (await stationList()).find((x) => x.id === id);
    if (hit) return [{ icaoId: hit.id, name: hit.name.split(',')[0], state: hit.state, lat: hit.lat, lon: hit.lon }];
  } catch (e) { /* fall back to the weather service */ }
  try {
    const j = JSON.parse(await fetchText('https://api.weather.gov/stations/' + encodeURIComponent(id), { ttl: 3600e3, tries: 1, timeout: 6000, headers: NWS_HEAD }));
    const c = (j.geometry || {}).coordinates || [], p = j.properties || {};
    if (typeof c[0] !== 'number' || typeof c[1] !== 'number') return [];
    const st = /,\s*([A-Z]{2})\b/.exec(String(p.name || ''));
    return [{ icaoId: p.stationIdentifier || id, name: String(p.name || '').replace(/,\s*[A-Z]{2}\b.*$/, ''), state: st ? st[1] : '', lat: c[1], lon: c[0] }];
  } catch (e) { if (e.status === 404) return []; throw e; }
}
// Decodes a METAR the way the Aviation Weather Center reports it: wind in knots, visibility in statute
// miles ("10+" for 10 or more), cloud bases in feet, temperatures in Celsius, the altimeter in inches.
function frac(s) {
  s = String(s || '').trim();
  let v = 0;
  for (const part of s.split(' ')) {
    const f = /^(\d+)\/(\d+)$/.exec(part);
    if (f) { if (+f[2]) v += +f[1] / +f[2]; } else if (/^\d+$/.test(part)) v += +part; else return null;
  }
  return v;
}
function decodeMetar(raw) {
  const out = { wdir: null, wspd: null, wgst: null, visib: null, clouds: [], wx: [], temp: null, dewp: null, altimInHg: null };
  const body = String(raw || '').replace(/^\s*(?:METAR|SPECI)\s+/, '').split(/\s(?:RMK|TEMPO|BECMG)\s/)[0].replace(/\s+/g, ' ').trim();
  const toks = body.split(' ');
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    let m;
    if (i < 2) continue; // station and time
    if ((m = /^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS)$/.exec(t))) {
      const k = m[4] === 'MPS' ? 1.94384 : 1;
      out.wdir = m[1] === 'VRB' ? 'VRB' : +m[1]; out.wspd = Math.round(+m[2] * k); out.wgst = m[3] ? Math.round(+m[3] * k) : null;
    } else if ((m = /^([PM])?(\d+(?:\/\d+)?)SM$/.exec(t))) {
      let v = frac(m[2]);
      if (/^\d+$/.test(toks[i - 1] || '') && (toks[i - 1] || '').length === 1 && /\//.test(m[2])) v += +toks[i - 1]; // "1 1/2SM"
      if (v != null) out.visib = m[1] === 'P' || (v === 10 && !m[1]) ? v + '+' : String(Math.round(v * 100) / 100);
    } else if ((m = /^(\d{4})(NDV)?$/.exec(t)) && i <= 4 && out.visib == null) {
      out.visib = m[1] === '9999' ? '6+' : String(Math.round(+m[1] / 1609.34 * 100) / 100);
    } else if ((m = /^(FEW|SCT|BKN|OVC|VV)(\d{3}|\/\/\/)/.exec(t))) {
      out.clouds.push({ cover: m[1] === 'VV' ? 'OVX' : m[1], base: /^\d+$/.test(m[2]) ? +m[2] * 100 : null });
    } else if (/^(SKC|CLR|NCD|NSC|CAVOK)$/.test(t)) {
      out.clear = true; // the Aviation Weather Center lists no cloud layers for a clear sky
      if (t === 'CAVOK') out.visib = '6+';
    } else if ((m = /^(M)?(\d{2})\/(M)?(\d{2})?$/.exec(t))) {
      out.temp = (m[1] ? -1 : 1) * +m[2];
      if (m[4] != null) out.dewp = (m[3] ? -1 : 1) * +m[4];
    } else if ((m = /^A(\d{4})$/.exec(t))) {
      out.altimInHg = +m[1] / 100;
    } else if ((m = /^Q(\d{4})$/.exec(t))) {
      out.altimInHg = Math.round(+m[1] * 0.02953 * 100) / 100;
    } else if (/^(\+|-|VC)?(MI|PR|BC|DR|BL|SH|TS|FZ)?(DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS)+$/.test(t) || /^(\+|-|VC)?(TS|SH)$/.test(t)) {
      out.wx.push(t.replace(/^[-+](UP)$/, '$1'));
    }
  }
  // The remarks often carry the temperature to a tenth of a degree: T01751090 is 17.5 and -9.0.
  const tg = /\sRMK\s(?:.*\s)?T([01])(\d{3})([01])(\d{3})\b/.exec(String(raw || ''));
  if (tg) { out.temp = (tg[1] === '1' ? -1 : 1) * +tg[2] / 10; out.dewp = (tg[3] === '1' ? -1 : 1) * +tg[4] / 10; }
  return out;
}
// The Aviation Weather Center's flight categories.
function flightCat(ceil, vis) {
  const v = vis == null ? null : parseFloat(vis);
  if ((ceil != null && ceil < 500) || (v != null && v < 1)) return 'LIFR';
  if ((ceil != null && ceil < 1000) || (v != null && v < 3)) return 'IFR';
  if ((ceil != null && ceil <= 3000) || (v != null && v <= 5)) return 'MVFR';
  if (ceil == null && v == null) return null;
  return 'VFR';
}
// The airports that send METARs, from the Aviation Weather Center's list (published next to the app).
let stationRows = null;
async function stationList() {
  if (stationRows) return stationRows;
  const j = JSON.parse(await fetchText(STATIONS_URL, { ttl: 864e5, tries: 2 }));
  if (!j || !Array.isArray(j.rows) || !j.rows.length) throw coded('The airport list is unavailable.', 'none');
  stationRows = j.rows.map((r) => ({ id: r[0], lat: r[1], lon: r[2], name: [r[3], r[4], r[5]].filter(Boolean).join(', '), state: r[4] }));
  return stationRows;
}
async function metarCopy() {
  try {
    const j = JSON.parse(await fetchText(METARS_URL + '?m=' + Math.floor(Date.now() / 120000), { ttl: 60e3, tries: 2, noStore: true }));
    const m = new Map();
    (j.rows || []).forEach((r) => m.set(r[0], { t: Date.parse(r[1]), raw: r[2] }));
    return m;
  } catch (e) { return new Map(); }
}
async function nwsLatest(id) {
  try {
    const o = JSON.parse(await fetchText('https://api.weather.gov/stations/' + id + '/observations/latest?require_qc=false', { ttl: 120e3, headers: NWS_HEAD, tries: 2, timeout: 9000 })).properties || {};
    const raw = String(o.rawMessage || '').trim(), t = Date.parse(o.timestamp || '');
    return raw && isFinite(t) ? { t, raw } : null;
  } catch (e) { return null; }
}
async function metarsNws(lat, lon) {
  const [all, copy] = await Promise.all([stationList(), metarCopy()]);
  const stations = all.map((x) => Object.assign({}, x, { d: distNm(lat, lon, x.lat, x.lon) }))
    .filter((x) => x.d <= 200).sort((a, b) => a.d - b.d).slice(0, 10);
  if (!stations.length) throw coded('No airport weather reports within about 200 nautical miles.', 'none');
  const now = Date.now();
  // For each airport: the copied Aviation Weather Center report, or the weather service's if that is newer
  // or the copy is missing or more than 20 minutes old.
  const got = await pool(stations, 5, async (st) => {
    let rep = copy.get(st.id) || null;
    if (!rep || now - rep.t > 20 * 60e3) { const n = await nwsLatest(st.id); if (n && (!rep || n.t > rep.t)) rep = n; }
    if (!rep || now - rep.t > 3 * 3600e3) return null;
    const m = decodeMetar(rep.raw), t = rep.t, raw = rep.raw;
    if (m.wspd == null && m.visib == null && !m.clouds.length && !m.clear) return null; // temperature-only reports
    const ceil = m.clouds.filter((c) => /^(BKN|OVC|OVX)$/.test(c.cover) && typeof c.base === 'number').map((c) => c.base);
    const ceilingFt = ceil.length ? Math.min.apply(null, ceil) : null;
    return {
      id: st.id, name: st.name,
      distNm: Math.round(st.d * 10) / 10, dir: compass(lat, lon, st.lat, st.lon),
      obsTime: new Date(t).toISOString(), ageMin: Math.max(0, Math.round((now - t) / 60000)),
      raw: raw, cat: flightCat(ceilingFt, m.visib),
      tempC: m.temp, dewC: m.dewp, wdir: m.wdir, wspd: m.wspd, wgst: m.wgst,
      vis: m.visib, altimInHg: m.altimInHg, clouds: m.clouds, ceilingFt: ceilingFt, wx: m.wx.join(' ')
    };
  });
  const list = got.filter(Boolean).sort((a, b) => a.distNm - b.distNm).slice(0, 4);
  if (!list.length) throw coded('No airport weather reports near this place right now.', 'none');
  return list;
}

async function conditions(lat, lon) {
  const p = checkLatLon(lat, lon); lat = p.lat; lon = p.lon;
  const la = lat.toFixed(4), lo = lon.toFixed(4);
  let pt;
  try { pt = JSON.parse(await fetchText('https://api.weather.gov/points/' + la + ',' + lo, { ttl: 3600e3, headers: NWS_HEAD })).properties; }
  catch (e) {
    if (e.status === 404) throw coded('The National Weather Service covers only the United States and its territories.', 'outside_us');
    throw e;
  }
  const rel = (pt.relativeLocation && pt.relativeLocation.properties) || {};
  const [fc, hr, al, mt] = await Promise.all([
    settle(fetchText(pt.forecast, { ttl: 600e3, headers: NWS_HEAD }).then((t) => JSON.parse(t).properties.periods.slice(0, 14).map((x) => ({
      name: x.name, start: x.startTime, day: !!x.isDaytime, temp: x.temperature, unit: x.temperatureUnit, wind: x.windSpeed, windDir: x.windDirection,
      short: x.shortForecast, detail: x.detailedForecast, pop: x.probabilityOfPrecipitation ? x.probabilityOfPrecipitation.value : null
    })))),
    settle(Promise.all([
      fetchText(pt.forecastHourly, { ttl: 600e3, headers: NWS_HEAD }),
      pt.forecastGridData ? fetchText(pt.forecastGridData, { ttl: 600e3, headers: NWS_HEAD }).then(gridLookup, () => null) : Promise.resolve(null)
    ]).then((r) => JSON.parse(r[0]).properties.periods.slice(0, 168).map((x) => ({
      start: x.startTime, temp: x.temperature, unit: x.temperatureUnit, wind: x.windSpeed, windMph: mphOf(x.windSpeed),
      gustMph: r[1] ? r[1]('gust', Date.parse(x.startTime)) : null, sky: r[1] ? r[1]('sky', Date.parse(x.startTime)) : null,
      dew: r[1] ? r[1]('dew', Date.parse(x.startTime)) : (x.dewpoint && typeof x.dewpoint.value === 'number' ? Math.round(x.dewpoint.value * 9 / 5 + 32) : null),
      windDir: x.windDirection, short: x.shortForecast,
      pop: x.probabilityOfPrecipitation ? x.probabilityOfPrecipitation.value : null,
      rh: x.relativeHumidity ? x.relativeHumidity.value : null
    })))),
    settle(fetchText('https://api.weather.gov/alerts/active?point=' + la + ',' + lo, { ttl: 120e3, headers: NWS_HEAD }).then((t) => JSON.parse(t).features.map((f) => ({
      id: f.properties.id, event: f.properties.event, severity: f.properties.severity || 'Unknown', urgency: f.properties.urgency || '',
      headline: f.properties.headline || '', description: String(f.properties.description || '').slice(0, 900), instruction: String(f.properties.instruction || '').slice(0, 400),
      effective: f.properties.effective || null, ends: f.properties.ends || f.properties.expires || null, area: f.properties.areaDesc || ''
    })).sort((a, b) => (SEV[a.severity] == null ? 4 : SEV[a.severity]) - (SEV[b.severity] == null ? 4 : SEV[b.severity])))),
    settle(WEB ? metarsNws(lat, lon) : metars(lat, lon))
  ]);
  return {
    asOf: new Date().toISOString(),
    location: { lat, lon, city: rel.city || '', state: rel.state || '', tz: pt.timeZone || '', office: pt.gridId || '' },
    forecast: fc, hourly: hr, alerts: al, metar: mt
  };
}

/* ---------- airspace: temporary flight restrictions ---------- */
function all(xml, tag) {
  const out = [], re = new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>', 'g');
  let m;
  while ((m = re.exec(xml))) out.push(m[1].trim());
  return out;
}
function first(xml, tag) { const a = all(xml, tag); return a.length ? a[0] : ''; }
function coord(s) {
  const m = /^(\d+(?:\.\d+)?)([NSEW])$/.exec(String(s || '').trim());
  if (!m) return null;
  const v = parseFloat(m[1]);
  return (m[2] === 'S' || m[2] === 'W') ? -v : v;
}
function parseTfr(xml) {
  xml = String(xml || '').replace(/^﻿/, '');
  const eff = all(xml, 'dateEffective'), exp = all(xml, 'dateExpire');
  const windows = [], seen = {};
  for (let i = 0; i < Math.max(eff.length, exp.length); i++) {
    const s = eff[i] ? Date.parse(eff[i] + 'Z') : NaN, e = exp[i] ? Date.parse(exp[i] + 'Z') : NaN;
    const k = s + '|' + e;
    if (!seen[k] && (isFinite(s) || isFinite(e))) { seen[k] = 1; windows.push({ start: isFinite(s) ? s : null, end: isFinite(e) ? e : null }); }
  }
  const areas = [];
  const vertices = (blk) => {
    const pts = [];
    blk.split('<Avx>').slice(1).forEach((a) => {
      const la = coord(first(a, 'geoLat')), lo = coord(first(a, 'geoLong'));
      if (la != null && lo != null) pts.push([la, lo]);
    });
    return pts;
  };
  // Each piece is either added to the restriction (BASE) or cut out of it (SUBTR).
  const ops = {};
  xml.split('<Aac>').slice(1).forEach((b) => {
    b = b.split('</Aac>')[0];
    const child = first(first(b, 'AseUidChi'), 'codeId');
    if (child) ops[child] = first(b, 'codeOpr').toUpperCase();
  });
  all(xml, 'abdMergedArea').forEach((blk) => {
    const pts = vertices(blk);
    const id = first(first(first(blk, 'AbdUid'), 'AseUid'), 'codeId');
    if (pts.length >= 3) areas.push({ kind: 'poly', pts, sub: /SUB/.test(ops[id] || '') });
  });
  if (!areas.length) {
    // Older style: a circle given as a centre and a radius, or a plain outline.
    xml.split('<Abd>').slice(1).forEach((blk) => {
      blk = blk.split('</Abd>')[0];
      const cLa = coord(first(blk, 'geoLatArc')), cLo = coord(first(blk, 'geoLongArc'));
      const r = parseFloat(first(blk, 'valRadiusArc'));
      const uom = first(blk, 'uomRadiusArc').toUpperCase();
      const pts = vertices(blk);
      if (cLa != null && cLo != null && r > 0) {
        const f = uom === 'SM' ? 0.868976 : uom === 'FT' ? 1 / 6076.12 : uom === 'KM' ? 0.539957 : uom === 'M' ? 0.000539957 : 1;
        areas.push({ kind: 'circle', lat: cLa, lon: cLo, radiusNm: r * f, sub: false });
      } else if (pts.length >= 3) areas.push({ kind: 'poly', pts, sub: false });
    });
  }
  // Heights come in feet or as a flight level (FL180 is 18,000 ft); the unit sits next to each value.
  const feet = (vals, uoms) => all(xml, vals).map((v, i) => {
    const n = Number(v), u = String(all(xml, uoms)[i] || 'FT').trim().toUpperCase();
    return !isFinite(n) ? NaN : u === 'FL' ? n * 100 : u === 'M' ? Math.round(n * 3.28084) : n;
  }).filter((n) => isFinite(n));
  const lows = feet('valDistVerLower', 'uomDistVerLower');
  const highs = feet('valDistVerUpper', 'uomDistVerUpper');
  const text = first(xml, 'txtDescrUSNS');
  const sched = /\b(?:DLY|DAILY)\s+\d{4}-\d{4}\b/i.exec(text);
  return {
    windows, areas, text, schedule: sched ? sched[0] : '',
    lowFt: lows.length ? Math.min.apply(null, lows) : null, highFt: highs.length ? Math.max.apply(null, highs) : null
  };
}
// Whether the point is inside one piece, and how far it is from that piece's edge (nautical miles).
function piece(a, lat, lon) {
  if (a.kind === 'circle') {
    const d = distNm(lat, lon, a.lat, a.lon);
    return { inside: d <= a.radiusNm, edge: Math.abs(d - a.radiusNm) };
  }
  const pr = a.pts.map((p) => project(lat, lon, p[0], p[1]));
  let edge = Infinity;
  for (let i = 0; i < pr.length; i++) {
    const j = (i + 1) % pr.length;
    edge = Math.min(edge, segDist(0, 0, pr[i][0], pr[i][1], pr[j][0], pr[j][1]));
  }
  return { inside: inPoly(0, 0, pr), edge: edge };
}
function measure(areas, lat, lon) {
  const base = areas.filter((a) => !a.sub).map((a) => piece(a, lat, lon));
  const cuts = areas.filter((a) => a.sub).map((a) => piece(a, lat, lon));
  const inBase = base.some((p) => p.inside), inCut = cuts.some((p) => p.inside);
  if (inBase && !inCut) return { inside: true, distNm: 0 };
  // Outside the restriction: the nearest restricted air starts at the outer edge, or at the edge of a cut-out the point sits in.
  const edges = (inBase && inCut ? cuts.filter((p) => p.inside) : base).map((p) => p.edge);
  const best = edges.length ? Math.min.apply(null, edges) : Infinity;
  return { inside: false, distNm: isFinite(best) ? best : null };
}
async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

const NEAR_NM = 150;
// The FAA list and every restriction's detail file. The desktop app reads them directly; a scheduled job
// reads them the same way to publish the copy the phone web app uses.
async function tfrList() {
  const list = parseJson(await fetchText('https://tfr.faa.gov/tfrapi/getTfrList', { ttl: 180e3 }));
  if (!Array.isArray(list)) throw coded('The FAA list came back in a format I do not recognise.', 'format');
  return list;
}
async function tfrDetails(list) {
  return pool(list, 6, async (t) => {
    try {
      if (!/^\d{1,2}\/\d{1,5}$/.test(String(t.notam_id))) throw new Error('id');
      const xml = await fetchText('https://tfr.faa.gov/download/detail_' + t.notam_id.replace('/', '_') + '.xml', { ttl: 1800e3, tries: 2 });
      return { t, d: parseTfr(xml) };
    } catch (e) { return { t, d: null }; }
  });
}
async function airspace(lat, lon, state) {
  const p = checkLatLon(lat, lon); lat = p.lat; lon = p.lon;
  state = String(state || '').toUpperCase().slice(0, 3);
  if (!state) {
    // The page does not know the state, so ask the weather service where this point is (the answer is cached for an hour).
    try {
      const pt = JSON.parse(await fetchText('https://api.weather.gov/points/' + lat.toFixed(4) + ',' + lon.toFixed(4), { ttl: 3600e3, headers: NWS_HEAD, tries: 2 })).properties;
      state = String(((pt.relativeLocation || {}).properties || {}).state || '').toUpperCase();
    } catch (e) { /* outside the US, or the service is busy: restrictions are then judged by distance only */ }
  }
  const now = Date.now();
  let failed = 0, noOutline = 0, list, detailed, listAsOf = null;
  if (WEB) {
    const j = JSON.parse(await fetchText(RELAY_URL + '?m=' + Math.floor(now / 60000), { ttl: 60e3, tries: 2, noStore: true }));
    if (!j || !Array.isArray(j.list)) throw coded('The restriction list copy is in a format I do not recognise.', 'format');
    listAsOf = j.asOf || null;
    detailed = j.list.filter((x) => x && x.t);
    list = detailed.map((x) => x.t);
    failed = detailed.filter((x) => !x.d).length;
  } else {
    list = await tfrList();
    detailed = await tfrDetails(list);
    failed = detailed.filter((x) => !x.d).length;
  }
  const items = [];
  detailed.forEach(({ t, d }) => {
    const title = String(t.description || '').replace(/^\s+/, '').split(/,\s*(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/)[0];
    const base = { id: t.notam_id, type: t.type || '', state: t.state || '', title: title, listing: String(t.description || '').trim(), modified: t.mod_date || '' };
    if (!d) {
      if (state && t.state === state) items.push(Object.assign(base, { status: 'unknown', inside: false, distNm: null, windows: [], text: '', schedule: '', lowFt: null, highFt: null, noDetail: true }));
      return;
    }
    if (!d.areas.length) noOutline++;
    const wins = d.windows;
    let status = 'in_effect';
    if (wins.length) {
      const live = wins.some((w) => (w.start == null || w.start <= now) && (w.end == null || w.end >= now));
      const future = wins.some((w) => w.start != null && w.start > now);
      status = live ? 'in_effect' : future ? 'upcoming' : 'expired';
    }
    if (status === 'expired') return;
    const m = d.areas.length ? measure(d.areas, lat, lon) : { inside: false, distNm: null };
    const near = m.inside || (m.distNm != null && m.distNm <= NEAR_NM) || (m.distNm == null && state && t.state === state);
    if (!near) return;
    items.push(Object.assign(base, {
      status, inside: m.inside, distNm: m.distNm == null ? null : Math.round(m.distNm * 10) / 10,
      windows: wins.map((w) => ({ start: w.start == null ? null : new Date(w.start).toISOString(), end: w.end == null ? null : new Date(w.end).toISOString() })),
      text: d.text.slice(0, 1200), schedule: d.schedule, lowFt: d.lowFt, highFt: d.highFt, noGeometry: !d.areas.length
    }));
  });
  items.sort((a, b) => (b.inside - a.inside) || ((a.distNm == null ? 9e9 : a.distNm) - (b.distNm == null ? 9e9 : b.distNm)));
  return { asOf: new Date().toISOString(), listAsOf: listAsOf, state: state, total: list.length, checked: list.length - failed, failed: failed, noOutline: noOutline, radiusNm: NEAR_NM, items: items };
}

module.exports = { search, suggest, conditions, airspace, tfrList, tfrDetails, _t: { parseTfr, measure, parseLatLon, distNm, decodeMetar, flightCat } };

window.FOHAir = module.exports;
})();
