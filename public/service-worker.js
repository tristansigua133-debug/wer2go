const CACHE_NAME='wer2go-shell-v11';
const DATA_CACHE_NAME='wer2go-data-v1';
const APP_SHELL=['/','/public/commute.css?v=guided-map-1','/public/fare.css?v=2','/public/commute.js?v=offline-pampanga-tiles-1','/public/offline/offline-package.json','/public/offline/network-planner.js','/public/offline/fare-engine.js','/public/vendor/leaflet/leaflet.css','/public/vendor/leaflet/leaflet.js','/public/vendor/pmtiles.js','/public/vendor/protomaps-leaflet.js','/public/manifest.webmanifest','/public/assets/wer2go-icon.svg'];

self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE_NAME).then(cache=>cache.addAll(APP_SHELL)).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith('wer2go-shell-')&&key!==CACHE_NAME).map(key=>caches.delete(key)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',event=>{
  const request=event.request;
  if(request.method!=='GET')return;
  const url=new URL(request.url);
  if(url.origin===self.location.origin&&url.pathname==='/public/offline/pampanga.pmtiles'){event.respondWith(fetch(request));return;}
  if(request.mode==='navigate'){
    event.respondWith(fetch(request).then(response=>{const copy=response.clone();caches.open(CACHE_NAME).then(cache=>cache.put('/',copy));return response}).catch(async()=>await caches.match('/')||Response.error()));
    return;
  }
  const isCore=url.origin===self.location.origin&&(url.pathname.startsWith('/public/')||url.pathname.startsWith('/src/')||url.pathname==='/api/network'||url.pathname==='/api/fares');
  const isMapAsset=url.hostname==='unpkg.com'||url.hostname==='api.mapbox.com'||url.hostname.endsWith('.tile.openstreetmap.org');
  if(!isCore&&!isMapAsset)return;
  event.respondWith((async()=>{
    const isOfflineData=url.origin===self.location.origin&&(url.pathname==='/api/network'||url.pathname==='/api/fares');
    const cache=await caches.open(isOfflineData?DATA_CACHE_NAME:CACHE_NAME);
    try{
      const response=await fetch(request);
      if(response.ok||response.type==='opaque')cache.put(request,response.clone()).catch(()=>{});
      return response;
    }catch{
      return await cache.match(request)|| (url.pathname==='/api/network'?await cache.match('/api/network'):null)||(url.pathname==='/api/fares'?await cache.match('/api/fares'):null)||Response.error();
    }
  })());
});
