import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import Database from 'better-sqlite3';
import { calculateFare } from './src/fare-engine.js';
import { distanceKm, searchJourneys } from './src/network-planner.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(root, 'data');
const uploadDir = path.join(root, 'uploads');
const dbFile = path.join(dataDir, 'fares.json');
const mapboxConfigFile = path.join(dataDir, 'mapbox.json');
const velaPoiFile = path.join(dataDir, 'philippines-poi.db');
const port = Number(process.env.PORT || 3000);
const capacitorOrigins = new Set(['https://localhost', 'http://localhost', 'capacitor://localhost']);
const adminToken = process.env.ADMIN_TOKEN || '';
const adminUsername = process.env.ADMIN_USERNAME || 'wer2go';
const adminPassword = process.env.ADMIN_PASSWORD || randomBytes(24).toString('base64url');
let mapboxToken = process.env.MAPBOX_ACCESS_TOKEN || process.env.MAPBOX_PUBLIC_TOKEN || '';
let velaPoiDb = null;
const velaPoiStatements = new Map();
let lastRoutePathAt = 0;
await fs.mkdir(dataDir, { recursive: true });
await fs.mkdir(uploadDir, { recursive: true });
try {
  const savedMapboxConfig = JSON.parse(await fs.readFile(mapboxConfigFile, 'utf8'));
  if (typeof savedMapboxConfig.accessToken === 'string') mapboxToken = savedMapboxConfig.accessToken;
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
try {
  await fs.access(velaPoiFile);
  velaPoiDb = new Database(velaPoiFile, { readonly: true, fileMustExist: true });
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  console.warn('Vela Philippines POI data is not installed; local place search is unavailable.');
}

async function load() {
  try { return JSON.parse(await fs.readFile(dbFile, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return { documents: [], rules: [], audit: [] }; throw e; }
}
let db = await load();
const defaultFareRules = [
  { id: 'ltfrb-traditional-puj-2026-03-19', sourceType: 'official-guide', sourceStatus: 'officially-sourced', vehicleCategory: 'traditional-jeepney', geographicArea: 'Philippines', fareType: 'distance', minimumFare: 14, succeedingDistanceRate: 2, bandDistanceKm: 4, discountRules: { student: { percent: 20 }, senior: { percent: 20 }, pwd: { percent: 20 } }, roundingMethod: 'nearest-quarter-peso', effectiveFrom: '2026-03-19', effectiveTo: null, verificationStatus: 'published', sourceReference: 'User-provided RadarPH New Fare Matrix image — LTFRB rates effective March 19, 2026' },
  { id: 'ltfrb-modern-puj-2026-03-19', sourceType: 'official-guide', sourceStatus: 'officially-sourced', vehicleCategory: 'modernized-jeepney', geographicArea: 'Philippines', fareType: 'distance', minimumFare: 17, succeedingDistanceRate: 2.4, bandDistanceKm: 4, discountRules: { student: { percent: 20 }, senior: { percent: 20 }, pwd: { percent: 20 } }, roundingMethod: 'nearest-quarter-peso', effectiveFrom: '2026-03-19', effectiveTo: null, verificationStatus: 'published', sourceReference: 'User-provided RadarPH New Fare Matrix image — LTFRB rates effective March 19, 2026' },
  { id: 'ltfrb-city-bus-ordinary-2026-03-19', sourceType: 'official-guide', sourceStatus: 'officially-sourced', vehicleCategory: 'city-bus', geographicArea: 'Philippines', fareType: 'distance', minimumFare: 15, succeedingDistanceRate: 2.49, bandDistanceKm: 4, discountRules: { student: { percent: 20 }, senior: { percent: 20 }, pwd: { percent: 20 } }, roundingMethod: 'nearest-quarter-peso', effectiveFrom: '2026-03-19', effectiveTo: null, verificationStatus: 'published', sourceReference: 'User-provided RadarPH New Fare Matrix image — ordinary city bus rates effective March 19, 2026' }
  ,{ id: 'angeles-tricycle-matrix-2024', sourceType: 'local-verified', sourceStatus: 'locally-verified', vehicleCategory: 'tricycle', geographicArea: 'Philippines', fareType: 'banded', fareBands: [{ upToKm: 0.8, fare: 35 }, { upToKm: 1.2, fare: 50 }, { upToKm: 1.5, fare: 50 }, { upToKm: 2, fare: 50 }, { upToKm: 2.1, fare: 65 }, { upToKm: 2.3, fare: 65 }, { upToKm: 2.9, fare: 65 }, { upToKm: 3.2, fare: 80 }, { upToKm: 3.6, fare: 80 }, { upToKm: 3.8, fare: 80 }, { upToKm: 4.8, fare: 95 }, { upToKm: 5.3, fare: 110 }, { upToKm: 6, fare: 125 }, { upToKm: 7.1, fare: 140 }], discountRules: { student: { percent: 20 }, senior: { percent: 20 }, pwd: { percent: 20 }, soloParent: { percent: 20 } }, roundingMethod: 'nearest-peso', effectiveFrom: '2024-01-01', effectiveTo: null, verificationStatus: 'published', sourceReference: 'User-provided Angeles City New Approved Tricycle Fare Matrix, Ordinance No. 723, S-2024; applied app-wide as requested.' }
];
let fareRulesSeeded = false;
for (const rule of defaultFareRules) {
  if (db.rules.some(existing => existing.id === rule.id)) continue;
  db.rules.push(rule); fareRulesSeeded = true;
}
if (fareRulesSeeded) await save();
const networkFile=path.join(dataDir,'network.json');
let network;
try { network=JSON.parse(await fs.readFile(networkFile,'utf8')); }
catch(e) { if(e.code!=='ENOENT') throw e; network={terminals:[],routes:[],imports:[]}; }
async function save() { await fs.writeFile(dbFile, JSON.stringify(db, null, 2)); }
async function saveNetwork() { await fs.writeFile(networkFile,JSON.stringify(network,null,2)); }
let networkWasMigrated=false;
for(const route of network.routes||[]){
  if(route.status!=='draft'||route.endStop||route.terminalIds?.length!==2||route.segments?.length!==1)continue;
  const end=network.terminals.find(t=>t.id===route.terminalIds[1]);if(!end)continue;
  route.endStop={id:end.id,name:end.name,lat:Number(end.lat),lon:Number(end.lon)};route.terminalIds=[route.terminalIds[0]];networkWasMigrated=true;
}
for(const terminal of network.terminals||[])if('destinationPolicy'in terminal){delete terminal.destinationPolicy;networkWasMigrated=true}
for(const terminal of network.terminals||[]){
  if(Array.isArray(terminal.serviceRoutes))continue;
  terminal.serviceRoutes=[];
  if(terminal.serviceEndStop&&Array.isArray(terminal.serviceSegments)&&terminal.serviceSegments.length){
    terminal.serviceRoutes.push({id:randomUUID(),endStop:terminal.serviceEndStop,segments:terminal.serviceSegments,allowDropOff:false});
  }
  networkWasMigrated=true;
}
for(const route of network.routes||[])if('destinationPolicy'in route){delete route.destinationPolicy;networkWasMigrated=true}
if(networkWasMigrated){const used=new Set((network.routes||[]).flatMap(route=>route.terminalIds||[]));network.terminals=network.terminals.filter(terminal=>used.has(terminal.id)||terminal.verificationStatus==='verified');await saveNetwork()}
function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
function applyApiCors(req, res) {
  const origin = req.headers.origin;
  if (!capacitorOrigins.has(origin)) return false;
  res.setHeader('access-control-allow-origin', origin);
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  res.setHeader('access-control-allow-headers', 'Content-Type');
  res.setHeader('access-control-max-age', '86400');
  res.setHeader('vary', 'Origin');
  return true;
}
function validLastTripTime(value) {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}
async function findDropOffTargets(destination) {
  const targets={};
  const points=[];
  for(const terminal of network.terminals||[]){
    if(terminal.verificationStatus!=='verified'||terminal.vehicleMode==='tricycle')continue;
    const routes=Array.isArray(terminal.serviceRoutes)?terminal.serviceRoutes:[];
    for(const route of routes){
      if(route.allowDropOff!==true)continue;
      const geometry=route.segments?.[0]?.geometry;
      if(!Array.isArray(geometry)||geometry.length<2)continue;
      const step=Math.max(1,Math.ceil(geometry.length/40));
      for(let index=0;index<geometry.length;index+=step){
        const point=geometry[index];if(Array.isArray(point)&&point.length>=2)points.push({id:`terminal-service:${terminal.id}:${route.id}`,index,lon:Number(point[0]),lat:Number(point[1])});
      }
      const last=geometry[geometry.length-1];if(Array.isArray(last)&&last.length>=2&&points.at(-1)?.id===`terminal-service:${terminal.id}:${route.id}`)points.push({id:`terminal-service:${terminal.id}:${route.id}`,index:geometry.length-1,lon:Number(last[0]),lat:Number(last[1])});
    }
  }
  if(!points.length)return targets;
  const coordinates=[`${destination.lon},${destination.lat}`,...points.map(point=>`${point.lon},${point.lat}`)].join(';');
  try{
    const response=await fetch(`https://router.project-osrm.org/table/v1/driving/${coordinates}?sources=0&annotations=distance`,{headers:{'User-Agent':'Wer2Go drop-off matcher'}});
    if(!response.ok)return targets;
    const payload=await response.json();const distances=payload.distances?.[0];
    if(!Array.isArray(distances))return targets;
    const best={};
    points.forEach((point,index)=>{const distanceKm=Number(distances[index+1])/1000;if(!Number.isFinite(distanceKm)||distanceKm>5)return;const current=best[point.id];if(!current||distanceKm<current.lastMileDistanceKm)best[point.id]={...point,lastMileDistanceKm:distanceKm}});
    for(const [id,point] of Object.entries(best)){
      const terminalId=id.split(':')[1],routeId=id.split(':').slice(2).join(':');const terminal=network.terminals.find(item=>item.id===terminalId);const route=terminal?.serviceRoutes?.find(item=>item.id===routeId);const geometry=route?.segments?.[0]?.geometry;if(!geometry)continue;
      const projected=geometry.reduce((best,current,index)=>{const candidate={lat:Number(current[1]),lon:Number(current[0])};return !best||distanceKm(candidate,{lat:point.lat,lon:point.lon})<best.distanceKm?{...candidate,distanceKm:distanceKm(candidate,{lat:point.lat,lon:point.lon}),index}:best},null);
      if(projected){const totalGeometryKm=geometry.slice(1).reduce((sum,current,index)=>sum+distanceKm({lat:Number(geometry[index][1]),lon:Number(geometry[index][0])},{lat:Number(current[1]),lon:Number(current[0])}),0);const distanceAlongKm=geometry.slice(1,projected.index+1).reduce((sum,current,index)=>sum+distanceKm({lat:Number(geometry[index][1]),lon:Number(geometry[index][0])},{lat:Number(current[1]),lon:Number(current[0])}),0);targets[id]={...projected,t:0,totalGeometryKm,distanceAlongKm,projected:{lat:projected.lat,lon:projected.lon},lastMileDistanceKm:point.lastMileDistanceKm}}
    }
  }catch(error){console.warn('Drop-off road matching unavailable:',error.message)}
  return targets;
}
function mapboxUrl(endpoint, params) {
  const url = new URL(`https://api.mapbox.com/search/searchbox/v1/${endpoint}`);
  for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, String(value));
  url.searchParams.set('access_token', mapboxToken);
  return url;
}
async function requestMapbox(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Mapbox place provider returned ${response.status}.`);
  return response.json();
}
function searchVelaPlaces(query, lat, lon, locality) {
  if (!velaPoiDb) return [];
  const genericTerms = new Set(['cafe', 'cafes', 'café', 'coffee', 'restaurant', 'restaurants', 'food', 'shop', 'store', 'mall', 'hotel', 'school', 'hospital', 'city', 'angeles', 'pampanga', 'philippines']);
  const localityTerms = new Set((locality || '').toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u));
  const queryTokens = query.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(term => term.length >= 2);
  const queryTerms = queryTokens.filter(term => !genericTerms.has(term) && !localityTerms.has(term)).slice(0, 8);
  const terms = queryTerms.length ? queryTerms : queryTokens.filter(term => !localityTerms.has(term) && !['angeles', 'pampanga', 'philippines', 'city'].includes(term)).slice(0, 8);
  if (!terms.length) return [];
  let statement = velaPoiStatements.get(terms.length);
  if (!statement) {
    const matches = terms.map(() => '(name LIKE ? COLLATE NOCASE OR category LIKE ? COLLATE NOCASE)').join(' AND ');
    statement = velaPoiDb.prepare(`SELECT id, name, lat, lng, category, address FROM poi WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ? AND ${matches} ORDER BY ((lat - ?) * (lat - ?) + (lng - ?) * (lng - ?) * ?) LIMIT 50`);
    velaPoiStatements.set(terms.length, statement);
  }
  const latitudeRadius = 0.25;
  const longitudeRadius = latitudeRadius / Math.max(Math.cos(lat * Math.PI / 180), 0.2);
  const params = [Math.max(-90, lat - latitudeRadius), Math.min(90, lat + latitudeRadius), Math.max(-180, lon - longitudeRadius), Math.min(180, lon + longitudeRadius)];
  for (const term of terms) params.push(`%${term}%`, `%${term}%`);
  const longitudeScale = Math.cos(lat * Math.PI / 180);
  params.push(lat, lat, lon, lon, longitudeScale * longitudeScale);
  const normalizedQuery = query.toLocaleLowerCase();
  return statement.all(...params)
    .map(place => ({
      source: 'openstreetmap',
      placeId: place.id,
      name: place.name,
      displayName: [place.address, place.category].filter(Boolean).join(' · ') || 'OpenStreetMap place',
      lat: place.lat,
      lon: place.lng,
      locality: null,
      distance: distanceKm({ lat, lon }, { lat: place.lat, lon: place.lng }) * 1000,
      type: place.category || 'place'
    }))
    .sort((a, b) => Number(!a.name.toLocaleLowerCase().startsWith(normalizedQuery)) - Number(!b.name.toLocaleLowerCase().startsWith(normalizedQuery)) || a.distance - b.distance)
    .slice(0, 10);
}
function record(action, id, details = {}) { db.audit.push({ id: randomUUID(), action, recordId: id, at: new Date().toISOString(), ...details }); }
function browserAdminAuthorized(req) {
  const authorization = req.headers.authorization || '';
  if (!authorization.startsWith('Basic ')) return false;
  const credentials = Buffer.from(authorization.slice(6), 'base64').toString('utf8');
  const separator = credentials.indexOf(':');
  if (separator < 0 || credentials.slice(0, separator) !== adminUsername) return false;
  const supplied = Buffer.from(credentials.slice(separator + 1));
  const expected = Buffer.from(adminPassword);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
function requireBrowserAdmin(req, res) {
  if (browserAdminAuthorized(req)) return true;
  res.writeHead(401, {
    'www-authenticate': 'Basic realm="Wer2Go Admin", charset="UTF-8"',
    'cache-control': 'no-store'
  });
  res.end('Administrator authentication required.');
  return false;
}
function admin(req, res) {
  const bearerAuthorized = adminToken && req.headers.authorization === `Bearer ${adminToken}`;
  if (!bearerAuthorized && !browserAdminAuthorized(req)) { json(res, 401, { error: 'Administrator authorization required.' }); return false; }
  return true;
}
async function body(req, limit = 25 * 1024 * 1024) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > limit) throw new Error('Request exceeds upload limit.'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
function textFromPdf(pdf) {
  let src = pdf.toString('latin1');
  // Decode Flate-compressed streams when possible; retain raw text streams for scanned or unsupported PDFs.
  const streamRx = /<<(.*?)>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m; const streams = [];
  while ((m = streamRx.exec(src))) {
    let s = m[2];
    try { if (/\/FlateDecode/.test(m[1])) s = inflateSync(Buffer.from(s, 'latin1')).toString('latin1'); } catch { continue; }
    streams.push(s);
  }
  const content = streams.length ? streams.join('\n') : src;
  const unescape = value => value.replace(/\\([nrtbf()\\])/g, (_, c) => ({ n:'\n', r:'\r', t:'\t', b:'\b', f:'\f' }[c] ?? c)).replace(/\\([0-7]{1,3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
  const parts = [];
  for (const block of content.matchAll(/\[((?:.|\r|\n)*?)\]\s*TJ/g)) {
    for (const t of block[1].matchAll(/\(((?:\\.|[^)])*)\)/g)) parts.push(unescape(t[1]));
    parts.push(' ');
  }
  for (const t of content.matchAll(/\(((?:\\.|[^)])*)\)\s*Tj/g)) parts.push(unescape(t[1]), ' ');
  return parts.join('').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/\s+/g, ' ').trim();
}
function suggestFareRows(text) {
  // Candidate values only. Admin must supply context and validate each rate.
  const candidates = [];
  for (const m of text.matchAll(/(?:₱|P\s*)(\d+(?:\.\d{1,2})?)\s*(?:\/\s*(?:km|kilometer|kilometre)|per\s+(?:km|kilometer|kilometre))/gi)) candidates.push({ kind: 'distance-rate', amount: Number(m[1]), unit: 'PHP/km', excerpt: m[0] });
  for (const m of text.matchAll(/(?:minimum\s+fare|base\s+fare)[^₱P\d]{0,20}(?:₱|P\s*)(\d+(?:\.\d{1,2})?)/gi)) candidates.push({ kind: 'minimum-fare', amount: Number(m[1]), unit: 'PHP', excerpt: m[0] });
  return candidates;
}
function multipart(buffer, boundary) {
  const marker = Buffer.from(`--${boundary}`); const fields = {}; let cursor = 0;
  while (true) {
    const start = buffer.indexOf(marker, cursor); if (start < 0) break;
    const headStart = start + marker.length + 2; const headEnd = buffer.indexOf(Buffer.from('\r\n\r\n'), headStart); if (headEnd < 0) break;
    const end = buffer.indexOf(marker, headEnd + 4); if (end < 0) break;
    const headers = buffer.subarray(headStart, headEnd).toString(); const content = buffer.subarray(headEnd + 4, end - 2);
    const name = headers.match(/name="([^"]+)"/)?.[1]; const filename = headers.match(/filename="([^"]*)"/)?.[1];
    if (name) fields[name] = filename ? { filename, content, type: headers.match(/Content-Type:\s*([^\r\n]+)/i)?.[1] || '' } : content.toString();
    cursor = end;
  }
  return fields;
}
function statusFor(record) {
  if (record.verificationStatus !== 'published') return record.verificationStatus || 'draft';
  if (record.effectiveTo && record.effectiveTo < new Date().toISOString().slice(0,10)) return 'expired';
  return 'published';
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const isApiRequest = url.pathname.startsWith('/api/');
    const corsAllowed = isApiRequest && applyApiCors(req, res);
    if (isApiRequest && req.method === 'OPTIONS') {
      res.writeHead(corsAllowed ? 204 : 403);
      res.end();
      return;
    }
    if (req.method === 'GET' && url.pathname === '/') {
      const html = await fs.readFile(path.join(root, 'public/index.html'));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html); return;
    }
    if (req.method === 'GET' && url.pathname === '/admin') {
      if (!requireBrowserAdmin(req, res)) return;
      const html = await fs.readFile(path.join(root, 'public/admin.html'));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(html); return;
    }
    if (req.method === 'GET' && url.pathname === '/fare-guide') {
      const html = await fs.readFile(path.join(root, 'public/fare-guide.html'));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html); return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/public/')) {
      const file = path.join(root, url.pathname);
      if (!file.startsWith(path.join(root, 'public'))) return json(res, 403, { error: 'Forbidden' });
      const ext = path.extname(file); const types = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' }; res.writeHead(200, { 'content-type': types[ext] || 'application/octet-stream' }); res.end(await fs.readFile(file)); return;
    }
    if (req.method === 'GET' && ['/src/network-planner.js','/src/fare-engine.js'].includes(url.pathname)) {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600' }); res.end(await fs.readFile(path.join(root, url.pathname.slice(1)))); return;
    }
    if (req.method === 'GET' && url.pathname === '/service-worker.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'service-worker-allowed': '/', 'cache-control': 'no-cache' }); res.end(await fs.readFile(path.join(root, 'public/service-worker.js'))); return;
    }
    if (req.method === 'GET' && url.pathname === '/api/mapbox/config') {
      if (!mapboxToken.startsWith('pk.')) return json(res, 503, { error: 'Set a public Mapbox token in Admin settings.' });
      return json(res, 200, { token: mapboxToken });
    }
    if (url.pathname === '/api/admin/mapbox-token') {
      if (!admin(req, res)) return;
      if (req.method === 'GET') return json(res, 200, { configured: mapboxToken.startsWith('pk.') });
      if (req.method === 'POST') {
        const input = JSON.parse((await body(req, 2_000)).toString());
        if (typeof input.token !== 'string') return json(res, 400, { error: 'Provide a public Mapbox token or an empty string to remove it.' });
        const token = input.token.trim();
        if (token && (!token.startsWith('pk.') || token.length > 512)) return json(res, 400, { error: 'Enter a valid public Mapbox token beginning with pk., or leave it blank to remove the token.' });
        mapboxToken = token;
        await fs.writeFile(mapboxConfigFile, JSON.stringify({ accessToken: mapboxToken }, null, 2), { mode: 0o600 });
        return json(res, 200, { configured: Boolean(mapboxToken) });
      }
      return json(res, 405, { error: 'Method not allowed.' });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/places/')) {
      const isSuggestionRequest = url.pathname === '/api/places/suggest';
      if (!mapboxToken.startsWith('pk.') && !isSuggestionRequest) return json(res, 503, { error: 'This place action requires a public Mapbox token in Admin settings.' });
      const sessionToken = url.searchParams.get('session_token') || '';
      if (!/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(sessionToken) && url.pathname !== '/api/places/reverse') return json(res, 400, { error: 'A valid search session is required.' });
      try {
        if (url.pathname === '/api/places/suggest') {
          if (!mapboxToken.startsWith('pk.') && !velaPoiDb) return json(res, 503, { error: 'Place search is unavailable. Configure a public Mapbox token or install the Philippines POI database.' });
          const query = (url.searchParams.get('q') || '').trim();
          if (query.length < 2 || query.length > 120) return json(res, 400, { error: 'Enter at least 2 characters (maximum 120).' });
          const lat = Number(url.searchParams.get('lat')); const lon = Number(url.searchParams.get('lon'));
          if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) return json(res, 400, { error: 'A valid map center is required.' });
          const locality = (url.searchParams.get('locality') || '').trim();
          if (locality.length > 100) return json(res, 400, { error: 'Locality must be 100 characters or fewer.' });
          const latitudeRadius = 0.25;
          const longitudeRadius = latitudeRadius / Math.max(Math.cos(lat * Math.PI / 180), 0.2);
          const localSuggestions = searchVelaPlaces(query, lat, lon, locality);
          let suggestions = [];
          let warning = null;
          if (mapboxToken.startsWith('pk.')) {
            const params = {
              q: query,
              session_token: sessionToken,
              language: 'en',
              limit: 10,
              country: 'PH',
              proximity: `${lon},${lat}`,
              near: locality ? `${locality}, Philippines` : undefined,
              bbox: `${Math.max(-180, lon - longitudeRadius)},${Math.max(-90, lat - latitudeRadius)},${Math.min(180, lon + longitudeRadius)},${Math.min(90, lat + latitudeRadius)}`
            };
            try {
              const payload = await requestMapbox(mapboxUrl('suggest', params));
              suggestions = (payload.suggestions || []).map(item => {
                const context = item.context || {};
                return { source: 'mapbox', mapboxId: item.mapbox_id, name: item.name, displayName: [item.address, item.place_formatted].filter(Boolean).join(', '), locality: context.place?.name || context.locality?.name || context.district?.name || null, distance: Number.isFinite(item.distance) ? item.distance : null, type: item.feature_type || 'place' };
              }).filter(item => item.mapboxId && item.name);
            } catch (error) {
              console.error('Mapbox place provider failed; returning local POI results:', error);
              warning = error.name === 'TimeoutError' ? 'Mapbox search timed out; showing local OpenStreetMap results only.' : 'Mapbox search is unavailable; showing local OpenStreetMap results only.';
            }
          }
          const genericTerms = new Set(['cafe', 'cafes', 'café', 'coffee', 'restaurant', 'restaurants', 'food', 'shop', 'store', 'mall', 'hotel', 'school', 'hospital']);
          const specificTerms = query.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(term => term.length >= 3 && !genericTerms.has(term));
          const relevantSuggestions = specificTerms.length
            ? suggestions.filter(item => {
              const searchable = `${item.name} ${item.displayName} ${item.locality || ''}`.toLocaleLowerCase();
              return specificTerms.some(term => searchable.includes(term));
            })
            : suggestions;
          return json(res, 200, { suggestions: [...relevantSuggestions, ...localSuggestions], warning });
        }
        if (url.pathname === '/api/places/retrieve') {
          const mapboxId = url.searchParams.get('mapbox_id') || '';
          if (mapboxId.length < 1 || mapboxId.length > 512) return json(res, 400, { error: 'A valid place selection is required.' });
          const payload = await requestMapbox(mapboxUrl(`retrieve/${encodeURIComponent(mapboxId)}`, { session_token: sessionToken }));
          const feature = payload.features?.[0]; const properties = feature?.properties || {}; const coordinates = feature?.geometry?.coordinates || [];
          const lon = Number(coordinates[0]); const lat = Number(coordinates[1]); const context = properties.context || {};
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) return json(res, 502, { error: 'Mapbox returned a place without valid coordinates.' });
          const name = properties.name || properties.name_preferred || 'Place';
          const locality = context.place?.name || context.locality?.name || context.district?.name || null;
          return json(res, 200, { place: { name, displayName: [properties.address, properties.place_formatted || properties.full_address].filter(Boolean).join(', ') || name, lat, lon, locality, type: properties.feature_type || 'place' } });
        }
        if (url.pathname === '/api/places/reverse') {
          const lat = Number(url.searchParams.get('lat')); const lon = Number(url.searchParams.get('lon'));
          if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) return json(res, 400, { error: 'Valid coordinates are required.' });
          const payload = await requestMapbox(mapboxUrl('reverse', { latitude: lat, longitude: lon, language: 'en', limit: 5, types: 'poi,address,block,street,neighborhood,locality,place,city,district' }));
          const features = payload.features || [];
          const rank = { poi: 0, address: 1, street: 2, block: 3, neighborhood: 4, locality: 5, place: 6, city: 6, district: 7 };
          const feature = [...features].sort((a, b) => (rank[a.properties?.feature_type] ?? 99) - (rank[b.properties?.feature_type] ?? 99))[0];
          const properties = feature?.properties || {}; const context = properties.context || {};
          const locality = context.place?.name || context.locality?.name || context.district?.name || null;
          const streetName = context.street?.name || context.address?.street_name || null;
          const featureType = properties.feature_type || null;
          const featureName = properties.name_preferred || properties.name || null;
          const broadFeature = ['neighborhood', 'locality', 'place', 'city', 'district', 'region', 'country'].includes(featureType);
          const name = featureType === 'address' ? (properties.address || featureName || streetName || locality) : featureType === 'street' ? (featureName || streetName || locality) : featureType === 'poi' ? (featureName || streetName || locality) : streetName || (broadFeature ? locality || featureName : featureName || locality);
          const displayName = properties.full_address || (streetName ? [streetName, locality || properties.place_formatted].filter(Boolean).join(', ') : null) || properties.address || [featureName || name, properties.place_formatted].filter(Boolean).join(', ') || name;
          return json(res, 200, { name, displayName, locality, type: properties.feature_type || null });
        }
        return json(res, 404, { error: 'Place search endpoint not found.' });
      } catch (error) {
        console.error('Mapbox place request failed:', error);
        return json(res, 502, { error: error.name === 'TimeoutError' ? 'Mapbox place search timed out. Try again.' : error.message || 'Mapbox place search failed. Try again.' });
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/admin/records') {
      if (!admin(req, res)) return;
      return json(res, 200, { documents: db.documents.map(d => ({ ...d, status: statusFor(d) })), rules: db.rules.map(d => ({ ...d, status: statusFor(d) })), audit: db.audit.slice(-100).reverse() });
    }
    const fileRoute = url.pathname.match(/^\/api\/admin\/documents\/([^/]+)\/file$/);
    if (req.method === 'GET' && fileRoute) {
      if (!admin(req, res)) return;
      const doc = db.documents.find(d => d.id === fileRoute[1]); if (!doc) return json(res, 404, { error: 'Document not found.' });
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="${path.basename(doc.filename).replace(/"/g,'')}"` });
      res.end(await fs.readFile(path.join(uploadDir, doc.storedFile))); return;
    }
    if (req.method === 'GET' && url.pathname === '/api/fares') {
      const rules = db.rules.filter(r => r.verificationStatus === 'published' && r.effectiveFrom <= new Date().toISOString().slice(0,10) && (!r.effectiveTo || r.effectiveTo >= new Date().toISOString().slice(0,10)));
      return json(res, 200, { rules: rules.map(r => ({ ...r, status: statusFor(r) })) });
    }
    if (req.method === 'GET' && url.pathname === '/api/network') {
      return json(res,200,{terminals:network.terminals.filter(t=>t.verificationStatus==='verified'),routes:network.routes.filter(r=>r.status==='published')});
    }
    if (req.method === 'POST' && url.pathname === '/api/journeys/search') {
      const input=JSON.parse((await body(req,5*1024*1024)).toString());
      input.dropOffTargets=await findDropOffTargets(input.destination);
      return json(res,200,searchJourneys(input,network,db.rules,{accessRadiusKm:1.5,maxRides:3}));
    }
    if (req.method === 'GET' && url.pathname === '/api/admin/network') {
      if(!admin(req,res)) return;
      return json(res,200,network);
    }
    if(req.method==='POST'&&url.pathname==='/api/admin/terminals'){
      if(!admin(req,res))return;const input=JSON.parse((await body(req)).toString());
      if(!input.name||!input.area||!['bus','jeepney','modernized-jeepney','tricycle','mixed'].includes(input.vehicleMode)||!Number.isFinite(input.lat)||!Number.isFinite(input.lon)||Math.abs(input.lat)>90||Math.abs(input.lon)>180)return json(res,400,{error:'Name, service area, supported transport type, and valid coordinates are required.'});
      if(input.lastTripTime&& !validLastTripTime(input.lastTripTime))return json(res,400,{error:'Last trip time must be a valid 24-hour time.'});
      if(input.resumeTripTime&& !validLastTripTime(input.resumeTripTime))return json(res,400,{error:'Resume trip time must be a valid 24-hour time.'});
      const isTricycle=input.vehicleMode==='tricycle',endStop=input.endStop,segment=input.segments?.[0];let serviceRoutes=[];
      if(!isTricycle){if(!endStop?.name||!Number.isFinite(endStop.lat)||!Number.isFinite(endStop.lon)||Math.abs(endStop.lat)>90||Math.abs(endStop.lon)>180||!segment||!Number.isFinite(segment.distanceKm)||segment.distanceKm<=0||!Array.isArray(segment.geometry)||segment.geometry.length<2)return json(res,400,{error:'Choose a named trip end point and find its road path before saving this terminal.'});if(distanceKm({lat:input.lat,lon:input.lon},{lat:endStop.lat,lon:endStop.lon})<0.01)return json(res,400,{error:'The terminal and trip end point must be different.'});const serviceEndStop={id:randomUUID(),name:String(endStop.name).trim(),lat:Number(endStop.lat),lon:Number(endStop.lon)};serviceRoutes=[{id:randomUUID(),endStop:serviceEndStop,segments:[segment],allowDropOff:input.allowDropOff!==false,vehicleMode:input.vehicleMode,vehicleCategory:input.vehicleCategory}]}
      const terminal={id:randomUUID(),name:String(input.name),vehicleMode:input.vehicleMode,area:String(input.area),lat:input.lat,lon:input.lon,...(input.lastTripTime?{lastTripTime:input.lastTripTime}:{}),...(input.resumeTripTime?{resumeTripTime:input.resumeTripTime}:{}),serviceRoutes,...(serviceRoutes.length?{serviceEndStop:serviceRoutes[0].endStop,serviceSegments:serviceRoutes[0].segments}:{}),verificationStatus:'verified',verifiedAt:new Date().toISOString(),sourceReference:String(input.sourceReference||''),createdAt:new Date().toISOString()};network.terminals.push(terminal);await saveNetwork();return json(res,201,terminal);
    }
    const terminalRoute=url.pathname.match(/^\/api\/admin\/terminals\/([^/]+)$/);
    if(req.method==='DELETE'&&terminalRoute){
      if(!admin(req,res))return;const terminal=network.terminals.find(t=>t.id===terminalRoute[1]);if(!terminal)return json(res,404,{error:'Terminal not found.'});
      if(network.routes.some(route=>route.terminalIds?.includes(terminal.id)))return json(res,409,{error:'Remove or update draft routes using this terminal first.'});
      network.terminals=network.terminals.filter(t=>t.id!==terminal.id);await saveNetwork();return json(res,200,{removed:true,id:terminal.id});
    }
    if(req.method==='PATCH'&&terminalRoute){
      if(!admin(req,res))return;const terminal=network.terminals.find(t=>t.id===terminalRoute[1]);if(!terminal)return json(res,404,{error:'Terminal not found.'});
      const input=JSON.parse((await body(req)).toString());for(const k of ['name','area','sourceReference'])if(k in input)terminal[k]=String(input[k]);if('vehicleMode'in input&&!input.serviceRoute)terminal.vehicleMode=String(input.vehicleMode);delete terminal.destinationPolicy;
      if('lastTripTime'in input){if(input.lastTripTime==='')delete terminal.lastTripTime;else if(!validLastTripTime(input.lastTripTime))return json(res,400,{error:'Last trip time must be a valid 24-hour time.'});else terminal.lastTripTime=input.lastTripTime}
      if('resumeTripTime'in input){if(input.resumeTripTime==='')delete terminal.resumeTripTime;else if(!validLastTripTime(input.resumeTripTime))return json(res,400,{error:'Resume trip time must be a valid 24-hour time.'});else terminal.resumeTripTime=input.resumeTripTime}
      if('lat'in input)terminal.lat=Number(input.lat);if('lon'in input)terminal.lon=Number(input.lon);
      if(input.clearServicePath){terminal.serviceRoutes=[];delete terminal.serviceEndStop;delete terminal.serviceSegments}
      else if(input.serviceRoute||'endStop'in input||'segments'in input){
        const routeInput=input.serviceRoute||{endStop:input.endStop,segments:input.segments,allowDropOff:input.allowDropOff};
        const endStop=routeInput.endStop,segment=routeInput.segments?.[0];
        if(!endStop?.name||!Number.isFinite(endStop.lat)||!Number.isFinite(endStop.lon)||Math.abs(endStop.lat)>90||Math.abs(endStop.lon)>180||!segment||!Number.isFinite(segment.distanceKm)||segment.distanceKm<=0||!Array.isArray(segment.geometry)||segment.geometry.length<2||segment.geometry.some(point=>!Array.isArray(point)||point.length<2||!Number.isFinite(point[0])||!Number.isFinite(point[1])))return json(res,400,{error:'Choose a named trip end point and find its road path before saving.'});
        if(distanceKm({lat:terminal.lat,lon:terminal.lon},{lat:endStop.lat,lon:endStop.lon})<0.01)return json(res,400,{error:'The terminal and trip end point must be different.'});
        if(!Array.isArray(terminal.serviceRoutes))terminal.serviceRoutes=terminal.serviceEndStop&&terminal.serviceSegments?.length?[{id:randomUUID(),endStop:terminal.serviceEndStop,segments:terminal.serviceSegments}]:[];
        const existing=routeInput.id?terminal.serviceRoutes.find(route=>route.id===routeInput.id):null;
        if(routeInput.id&&!existing)return json(res,404,{error:'Terminal route not found.'});
        if(routeInput.vehicleMode&&!['bus','jeepney','modernized-jeepney','tricycle','mixed'].includes(routeInput.vehicleMode))return json(res,400,{error:'Choose a supported transport type for this route.'});
        const serviceRoute={id:existing?.id||randomUUID(),endStop:{id:existing?.endStop?.id||randomUUID(),name:String(endStop.name).trim(),lat:Number(endStop.lat),lon:Number(endStop.lon)},segments:[segment],allowDropOff:routeInput.allowDropOff===true,...(routeInput.vehicleMode?{vehicleMode:String(routeInput.vehicleMode)}:{}),...(routeInput.vehicleCategory?{vehicleCategory:String(routeInput.vehicleCategory)}:{})};
        if(existing)Object.assign(existing,serviceRoute);else terminal.serviceRoutes.push(serviceRoute);
        terminal.serviceEndStop=terminal.serviceRoutes[0].endStop;terminal.serviceSegments=terminal.serviceRoutes[0].segments;
        terminal.verificationStatus='verified';terminal.verifiedAt=terminal.verifiedAt||new Date().toISOString();
      }
      if(input.verificationStatus==='verified'){if(!terminal.name||!['bus','jeepney','modernized-jeepney','tricycle','mixed'].includes(terminal.vehicleMode)||!terminal.area||!Number.isFinite(terminal.lat)||!Number.isFinite(terminal.lon))return json(res,409,{error:'Verify the terminal name, transport mode, area, coordinates.'});terminal.verificationStatus='verified';terminal.verifiedAt=new Date().toISOString()}
      await saveNetwork();return json(res,200,terminal);
    }
    if(req.method==='POST'&&url.pathname==='/api/admin/routes/preview-path'){
      if(!admin(req,res))return;const input=JSON.parse((await body(req,2*1024*1024)).toString());
      const validPoint=point=>point&&Number.isFinite(point.lat)&&Number.isFinite(point.lon)&&Math.abs(point.lat)<=90&&Math.abs(point.lon)<=180;
      if(!validPoint(input.start)||!validPoint(input.end))return json(res,400,{error:'Choose valid start and end points on the map.'});
      const viaPoints=input.viaPoints||[];if(!Array.isArray(viaPoints)||viaPoints.some(point=>!validPoint(point)))return json(res,400,{error:'Route points must have valid coordinates.'});
      const delay=Math.max(0,1100-(Date.now()-lastRoutePathAt));if(delay)await new Promise(resolve=>setTimeout(resolve,delay));lastRoutePathAt=Date.now();
      const coordinates=[input.start,...viaPoints,input.end].map(point=>`${point.lon},${point.lat}`).join(';');
      let response;try{response=await fetch(`https://router.project-osrm.org/route/v1/driving/${coordinates}?alternatives=false&steps=false&geometries=geojson&overview=full`,{headers:{'User-Agent':'Wer2Go route draft editor'}})}catch{return json(res,503,{error:'Road routing is temporarily unavailable. Try again in a moment.'})}
      if(!response.ok)return json(res,502,{error:`Road routing service returned ${response.status}.`});
      const payload=await response.json();const route=payload.code==='Ok'?payload.routes?.[0]:null;const geometry=route?.geometry?.coordinates;
      if(!Array.isArray(geometry)||geometry.length<2)return json(res,422,{error:'No drivable road route could be found between those points.'});
      return json(res,200,{geometry,distanceKm:Number((route.distance/1000).toFixed(3)),durationMinutes:Number((route.duration/60).toFixed(1)),source:'OSRM driving route suggestion'});
    }
    if(req.method==='POST'&&url.pathname==='/api/admin/routes'){
      if(!admin(req,res))return;const input=JSON.parse((await body(req,500_000)).toString());
      if(input.lastTripTime&& !validLastTripTime(input.lastTripTime))return json(res,400,{error:'Last trip time must be a valid 24-hour time.'});
      const hasInlineStops=Boolean(input.startStop&&input.endStop);
      if(!input.name||!input.vehicleCategory||(!hasInlineStops&&(!Array.isArray(input.terminalIds)||input.terminalIds.length<2))||!Array.isArray(input.segments))return json(res,400,{error:'A route needs a name, category, start and end stops, and a road path.'});
      if(!['bus','jeepney','modernized-jeepney','tricycle','mixed'].includes(input.vehicleMode))return json(res,400,{error:'Choose a supported transport type.'});
      if((input.vehicleMode==='tricycle')!==(input.vehicleCategory==='tricycle'))return json(res,400,{error:'Tricycle routes must use a tricycle fare category and locally verified LGU fare schedule.'});
      if(input.lastTripTime&&!validLastTripTime(input.lastTripTime))return json(res,400,{error:'Last trip time must be a valid 24-hour time.'});
      if(input.resumeTripTime&&!validLastTripTime(input.resumeTripTime))return json(res,400,{error:'Resume trip time must be a valid 24-hour time.'});
      const stopCount=hasInlineStops?2:input.terminalIds.length;
      if(input.segments.length!==stopCount-1)return json(res,400,{error:'Add one measured road segment between each pair of consecutive stops.'});
      const stopsForValidation=hasInlineStops?[input.startStop,input.endStop]:input.terminalIds.map(id=>network.terminals.find(terminal=>terminal.id===String(id)));
      if(stopsForValidation.some(stop=>!stop?.name||!Number.isFinite(Number(stop.lat))||!Number.isFinite(Number(stop.lon))||Math.abs(Number(stop.lat))>90||Math.abs(Number(stop.lon))>180))return json(res,400,{error:'Every route stop must have a name and valid map location.'});
      if(input.segments.some((segment,index)=>!Number.isFinite(segment.distanceKm)||segment.distanceKm<=0||!Array.isArray(segment.geometry)||segment.geometry.length<2||segment.geometry.some(point=>!Array.isArray(point)||point.length<2||!Number.isFinite(point[0])||!Number.isFinite(point[1])||Math.abs(point[1])>90||Math.abs(point[0])>180)||distanceKm({lat:Number(stopsForValidation[index].lat),lon:Number(stopsForValidation[index].lon)},{lat:segment.geometry[0][1],lon:segment.geometry[0][0]})>0.3||distanceKm({lat:Number(stopsForValidation[index+1].lat),lon:Number(stopsForValidation[index+1].lon)},{lat:segment.geometry.at(-1)[1],lon:segment.geometry.at(-1)[0]})>0.3))return json(res,400,{error:'Each road path must be valid and connect its mapped start and end stops.'});
      if(hasInlineStops){for(const [label,stop] of [['start',input.startStop],['end',input.endStop]])if(!stop.name||!Number.isFinite(stop.lat)||!Number.isFinite(stop.lon)||Math.abs(stop.lat)>90||Math.abs(stop.lon)>180)return json(res,400,{error:`Choose a valid map location and name for the ${label} stop.`});if(distanceKm({lat:input.startStop.lat,lon:input.startStop.lon},{lat:input.endStop.lat,lon:input.endStop.lon})<0.01)return json(res,400,{error:'The start and end locations must be different.'});}
      let terminalIds;
      if(hasInlineStops){
        const startStop=input.startStop,endStop=input.endStop;
        const existing=network.terminals.find(t=>t.name.toLocaleLowerCase()===String(startStop.name).trim().toLocaleLowerCase()&&t.vehicleMode===String(input.vehicleMode||'jeepney')&&distanceKm({lat:t.lat,lon:t.lon},{lat:startStop.lat,lon:startStop.lon})<0.01);
        const startTerminalId=existing?.id||randomUUID();
        if(!existing)network.terminals.push({id:startTerminalId,name:String(startStop.name).trim(),vehicleMode:String(input.vehicleMode||'jeepney'),area:String(input.geographicArea||'Pampanga'),lat:Number(startStop.lat),lon:Number(startStop.lon),...(input.lastTripTime?{lastTripTime:input.lastTripTime}:{}),...(input.resumeTripTime?{resumeTripTime:input.resumeTripTime}:{}),verificationStatus:'verified',verifiedAt:new Date().toISOString(),sourceReference:String(input.sourceReference||''),createdAt:new Date().toISOString()});
        else{if(input.lastTripTime)existing.lastTripTime=input.lastTripTime;if(input.resumeTripTime)existing.resumeTripTime=input.resumeTripTime}
        terminalIds=[startTerminalId];
        input.endStop={id:randomUUID(),name:String(endStop.name).trim(),lat:Number(endStop.lat),lon:Number(endStop.lon)};
      }else terminalIds=input.terminalIds.map(String);
      for(const id of terminalIds){const terminal=network.terminals.find(item=>item.id===id);if(terminal){terminal.verificationStatus='verified';terminal.verifiedAt=terminal.verifiedAt||new Date().toISOString()}}
      const route={id:randomUUID(),name:String(input.name),vehicleMode:String(input.vehicleMode||'jeepney'),vehicleCategory:String(input.vehicleCategory),geographicArea:String(input.geographicArea||'Philippines'),terminalIds,...(hasInlineStops?{endStop:input.endStop}:{}),segments:input.segments,allowDropOff:input.allowDropOff===true,sourceReference:String(input.sourceReference||''),status:'published',createdAt:new Date().toISOString(),publishedAt:new Date().toISOString()};
      network.routes.push(route);await saveNetwork();return json(res,201,route);
    }
    const publishRoute=url.pathname.match(/^\/api\/admin\/routes\/([^/]+)\/publish$/);
    const routeDelete=url.pathname.match(/^\/api\/admin\/routes\/([^/]+)$/);
    if(req.method==='DELETE'&&routeDelete){
      if(!admin(req,res))return;const route=network.routes.find(r=>r.id===routeDelete[1]);if(!route)return json(res,404,{error:'Route not found.'});
      network.routes=network.routes.filter(r=>r.id!==route.id);await saveNetwork();return json(res,200,{removed:true,id:route.id});
    }
    if(req.method==='POST'&&publishRoute){
      if(!admin(req,res))return;const route=network.routes.find(r=>r.id===publishRoute[1]);if(!route)return json(res,404,{error:'Route not found.'});
      const boardingTerminals=route.terminalIds.map(id=>network.terminals.find(t=>t.id===id));
      const stops=boardingTerminals.slice();
      if(route.endStop)stops.push(route.endStop);
      if(stops.length<2||boardingTerminals.some(t=>!t||!t.name||!['bus','jeepney','modernized-jeepney','tricycle','mixed'].includes(t.vehicleMode)||!t.area||!Number.isFinite(Number(t.lat))||Math.abs(Number(t.lat))>90||!Number.isFinite(Number(t.lon))||Math.abs(Number(t.lon))>180))return json(res,409,{error:'The boarding terminal needs a valid name, transport type, service area, and map location.'});
      if(route.endStop&&(!route.endStop.name||!Number.isFinite(route.endStop.lat)||!Number.isFinite(route.endStop.lon)||Math.abs(route.endStop.lat)>90||Math.abs(route.endStop.lon)>180))return json(res,409,{error:'The route end stop needs a valid name and map location.'});
      if(route.segments.length!==stops.length-1||route.segments.some(s=>!Number.isFinite(s.distanceKm)||s.distanceKm<=0||!Array.isArray(s.geometry)||s.geometry.length<2||s.geometry.some(c=>!Array.isArray(c)||c.length<2||!Number.isFinite(c[0])||!Number.isFinite(c[1]))))return json(res,409,{error:'Each route segment needs a positive measured distance and a road-following coordinate path.'});
      for(let i=0;i<route.segments.length;i++){const coords=route.segments[i].geometry;const start=stops[i],end=stops[i+1];if(distanceKm({lat:start.lat,lon:start.lon},{lat:coords[0][1],lon:coords[0][0]})>0.3||distanceKm({lat:end.lat,lon:end.lon},{lat:coords.at(-1)[1],lon:coords.at(-1)[0]})>0.3)return json(res,409,{error:`Route segment ${i+1} geometry must start at its verified terminal and end at its mapped stop.`})}
      for(const terminal of boardingTerminals){terminal.verificationStatus='verified';terminal.verifiedAt=terminal.verifiedAt||new Date().toISOString()}
      route.status='published';route.publishedAt=new Date().toISOString();await saveNetwork();return json(res,200,route);
    }
    if (req.method === 'POST' && url.pathname === '/api/admin/imports') {
      if (!admin(req, res)) return;
      const ct = req.headers['content-type'] || ''; const boundary = ct.match(/boundary=(?:"([^"]+)"|([^;]+))/)?.slice(1).find(Boolean);
      if (!boundary) return json(res, 400, { error: 'Expected a multipart PDF upload.' });
      const fields = multipart(await body(req), boundary); const f = fields.file;
      if (!f || !f.filename.toLowerCase().endsWith('.pdf') || f.content.subarray(0,5).toString() !== '%PDF-') return json(res, 400, { error: 'Upload a valid PDF file.' });
      const id = randomUUID(); const safeName = path.basename(f.filename).replace(/[^\w.-]/g, '_'); const stored = `${id}-${safeName}`;
      await fs.writeFile(path.join(uploadDir, stored), f.content, { flag: 'wx' });
      const extractedText = textFromPdf(f.content);
      const doc = { id, filename: f.filename, storedFile: stored, sizeBytes: f.content.length, uploadedAt: new Date().toISOString(), publicationDate: fields.publicationDate || '', effectiveDate: fields.effectiveDate || '', vehicleCategory: fields.vehicleCategory || '', geographicArea: fields.geographicArea || '', verificationStatus: 'draft', extractionStatus: extractedText ? 'text-extracted-review-required' : 'no-extractable-text', extractedText, suggestions: suggestFareRows(extractedText), notes: '' };
      db.documents.push(doc); record('document-uploaded', id); await save(); return json(res, 201, doc);
    }
    const docRoute = url.pathname.match(/^\/api\/admin\/documents\/([^/]+)$/);
    if (req.method === 'PATCH' && docRoute) {
      if (!admin(req, res)) return;
      const doc = db.documents.find(d => d.id === docRoute[1]); if (!doc) return json(res, 404, { error: 'Document not found.' });
      const updates = JSON.parse((await body(req, 100_000)).toString());
      for (const k of ['publicationDate','effectiveDate','vehicleCategory','geographicArea','notes']) if (k in updates) doc[k] = String(updates[k]);
      record('document-reviewed', doc.id); await save(); return json(res, 200, doc);
    }
    if (req.method === 'POST' && url.pathname === '/api/admin/rules') {
      if (!admin(req, res)) return;
      const input = JSON.parse((await body(req, 100_000)).toString());
      const allowed = ['documentId','sourceType','sourceStatus','vehicleCategory','geographicArea','routeId','routeName','fareType','minimumFare','succeedingDistanceRate','bandDistanceKm','fareBands','discountRules','roundingMethod','effectiveFrom','effectiveTo','calculationMethod','verificationStatus','sourceReference'];
      const rule = { id: randomUUID(), createdAt: new Date().toISOString(), ...Object.fromEntries(allowed.filter(k => k in input).map(k => [k,input[k]])), verificationStatus: 'draft' };
      if (!rule.vehicleCategory || !rule.geographicArea || !rule.effectiveFrom) return json(res, 400, { error: 'Vehicle category, geographic area, and effective-from date are required.' });
      if (rule.sourceType === 'route-matrix' && (!rule.routeId || !Array.isArray(rule.fareBands))) return json(res, 400, { error: 'Route matrices require a route ID and stop-pair fares.' });
      if (rule.sourceType === 'route-matrix' && rule.fareBands.some(b => !b.fromStopId || !b.toStopId || !Number.isFinite(b.fare) || b.fare < 0)) return json(res, 400, { error: 'Each matrix row needs two stop IDs and a nonnegative fare.' });
      if (rule.sourceType !== 'route-matrix' && rule.fareBands?.some(b => !Number.isFinite(b.upToKm) || b.upToKm < 0 || !Number.isFinite(b.fare) || b.fare < 0)) return json(res, 400, { error: 'Each distance band needs a nonnegative distance ceiling and fare.' });
      if (rule.effectiveTo && rule.effectiveTo < rule.effectiveFrom) return json(res, 400, { error: 'Effective-to date must be on or after effective-from.' });
      db.rules.push(rule); record('fare-rule-created', rule.id); await save(); return json(res, 201, rule);
    }
    const ruleRoute = url.pathname.match(/^\/api\/admin\/rules\/([^/]+)$/);
    if (req.method === 'PATCH' && ruleRoute) {
      if (!admin(req, res)) return;
      const rule = db.rules.find(r => r.id === ruleRoute[1]); if (!rule) return json(res, 404, { error: 'Fare rule not found.' });
      const input = JSON.parse((await body(req, 100_000)).toString());
      const allowed = ['sourceType','sourceStatus','vehicleCategory','geographicArea','routeId','routeName','fareType','minimumFare','succeedingDistanceRate','bandDistanceKm','fareBands','discountRules','roundingMethod','effectiveFrom','effectiveTo','calculationMethod','sourceReference'];
      for (const k of allowed) if (k in input) rule[k] = input[k];
      record('fare-rule-updated', rule.id); await save(); return json(res, 200, rule);
    }
    if (req.method === 'POST' && url.pathname.match(/^\/api\/admin\/rules\/[^/]+\/approve$/)) {
      if (!admin(req, res)) return;
      const id = url.pathname.split('/')[4]; const rule = db.rules.find(r => r.id === id); if (!rule) return json(res, 404, { error: 'Fare rule not found.' });
      const doc = rule.documentId && db.documents.find(d => d.id === rule.documentId);
      if (rule.documentId && (!doc || !doc.effectiveDate || !doc.publicationDate)) return json(res, 409, { error: 'Source document needs publication and effective dates before approval.' });
      if (doc && (doc.vehicleCategory !== rule.vehicleCategory || doc.geographicArea.toLowerCase() !== rule.geographicArea.toLowerCase() || doc.effectiveDate !== rule.effectiveFrom)) return json(res, 409, { error: 'Rule category, area, and effective-from date must match its linked source document.' });
      if (rule.effectiveTo && rule.effectiveTo < rule.effectiveFrom) return json(res, 409, { error: 'Effective-to date must be on or after effective-from.' });
      if (rule.sourceType === 'route-matrix' && (!rule.routeId || !rule.fareBands?.length || rule.fareBands.some(b => !b.fromStopId || !b.toStopId || !Number.isFinite(b.fare) || b.fare < 0))) return json(res, 409, { error: 'Complete and validate every route-matrix stop-pair fare before publication.' });
      if (rule.sourceType !== 'route-matrix' && rule.fareBands?.some(b => !Number.isFinite(b.upToKm) || b.upToKm < 0 || !Number.isFinite(b.fare) || b.fare < 0)) return json(res, 409, { error: 'Each distance band needs a nonnegative distance ceiling and fare.' });
      if (rule.sourceType !== 'route-matrix' && (rule.fareType === 'fixed' && (!Number.isFinite(rule.minimumFare) || rule.minimumFare < 0) || rule.fareType === 'distance' && ((!Number.isFinite(rule.minimumFare) || rule.minimumFare < 0) || (!Number.isFinite(rule.succeedingDistanceRate) && !rule.fareBands?.length)) || rule.fareType === 'banded' && !rule.fareBands?.length)) return json(res, 409, { error: 'Provide a valid fixed fare, distance rate and base fare, or complete fare bands before publication.' });
      const conflicts = db.rules.filter(r => r.id !== id && r.vehicleCategory === rule.vehicleCategory && r.geographicArea === rule.geographicArea && r.routeId === rule.routeId && r.verificationStatus === 'published' && r.effectiveFrom <= (rule.effectiveTo || '9999-12-31') && (!r.effectiveTo || r.effectiveTo >= rule.effectiveFrom));
      if (conflicts.length) return json(res, 409, { error: 'Effective period conflicts with an active rule. Resolve the overlap before publishing.', conflicts: conflicts.map(x => x.id) });
      rule.sourceStatus ||= ({ 'official-guide':'officially-sourced', 'route-matrix':'officially-sourced', 'local-verified':'locally-verified', estimated:'estimated' }[rule.sourceType] || 'unavailable');
      rule.verificationStatus = 'published'; rule.verifiedAt = new Date().toISOString(); record('fare-rule-published', rule.id); await save(); return json(res, 200, rule);
    }
    if (req.method === 'POST' && url.pathname === '/api/fares/calculate') {
      const input = JSON.parse((await body(req, 50_000)).toString());
      return json(res, 200, calculateFare(input, db.rules));
    }
    return json(res, 404, { error: 'Not found.' });
  } catch (e) { console.error(e); return json(res, 400, { error: e.message || 'Request failed.' }); }
});
server.listen(port, () => {
  console.log(`Wer2Go fare admin listening on http://localhost:${port}`);
  if (!process.env.ADMIN_PASSWORD) console.warn(`Generated browser admin password for this run: ${adminPassword}`);
});
