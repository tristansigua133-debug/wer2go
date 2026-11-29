const originInput=document.querySelector('#origin');
const destinationInput=document.querySelector('#destination');
const result=document.querySelector('#result');
const journeyResults=document.querySelector('#journeyResults');
const planner=document.querySelector('.planner');
const routeResultsPanel=document.querySelector('#routeResultsPanel');
const places={origin:null,destination:null,stops:[]};
const OFFLINE_NETWORK_KEY='wer2go-offline-network-v1';
const OFFLINE_FARES_KEY='wer2go-offline-fares-v1';
const RENDER_API_ORIGIN='https://wer2go.onrender.com';
const apiUrl=path=>`${window.Capacitor?.isNativePlatform?.()?RENDER_API_ORIGIN:''}${path}`;
const localPlannerPromise=import('/public/offline/network-planner.js').then(module=>module.searchJourneys).catch(()=>null);
let offlinePackageReady=false;
function updateOfflineStatus(){const indicator=document.querySelector('.online-dot');if(!indicator)return;indicator.classList.toggle('offline',!navigator.onLine);indicator.title=!navigator.onLine?(offlinePackageReady?'Offline · saved routes ready':'Offline · route package not downloaded'):offlinePackageReady?'Online · offline routes saved':'Online · preparing offline routes';indicator.setAttribute('aria-label',indicator.title)}
async function loadOfflinePackage(){
  const [networkResult,faresResult]=await Promise.allSettled([fetch(apiUrl('/api/network')),fetch(apiUrl('/api/fares'))]);
  let network=null,fares=null;
  if(networkResult.status==='fulfilled'&&networkResult.value.ok)try{network=await networkResult.value.json()}catch{}
  if(faresResult.status==='fulfilled'&&faresResult.value.ok)try{fares=await faresResult.value.json()}catch{}
  if(network)try{localStorage.setItem(OFFLINE_NETWORK_KEY,JSON.stringify(network))}catch{}
  if(fares)try{localStorage.setItem(OFFLINE_FARES_KEY,JSON.stringify(fares))}catch{}
  if(!network)try{network=JSON.parse(localStorage.getItem(OFFLINE_NETWORK_KEY)||'null')}catch{}
  if(!fares)try{fares=JSON.parse(localStorage.getItem(OFFLINE_FARES_KEY)||'null')}catch{}
  if(!network||!fares){const packaged=await fetch('/public/offline/offline-package.json').then(response=>response.ok?response.json():null).catch(()=>null);if(packaged){network=network||packaged.network;fares=fares||packaged.fares}}
  if(!network)throw new Error('Open Wer2Go online once to download the verified offline route package.');
  offlinePackageReady=true;updateOfflineStatus();
  return{network,fares:fares||{rules:[]}};
}
function enableOfflineApp(){updateOfflineStatus();window.addEventListener('online',updateOfflineStatus);window.addEventListener('offline',updateOfflineStatus);if('serviceWorker'in navigator)navigator.serviceWorker.register('/service-worker.js').catch(error=>console.warn('Offline app setup failed:',error));loadOfflinePackage().catch(error=>console.info('Offline route package is not ready:',error.message))}
enableOfflineApp();
let originMarker=null;let destinationMarker=null;let stopMarkers=[];let currentMarker=null;let selectedMode='all';let selectedPassenger='regular';let selectedRoutePreference='recommended';
let pickerSearchSessionToken=crypto.randomUUID();let lastAutoRouteAt=0;
let cachedCurrentLocation=null;let currentLocationPromise=null;
const mapboxConfigPromise=fetch(apiUrl('/api/mapbox/config')).then(async response=>response.ok?response.json():null).catch(()=>null).then(async config=>{
  if(config?.token?.startsWith('pk.'))return config;
  if(!window.Capacitor?.isNativePlatform?.())return null;
  const response=await fetch('/public/offline/offline-package.json');if(!response.ok)return null;
  const packageData=await response.json();return packageData.mapboxToken?.startsWith('pk.')?{token:packageData.mapboxToken}:null;
}).catch(()=>null);
let offlineMapArchivePromise=null;
function loadOfflineMapArchive(){
  if(!offlineMapArchivePromise)offlineMapArchivePromise=fetch('/public/offline/pampanga.pmtiles').then(response=>{if(!response.ok)throw new Error('Offline Pampanga map is not installed in this build.');return response.blob()}).then(blob=>new pmtiles.PMTiles(new pmtiles.FileSource(new File([blob],'pampanga.pmtiles')))).catch(error=>{offlineMapArchivePromise=null;throw error});
  return offlineMapArchivePromise;
}
document.querySelector('#passengerCategory').addEventListener('change',event=>{selectedPassenger=event.target.value});
document.querySelector('#routePreference').addEventListener('change',event=>{selectedRoutePreference=event.target.value});
const map=L.map('map',{zoomControl:false}).setView([15.032,120.684],13);addMapTiles(map);
const journeyLayer=L.layerGroup().addTo(map);
const tripGuideLayer=L.layerGroup().addTo(map);let tripGuideSteps=[];let currentTripGuideStep=0;let tripGuidePathController=null;let tripGuidePathRequestSequence=0;const tripGuideRoadPathCache=new Map();
const terminalLayer=L.layerGroup().addTo(map);
L.control.zoom({position:'bottomright'}).addTo(map);
const originIcon=L.divIcon({className:'',html:'<div class="pin-origin"><span>A</span></div>',iconSize:[30,36],iconAnchor:[15,33]});
const destinationIconFor=index=>L.divIcon({className:'',html:`<div class="pin-destination"><span>${String.fromCharCode(66+index)}</span></div>`,iconSize:[30,36],iconAnchor:[15,33]});
const jeepneyTerminalIcon=L.icon({iconUrl:'/public/assets/jeepney-terminal.png',iconSize:[42,42],iconAnchor:[21,21],popupAnchor:[0,-21]});
const tricycleTerminalIcon=L.icon({iconUrl:'/public/assets/tricycle-terminal.png',iconSize:[42,42],iconAnchor:[21,21],popupAnchor:[0,-21]});
const safe=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const destinationPicker=document.querySelector('#destinationPicker');const destinationSearchInput=document.querySelector('#destinationSearch');const destinationSearchResults=document.querySelector('#destinationSearchResults');let pickerMap=null;let pickerSearchController=null;let pickerSearchSequence=0;let pickerSearchTimer=null;let pickerReverseTimer=null;let pickerSelection=null;let pickerTarget='destination';let pickerOpenSequence=0;let pickerLocality=null;let pickerLocalityController=null;let pickerLocalityPromise=Promise.resolve(null);
function renderTerminals(terminals){
  terminalLayer.clearLayers();
  for(const terminal of terminals||[]){
    if(!Number.isFinite(Number(terminal.lat))||!Number.isFinite(Number(terminal.lon)))continue;
    const isTricycle=terminal.vehicleMode==='tricycle';
    L.marker([terminal.lat,terminal.lon],{icon:isTricycle?tricycleTerminalIcon:jeepneyTerminalIcon,alt:terminal.name})
      .bindPopup(`<strong>${safe(terminal.name)}</strong><br>${safe(isTricycle?'Tricycle terminal':'Transit terminal')}<br><small>${safe(terminal.area||'')}</small>`)
      .addTo(terminalLayer);
  }
}
async function loadTerminals(){
  try{
    const {network}=await loadOfflinePackage();
    renderTerminals(network.terminals);
  }catch(error){toast(`Could not load terminals: ${error.message}`)}
}
loadTerminals();
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&navigator.onLine)loadTerminals()});
window.addEventListener('online',loadTerminals);
async function addMapTiles(targetMap){
  const mapContainer=targetMap.getContainer();
  let offlineBaseLayer=null,offlineMapLoading=null;
  const showOfflineMap=async()=>{
    try{
      if(!offlineBaseLayer){
        if(!offlineMapLoading)offlineMapLoading=loadOfflineMapArchive().then(archive=>protomapsL.leafletLayer({url:archive,flavor:'light',lang:'en',maxDataZoom:15,maxZoom:19,noWrap:true,bounds:[[14.75,120.2],[15.4,121.0]],attribution:'© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>'}));
        offlineBaseLayer=await offlineMapLoading;
      }
      if(!targetMap.hasLayer(offlineBaseLayer))offlineBaseLayer.addTo(targetMap);
      mapContainer.style.background='#f4f1e9';
    }catch(error){
      console.warn('Offline Pampanga basemap could not be loaded:',error);
      mapContainer.style.background='#f4f1e9';
    }
  };
  const hideOfflineMap=()=>{if(offlineBaseLayer&&targetMap.hasLayer(offlineBaseLayer))targetMap.removeLayer(offlineBaseLayer);mapContainer.style.background=''};
  if(!navigator.onLine)showOfflineMap();
  window.addEventListener('offline',showOfflineMap);
  window.addEventListener('online',hideOfflineMap);
  const config=await mapboxConfigPromise;
  if(!config?.token){
    const tiles=L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap contributors'});
    tiles.on('tileerror',showOfflineMap);tiles.on('tileload',hideOfflineMap);tiles.addTo(targetMap);
    for(const element of document.querySelectorAll('.map-attribution,.picker-map-attribution'))element.innerHTML='Map data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>';
    return;
  }
  const token=encodeURIComponent(config.token);
  const tiles=L.tileLayer(`https://api.mapbox.com/styles/v1/mapbox/streets-v12/tiles/512/{z}/{x}/{y}?access_token=${token}`,{tileSize:512,zoomOffset:-1,maxZoom:20,attribution:'© <a href="https://www.mapbox.com/about/maps/" target="_blank" rel="noreferrer">Mapbox</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>'});
  tiles.on('tileerror',showOfflineMap);tiles.on('tileload',hideOfflineMap);tiles.addTo(targetMap);
}function toast(msg){const t=document.querySelector('#toast');t.textContent=msg;t.classList.add('show');setTimeout(()=>t.classList.remove('show'),3400)}
function setResult(title,message,icon='⌁'){result.classList.remove('journey-results');result.innerHTML=`<div class="result-icon">${icon}</div><div><strong>${safe(title)}</strong><p>${safe(message)}</p></div>`}
function showRouteResults(){
  planner.classList.add('results-mode');document.querySelector('.trip-sheet').hidden=true;routeResultsPanel.hidden=false;
  tripGuideSteps=[];currentTripGuideStep=0;tripGuideLayer.clearLayers();document.querySelector('#startTripWalkthrough').disabled=true;syncTripGuideFullscreen();
  document.querySelector('#routeResultsSummary').textContent=`${places.origin.name} → ${[places.destination,...places.stops].map(place=>place.name).join(' → ')}`;
  renderRouteLoading('Preparing trip details','Loading verified routes and fare information…');
  window.requestAnimationFrame(()=>{planner.scrollTop=0;map.invalidateSize()});
}
function renderRouteLoading(title,message,current,total){
  journeyResults.classList.remove('journey-results','result-card');
  const progress=Number.isFinite(current)&&Number.isFinite(total)&&total>0?`<div class="route-loading-progress" role="progressbar" aria-label="Route breakdown progress" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${current}"><span style="width:${Math.round(current/total*100)}%"></span></div><small class="route-loading-count">Destination ${current} of ${total}</small>`:'';
  journeyResults.innerHTML=`<div class="route-loading" role="status" aria-live="polite"><span class="route-spinner" aria-hidden="true"></span><div><strong>${safe(title)}</strong><span>${safe(message)}</span>${progress}</div></div>`;
}
function backToPlanner(){
  routeResultsPanel.hidden=true;document.querySelector('.trip-sheet').hidden=false;planner.classList.remove('results-mode');window.requestAnimationFrame(()=>map.invalidateSize());
}
const mapArea=document.querySelector('.map-area');
const fullscreenMapButton=document.querySelector('#fullscreenMap');
async function toggleMapFullscreen(){
  try{
    if(document.fullscreenElement===mapArea)await document.exitFullscreen();
    else if(mapArea.requestFullscreen)await mapArea.requestFullscreen();
    else mapArea.classList.toggle('map-fullscreen');
    syncTripGuideFullscreen();
    window.requestAnimationFrame(()=>map.invalidateSize());
  }catch(error){toast(error.message||'Fullscreen map is unavailable in this browser.')}
}
function updateFullscreenMapButton(){
  const active=document.fullscreenElement===mapArea||mapArea.classList.contains('map-fullscreen');
  fullscreenMapButton.textContent=active?'×':'⛶';
  fullscreenMapButton.title=active?'Exit fullscreen map':'View map fullscreen';
  fullscreenMapButton.setAttribute('aria-label',fullscreenMapButton.title);
  window.requestAnimationFrame(()=>map.invalidateSize());
}
fullscreenMapButton.addEventListener('click',toggleMapFullscreen);
document.addEventListener('fullscreenchange',updateFullscreenMapButton);
function prepareTripGuide(legs){
  const steps=[];
  legs.forEach((leg,legIndex)=>{
    const journey=leg.data.journeys?.[0];if(!journey)return;
    const start=journey.startTerminal,originPoint=[Number(leg.origin.lat),Number(leg.origin.lon)];
    if(start){const startPoint=[Number(start.lat),Number(start.lon)],accessEndpoints=originPoint.every(Number.isFinite)&&startPoint.every(Number.isFinite)?[originPoint,startPoint]:null;steps.push({kind:'walk',title:legIndex?'Continue to the next boarding point':'Start your trip',description:`Walk from ${leg.origin.name||'your starting point'} to ${start.name} · ${(journey.startAccessKm*1000).toFixed(0)} m`,point:startPoint,geometry:accessEndpoints||[],accessEndpoints})}
    journey.rides.forEach((ride,index)=>{
      const from=knownTerminals.get(ride.from),to=knownTerminals.get(ride.to);
      const fromPoint=from?[Number(from.lat),Number(from.lon)]:Number.isFinite(ride.fromLat)&&Number.isFinite(ride.fromLon)?[Number(ride.fromLat),Number(ride.fromLon)]:null;
      const toPoint=to?[Number(to.lat),Number(to.lon)]:Number.isFinite(ride.toLat)&&Number.isFinite(ride.toLon)?[Number(ride.toLat),Number(ride.toLon)]:null;
      const geometry=rideMapGeometry(ride).map(([lon,lat])=>[lat,lon]);
      steps.push({kind:'ride',title:`Ride ${index+1} · ${ride.vehicleCategory}`,description:`Board ${ride.routeName} at ${ride.fromName||from?.name||'the boarding point'} and get off at ${ride.toName||to?.name||'the next stop'}.`,point:fromPoint||toPoint,geometry});
    });
    const end=journey.endTerminal,destinationPoint=[Number(leg.destination.lat),Number(leg.destination.lon)],endPoint=end?[Number(end.lat),Number(end.lon)]:null,accessEndpoints=endPoint?.every(Number.isFinite)&&destinationPoint.every(Number.isFinite)?[endPoint,destinationPoint]:null;
    steps.push({kind:'destination',title:`Destination ${legIndex+1} · ${leg.destination.name}`,description:`Get off near ${end?.name||'your destination'}, then ${journey.endAccessOptions?.includes('tricycle')?'walk or take a tricycle':'walk'} about ${(journey.endAccessKm*1000).toFixed(0)} m to ${leg.destination.name}.`,point:destinationPoint,geometry:accessEndpoints||[],accessEndpoints});
  });
  tripGuideSteps=steps;currentTripGuideStep=0;document.querySelector('#startTripWalkthrough').disabled=!steps.length;syncTripGuideFullscreen();
}
async function fetchTripGuideRoadPath(endpoints,signal){
  const delay=Math.max(0,1100-(Date.now()-lastAutoRouteAt));if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
  if(signal.aborted)throw new DOMException('Road routing request was cancelled.','AbortError');
  lastAutoRouteAt=Date.now();
  const coordinates=endpoints.map(([lat,lon])=>`${lon},${lat}`).join(';'),response=await fetch(`https://router.project-osrm.org/route/v1/driving/${coordinates}?alternatives=false&steps=false&geometries=geojson&overview=full`,{signal});
  let payload;try{payload=await response.json()}catch{throw new Error('Road router returned an invalid response.')}
  const coordinatesResult=payload.routes?.[0]?.geometry?.coordinates;
  if(!response.ok||payload.code!=='Ok'||!Array.isArray(coordinatesResult)||coordinatesResult.length<2)throw new Error(payload.message||`Road routing returned ${response.status}.`);
  return coordinatesResult.map(([lon,lat])=>[Number(lat),Number(lon)]);
}
function drawTripGuideStep(step,showAccessLine=true){
  tripGuideLayer.clearLayers();
  const geometry=step.roadGeometry||step.geometry;
  if(showAccessLine&&geometry?.length>1)L.polyline(geometry,{color:step.kind==='ride'?'#22b8cb':'#2588cb',weight:6,opacity:.9,dashArray:step.kind==='ride'?null:'8 8'}).addTo(tripGuideLayer);
  if(step.point?.every(Number.isFinite))L.circleMarker(step.point,{radius:11,color:'#fff',weight:4,fillColor:step.kind==='destination'?'#259c53':step.kind==='ride'?'#22b8cb':'#2588cb',fillOpacity:1}).addTo(tripGuideLayer);
  if(showAccessLine&&geometry?.length>1)map.fitBounds(L.latLngBounds(geometry),{paddingTopLeft:[35,35],paddingBottomRight:[35,170],maxZoom:15});
  else if(step.point?.every(Number.isFinite))map.flyTo(step.point,16,{duration:.55});
}
function setTripGuideStep(index){
  if(!tripGuideSteps.length)return;
  if(tripGuidePathController)tripGuidePathController.abort();
  tripGuidePathController=null;const requestSequence=++tripGuidePathRequestSequence;
  currentTripGuideStep=Math.max(0,Math.min(index,tripGuideSteps.length-1));
  const step=tripGuideSteps[currentTripGuideStep],panel=document.querySelector('#tripNavigationGuide');
  document.querySelector('#tripGuideProgress').textContent=`STEP ${currentTripGuideStep+1} OF ${tripGuideSteps.length}`;
  document.querySelector('#tripGuideTitle').textContent=step.title;
  document.querySelector('#tripGuideDescription').textContent=step.description;
  document.querySelector('#tripGuidePrevious').disabled=currentTripGuideStep===0;
  document.querySelector('#tripGuideNext').textContent=currentTripGuideStep===tripGuideSteps.length-1?'Done':'Next';
  panel.hidden=!(document.fullscreenElement===mapArea||mapArea.classList.contains('map-fullscreen'));
  if(step.kind==='ride'||!step.accessEndpoints){drawTripGuideStep(step);return}
  const key=step.accessEndpoints.flat().map(value=>Number(value).toFixed(6)).join(',');
  const cachedPath=tripGuideRoadPathCache.get(key);
  if(cachedPath){step.roadGeometry=cachedPath;document.querySelector('#tripGuideDescription').textContent=step.description;drawTripGuideStep(step);return}
  if(!navigator.onLine){document.querySelector('#tripGuideDescription').textContent=`${step.description} Offline; showing an approximate direct connector.`;drawTripGuideStep(step);return}
  document.querySelector('#tripGuideDescription').textContent=`${step.description} Finding a road-following path…`;
  drawTripGuideStep(step,false);
  const controller=new AbortController();tripGuidePathController=controller;let timedOut=false;
  const timeout=setTimeout(()=>{timedOut=true;controller.abort()},9000);
  fetchTripGuideRoadPath(step.accessEndpoints,controller.signal).then(geometry=>{
    if(requestSequence!==tripGuidePathRequestSequence||tripGuideSteps[currentTripGuideStep]!==step)return;
    tripGuideRoadPathCache.set(key,geometry);step.roadGeometry=geometry;document.querySelector('#tripGuideDescription').textContent=step.description;drawTripGuideStep(step);
  }).catch(error=>{
    if(requestSequence!==tripGuidePathRequestSequence||error.name==='AbortError'&&!timedOut)return;
    console.warn('Walkthrough road path unavailable:',error.message);document.querySelector('#tripGuideDescription').textContent=`${step.description} Road-following path unavailable.`;
    drawTripGuideStep(step,false);
  }).finally(()=>{clearTimeout(timeout);if(tripGuidePathController===controller)tripGuidePathController=null});
}
function syncTripGuideFullscreen(){
  const active=document.fullscreenElement===mapArea||mapArea.classList.contains('map-fullscreen');
  if(!active||!tripGuideSteps.length){tripGuidePathRequestSequence++;if(tripGuidePathController)tripGuidePathController.abort();tripGuidePathController=null;tripGuideLayer.clearLayers()}
  if(active&&tripGuideSteps.length){if(map.hasLayer(journeyLayer))map.removeLayer(journeyLayer)}
  else if(!map.hasLayer(journeyLayer))journeyLayer.addTo(map);
  document.querySelector('#tripNavigationGuide').hidden=!active||!tripGuideSteps.length;
  if(active&&tripGuideSteps.length)setTripGuideStep(currentTripGuideStep);
}
document.querySelector('#tripGuidePrevious').addEventListener('click',()=>setTripGuideStep(currentTripGuideStep-1));
document.querySelector('#tripGuideNext').addEventListener('click',()=>{if(currentTripGuideStep===tripGuideSteps.length-1){if(document.fullscreenElement===mapArea)document.exitFullscreen();else mapArea.classList.remove('map-fullscreen');syncTripGuideFullscreen();window.requestAnimationFrame(()=>map.invalidateSize());return}setTripGuideStep(currentTripGuideStep+1)});
document.querySelector('#startTripWalkthrough').addEventListener('click',async()=>{
  if(!tripGuideSteps.length)return;
  if(document.fullscreenElement!==mapArea&&!mapArea.classList.contains('map-fullscreen'))await toggleMapFullscreen();
  if(document.fullscreenElement!==mapArea&&!mapArea.classList.contains('map-fullscreen'))return;
  setTripGuideStep(0);syncTripGuideFullscreen();window.requestAnimationFrame(()=>map.invalidateSize());
});
document.addEventListener('fullscreenchange',syncTripGuideFullscreen);
async function requestPlaceJson(url,signal){
  const response=await fetch(url,{signal});let payload=null;
  try{payload=await response.json()}catch{}
  if(!response.ok)throw new Error(payload?.error||payload?.message||`Place search returned ${response.status}.`);
  if(!payload||typeof payload!=='object')throw new Error('The place provider returned an invalid response.');
  return payload;
}
async function requestNativeMapboxPlaceApi(endpoint,params,signal){
  const config=await mapboxConfigPromise;if(!config?.token)throw new Error('Place search needs a public Mapbox token. Configure it in Admin and rebuild the APK.');
  const url=new URL(`https://api.mapbox.com/search/searchbox/v1/${endpoint}`);
  for(const [key,value] of Object.entries(params))if(value!==undefined)url.searchParams.set(key,String(value));
  url.searchParams.set('access_token',config.token);
  return requestPlaceJson(url,signal);
}
async function requestPlaceApi(endpoint,params,signal){
  if(window.Capacitor?.isNativePlatform?.()){
    const sessionToken=params.session_token;
    if(endpoint==='suggest'){
      const lat=Number(params.lat),lon=Number(params.lon),latitudeRadius=.25,longitudeRadius=latitudeRadius/Math.max(Math.cos(lat*Math.PI/180),.2);
      const payload=await requestNativeMapboxPlaceApi('suggest',{q:params.q,session_token:sessionToken,language:'en',limit:10,country:'PH',proximity:`${lon},${lat}`,near:params.locality?`${params.locality}, Philippines`:undefined,bbox:`${Math.max(-180,lon-longitudeRadius)},${Math.max(-90,lat-latitudeRadius)},${Math.min(180,lon+longitudeRadius)},${Math.min(90,lat+latitudeRadius)}`},signal);
      const genericTerms=new Set(['cafe','cafes','café','coffee','restaurant','restaurants','food','shop','store','mall','hotel','school','hospital']);
      const specificTerms=String(params.q).toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(term=>term.length>=3&&!genericTerms.has(term));
      const suggestions=(payload.suggestions||[]).map(item=>{const context=item.context||{};return{source:'mapbox',mapboxId:item.mapbox_id,name:item.name,displayName:[item.address,item.place_formatted].filter(Boolean).join(', '),locality:context.place?.name||context.locality?.name||context.district?.name||null,distance:Number.isFinite(item.distance)?item.distance:null,type:item.feature_type||'place'}}).filter(item=>item.mapboxId&&item.name);
      return{suggestions:specificTerms.length?suggestions.filter(item=>specificTerms.some(term=>`${item.name} ${item.displayName} ${item.locality||''}`.toLocaleLowerCase().includes(term))):suggestions,warning:null};
    }
    if(endpoint==='retrieve'){
      const payload=await requestNativeMapboxPlaceApi(`retrieve/${encodeURIComponent(params.mapbox_id)}`,{session_token:sessionToken},signal);
      const feature=payload.features?.[0],properties=feature?.properties||{},coordinates=feature?.geometry?.coordinates||[],lon=Number(coordinates[0]),lat=Number(coordinates[1]),context=properties.context||{};
      if(!Number.isFinite(lat)||!Number.isFinite(lon))throw new Error('Mapbox returned a place without valid coordinates.');
      const name=properties.name||properties.name_preferred||'Place',locality=context.place?.name||context.locality?.name||context.district?.name||null;
      return{place:{name,displayName:[properties.address,properties.place_formatted||properties.full_address].filter(Boolean).join(', ')||name,lat,lon,locality,type:properties.feature_type||'place'}};
    }
    if(endpoint==='reverse'){
      const payload=await requestNativeMapboxPlaceApi('reverse',{latitude:params.lat,longitude:params.lon,language:'en',limit:5,types:'poi,address,block,street,neighborhood,locality,place,city,district'},signal);
      const rank={poi:0,address:1,street:2,block:3,neighborhood:4,locality:5,place:6,city:6,district:7};
      const feature=[...(payload.features||[])].sort((a,b)=>(rank[a.properties?.feature_type]??99)-(rank[b.properties?.feature_type]??99))[0];
      const properties=feature?.properties||{},context=properties.context||{},locality=context.place?.name||context.locality?.name||context.district?.name||null,streetName=context.street?.name||context.address?.street_name||null,featureType=properties.feature_type||null,featureName=properties.name_preferred||properties.name||null,broadFeature=['neighborhood','locality','place','city','district','region','country'].includes(featureType);
      const name=featureType==='address'?(properties.address||featureName||streetName||locality):featureType==='street'?(featureName||streetName||locality):featureType==='poi'?(featureName||streetName||locality):streetName||(broadFeature?locality||featureName:featureName||locality);
      const displayName=properties.full_address||(streetName?[streetName,locality||properties.place_formatted].filter(Boolean).join(', '):null)||properties.address||[featureName||name,properties.place_formatted].filter(Boolean).join(', ')||name;
      return{name,displayName,locality,type:featureType};
    }
    throw new Error('This place action is not supported in the APK.');
  }
  const search=new URLSearchParams(params);return requestPlaceJson(apiUrl(`/api/places/${endpoint}?${search}`),signal);
}
async function fetchPlaceSuggestions(query,signal,center,sessionToken,locality){
  return requestPlaceApi('suggest',{q:query,lat:center[0],lon:center[1],locality:locality||'',session_token:sessionToken},signal);
}
async function retrievePickerPlace(suggestion,signal,sessionToken){
  if(suggestion.source==='openstreetmap')return{name:suggestion.name,displayName:[suggestion.name,suggestion.displayName].filter(Boolean).join(' · '),lat:suggestion.lat,lon:suggestion.lon,locality:suggestion.locality||null,type:suggestion.type};
  const payload=await requestPlaceApi('retrieve',{mapbox_id:suggestion.mapboxId,session_token:sessionToken},signal);
  return payload.place;
}
async function resolvePickerLocality(place,sequence){
  if(pickerLocalityController)pickerLocalityController.abort();pickerLocalityController=new AbortController();const {signal}=pickerLocalityController;
  pickerLocalityPromise=(async()=>{
    return requestPlaceApi('reverse',{lat:place.lat,lon:place.lon},signal);
  })();
  try{
    const details=await pickerLocalityPromise;if(signal.aborted)return;const locality=details.locality||null;
    if(details){
      if(locality&&sequence===pickerOpenSequence&&!destinationPicker.hidden)pickerLocality=locality;
      const mapCenter=pickerMap?.getCenter();const sameCenter=mapCenter&&gpsDistanceKm(place,{lat:mapCenter.lat,lon:mapCenter.lng})<0.05;
      if(sequence===pickerOpenSequence&&!destinationPicker.hidden&&sameCenter&&(!pickerSelection||gpsDistanceKm(place,pickerSelection)<0.05)){
        const existingName=pickerSelection?.name;const resolvedName=existingName&&existingName!=='Map pin'?existingName:(details.name||locality||'Dropped pin');
        pickerSelection={...pickerSelection,...details,name:resolvedName,displayName:details.displayName||resolvedName,locality,lat:place.lat,lon:place.lon};document.querySelector('#pickerLocationName').textContent=resolvedName;updatePickerReadout();
      }else if(pickerSelection&&gpsDistanceKm(place,{lat:pickerSelection.lat,lon:pickerSelection.lon})<0.05)pickerSelection={...pickerSelection,locality};
      if(locality&&places.origin&&gpsDistanceKm(place,places.origin)<0.05)places.origin={...places.origin,locality};
    }
    return locality;
  }catch(error){if(error.name!=='AbortError'&&sequence===pickerOpenSequence&&!destinationPicker.hidden)document.querySelector('#pickerLocationName').textContent='Dropped pin';return null}
}
function prioritizePickerLocality(places,locality){
  if(!locality)return places;const normalize=value=>String(value||'').trim().toLocaleLowerCase().replace(/\s+/g,' ');const target=normalize(locality);
  return places.map((place,index)=>({place,index,local:normalize(place.locality)===target})).sort((a,b)=>Number(b.local)-Number(a.local)||a.index-b.index).map(item=>item.place);
}
function selectPlace(which,place){
  if(which.startsWith('stop')){const index=Number(which.slice(4));places.stops[index]=place;const button=document.querySelector(`[data-stop-index="${index}"]`);if(button){button.textContent=place.name;button.classList.add('has-destination')}}else{places[which]=place;const input=which==='origin'?originInput:destinationInput;input.value=place.name;input.parentElement.querySelector('.clear').style.display='block';document.querySelector(`#${which}Label`).textContent=place.name;document.querySelector(`#open${which==='origin'?'Origin':'Destination'}Picker`).classList.add('has-destination')}
  const latlng=[place.lat,place.lon];map.flyTo(latlng,15,{duration:.7});
  if(which==='origin'){if(originMarker)map.removeLayer(originMarker);originMarker=L.marker(latlng,{icon:originIcon}).addTo(map).bindPopup(`<strong>A · Start</strong><br>${safe(place.displayName)}`)}
  else if(which==='destination'){if(destinationMarker)map.removeLayer(destinationMarker);destinationMarker=L.marker(latlng,{icon:destinationIconFor(0)}).addTo(map).bindPopup(`<strong>B · Destination 1</strong><br>${safe(place.displayName)}`)}
  else{const index=Number(which.slice(4));if(stopMarkers[index])map.removeLayer(stopMarkers[index]);stopMarkers[index]=L.marker(latlng,{icon:destinationIconFor(index+1)}).addTo(map).bindPopup(`<strong>${String.fromCharCode(67+index)} · Destination ${index+2}</strong><br>${safe(place.displayName)}`)}
  setResult('Place selected',`${place.displayName}. Select the other location to check journey availability.`,'✓');
}
function renderAdditionalDestinations(){
  const container=document.querySelector('#additionalDestinations');container.innerHTML=places.stops.map((place,index)=>`<div class="additional-destination" data-stop-row="${index}"><button type="button" class="destination-picker-trigger${place?' has-destination':''}" data-stop-index="${index}">${safe(place?.name||`Choose destination ${index+2}`)}</button><button type="button" class="remove-destination" data-remove-stop="${index}" aria-label="Remove destination">×</button></div>`).join('');
  container.querySelectorAll('[data-stop-index]').forEach(button=>button.onclick=()=>openLocationPicker(`stop${button.dataset.stopIndex}`));
  container.querySelectorAll('[data-remove-stop]').forEach(button=>button.onclick=()=>{const index=Number(button.dataset.removeStop);if(stopMarkers[index])map.removeLayer(stopMarkers[index]);places.stops.splice(index,1);stopMarkers.splice(index,1);places.stops.forEach((place,i)=>{if(!place)return;if(stopMarkers[i])map.removeLayer(stopMarkers[i]);stopMarkers[i]=L.marker([place.lat,place.lon],{icon:destinationIconFor(i+1)}).addTo(map).bindPopup(`<strong>${String.fromCharCode(67+i)} · Destination ${i+2}</strong><br>${safe(place.displayName)}`)});renderAdditionalDestinations()});
}
function renderTripTimeline(legs){
  journeyResults.classList.remove('journey-results','result-card');
  const destinations=legs.length;
  const rows=[];
  let totalFare=0,hasUnknownFare=false,knownFareCount=0;
  legs.forEach((leg,legIndex)=>{
    const journey=leg.data.journeys?.[0];
    if(!journey){hasUnknownFare=true;rows.push(`<div class="trip-timeline-row timeline-notice"><span class="timeline-marker">!</span><div><strong>Route information unavailable</strong><small>${safe(leg.data.message||`No supported route to ${leg.destination.name}.`)}</small></div></div>`);return}
    if(!Number.isFinite(journey.totalFare))hasUnknownFare=true;else{totalFare+=journey.totalFare;knownFareCount++}
    rows.push(`<div class="trip-timeline-row timeline-walk"><span class="timeline-marker">↗</span><div><strong>Walk to ${safe(journey.startTerminal.name)}</strong><small>${(journey.startAccessKm*1000).toFixed(0)} m to board</small></div></div>`);
    journey.rides.forEach((ride,index)=>{
      if(index){const previousRide=journey.rides[index-1],transferDistance=Number.isFinite(previousRide.toLat)&&Number.isFinite(previousRide.toLon)&&Number.isFinite(ride.fromLat)&&Number.isFinite(ride.fromLon)?gpsDistanceKm({lat:previousRide.toLat,lon:previousRide.toLon},{lat:ride.fromLat,lon:ride.fromLon}):0;const transferText=transferDistance>0.03?`Walk ${(transferDistance*1000).toFixed(0)} m to ${ride.fromName||findTerminalName(ride.from)}`:`Transfer near ${previousRide.toName||findTerminalName(previousRide.to)}`;rows.push(`<div class="trip-timeline-row timeline-transfer"><span class="timeline-marker">⇄</span><div><strong>Change rides</strong><small>${safe(transferText)}</small></div></div>`)}
      rows.push(`<div class="trip-timeline-row timeline-ride"><span class="timeline-marker">${index+1}</span><div><strong>${safe(ride.vehicleCategory)} · ${safe(ride.routeName)}</strong><small><b>Board</b> ${safe(ride.fromName||findTerminalName(ride.from))}</small>${ride.lastTripTime?`<small class="last-trip-time">Last trip from this terminal: ${safe(formatTripTime(ride.lastTripTime))}</small>`:''}${ride.resumeTripTime?`<small class="resume-trip-time">Trips resume at ${safe(formatTripTime(ride.resumeTripTime))}</small>`:''}<small><b>Get off</b> ${safe(ride.toName||findTerminalName(ride.to))}</small><small>${ride.distanceKm.toFixed(1)} km · ${ride.fare.status==='available'?`₱${ride.fare.amount.toFixed(2)} fare`:safe(ride.fare.message||'Fare unavailable')}</small>${ride.vehicleCategory==='tricycle'?`<div class="gps-tracker"><button type="button" data-gps-trip="${legIndex}:${index}">Start phone GPS fare tracking</button><small>Measures actual trip distance; fare needs a locally verified schedule.</small></div>`:''}</div></div>`);
    });
    const lastMile=journey.endAccessOptions?.includes('tricycle')?`Walk or take a tricycle from ${journey.endTerminal.name} · about ${(journey.endAccessKm*1000).toFixed(0)} m`:`Walk from ${journey.endTerminal.name} · ${(journey.endAccessKm*1000).toFixed(0)} m`;
    rows.push(`<div class="trip-timeline-row timeline-destination"><span class="timeline-marker">${String.fromCharCode(66+legIndex)}</span><div><strong>${safe(leg.destination.name)}</strong><small>${safe(lastMile)}</small><small>Destination ${legIndex+1} of ${destinations}</small></div></div>`);
  });
  const fareLabel=knownFareCount?`₱${totalFare.toFixed(2)}`:'Unavailable';
  const priorityLabels={recommended:'Recommended route through your stops',fastest:'Fastest route · fewer ride changes',fare:'Lowest fare through your stops'};
  const fareNote=hasUnknownFare?'Known fares only · some route fares are unavailable':selectedRoutePreference==='fare'?'Lowest fare routes':'Estimated total for selected route priority';
  journeyResults.innerHTML=`<div class="trip-timeline-summary"><strong>${destinations} destination${destinations===1?'':'s'}</strong><span>${safe(priorityLabels[selectedRoutePreference]||priorityLabels.recommended)}</span></div><div class="trip-fare-summary"><small>ESTIMATED TOTAL FARE</small><strong>${safe(fareLabel)}</strong><span>${safe(fareNote)}</span></div><div class="trip-timeline">${rows.join('')}</div><p class="trip-timeline-note">Individual ride fares are shown with each route step.</p>`;
  journeyResults.querySelectorAll('[data-gps-trip]').forEach(button=>button.addEventListener('click',event=>{event.stopPropagation();const [legIndex,rideIndex]=button.dataset.gpsTrip.split(':').map(Number);const journey=legs[legIndex].data.journeys[0];startGpsFareTracking(journey,journey.rides[rideIndex],button.closest('.gps-tracker'))}));
  prepareTripGuide(legs);const journeys=legs.map(leg=>leg.data.journeys?.[0]).filter(Boolean);if(journeys.length)drawTripJourneysOnMap(journeys);
}
let knownTerminals=new Map();
function findTerminalName(id){return knownTerminals.get(id)?.name||id}
function formatTripTime(value){
  const [hour,minute]=value.split(':').map(Number);
  if(!Number.isInteger(hour)||!Number.isInteger(minute))return value;
  return `${hour%12||12}:${String(minute).padStart(2,'0')} ${hour<12?'AM':'PM'}`;
}
function gpsDistanceKm(a,b){const rad=x=>x*Math.PI/180,dLat=rad(b.lat-a.lat),dLon=rad(b.lon-a.lon),v=Math.sin(dLat/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(dLon/2)**2;return 6371*2*Math.asin(Math.sqrt(v))}
async function autoRouteConnectors(origin,destination,network,vehicleMode){
  const terminals=network.terminals.filter(t=>t.verificationStatus==='verified'&&t.vehicleMode==='tricycle');
  const connectors=[];
  const requestPath=async(start,end,routeId,extra={})=>{const delay=Math.max(0,1100-(Date.now()-lastAutoRouteAt));if(delay)await new Promise(resolve=>setTimeout(resolve,delay));lastAutoRouteAt=Date.now();const coordinates=`${start.lon},${start.lat};${end.lon},${end.lat}`;let response;try{response=await fetch(`https://router.project-osrm.org/route/v1/driving/${coordinates}?alternatives=false&steps=false&geometries=geojson&overview=full`,{signal:AbortSignal.timeout(9000)})}catch{return null}if(!response.ok)return null;let payload;try{payload=await response.json()}catch{return null}const path=payload.code==='Ok'?payload.routes?.[0]:null;if(!Array.isArray(path?.geometry?.coordinates)||path.geometry.coordinates.length<2||!Number.isFinite(path.distance)||!Number.isFinite(path.duration))return null;return{routeId,geometry:path.geometry.coordinates,distanceKm:path.distance/1000,durationMinutes:path.duration/60,...extra}};
  if(vehicleMode==='all'||vehicleMode==='tricycle'){const nearOrigin=terminals.filter(t=>gpsDistanceKm(origin,{lat:Number(t.lat),lon:Number(t.lon)})<=1.5).sort((a,b)=>gpsDistanceKm(origin,a)-gpsDistanceKm(origin,b)).slice(0,1);const nearDestination=terminals.filter(t=>gpsDistanceKm(destination,{lat:Number(t.lat),lon:Number(t.lon)})<=5).sort((a,b)=>gpsDistanceKm(destination,a)-gpsDistanceKm(destination,b));const directCandidates=[...new Map([...nearOrigin,...nearDestination].map(terminal=>[terminal.id,terminal])).values()];for(const terminal of directCandidates){const connector=await requestPath({lat:Number(terminal.lat),lon:Number(terminal.lon)},destination,`tricycle-direct:${terminal.id}`);if(connector)connectors.push(connector)}}
  if(vehicleMode!=='tricycle'){
    const modeMatches=mode=>vehicleMode==='all'||mode==='mixed'||(vehicleMode==='jeepney'&&['jeepney','modernized-jeepney'].includes(mode))||mode===vehicleMode;
    const transitTargets=network.terminals.filter(t=>t.verificationStatus==='verified'&&t.vehicleMode!=='tricycle'&&modeMatches(t.vehicleMode)&&(t.serviceRoutes?.length||t.serviceEndStop||network.routes.some(route=>route.status==='published'&&route.terminalIds?.includes(t.id)))&&gpsDistanceKm(origin,{lat:Number(t.lat),lon:Number(t.lon)})>0.45&&gpsDistanceKm(origin,{lat:Number(t.lat),lon:Number(t.lon)})<=5).sort((a,b)=>gpsDistanceKm(origin,a)-gpsDistanceKm(origin,b));
    if(transitTargets.length){
      const tricycleStarts=terminals.filter(t=>gpsDistanceKm(origin,{lat:Number(t.lat),lon:Number(t.lon)})<=1.5).sort((a,b)=>gpsDistanceKm(origin,a)-gpsDistanceKm(origin,b));
      for(const source of tricycleStarts)for(const target of transitTargets){const connector=await requestPath({lat:Number(source.lat),lon:Number(source.lon)},{lat:Number(target.lat),lon:Number(target.lon)},`tricycle-transfer:${source.id}:${target.id}`,{fromTerminalId:source.id,toTerminalId:target.id});if(connector)connectors.push(connector)}
    }
  }
  return connectors;
}function startGpsFareTracking(journey,ride,container){
  if(!navigator.geolocation){toast('Phone GPS is not available in this browser.');return}
  if(!window.isSecureContext){toast('GPS tracking requires HTTPS or localhost.');return}
  container.innerHTML='<strong>GPS fare tracking</strong><span class="gps-distance">Waiting for a clear GPS fix…</span><button type="button" class="gps-stop">Stop and calculate fare</button>';
  const distance=container.querySelector('.gps-distance');let previous=null,totalKm=0,watchId=null;
  const stop=async()=>{if(watchId!==null)navigator.geolocation.clearWatch(watchId);container.querySelector('.gps-stop').disabled=true;if(totalKm<0.02){distance.textContent='Trip distance is too short to calculate.';return}distance.textContent=`Checking fare for ${totalKm.toFixed(2)} km…`;try{const response=await fetch(apiUrl('/api/fares/calculate'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({vehicleCategory:'tricycle',geographicArea:ride.geographicArea,routeId:ride.routeId,fromStopId:ride.from,toStopId:ride.to,routeDistanceKm:Number(totalKm.toFixed(3)),passengerCategory:selectedPassenger})});const fare=await response.json();if(!response.ok)throw new Error(fare.error||'Fare calculation failed.');distance.textContent=fare.status==='available'?`${totalKm.toFixed(2)} km · ₱${fare.amount.toFixed(2)} (${fare.sourceStatus})`:`${totalKm.toFixed(2)} km tracked · ${fare.message||'No locally verified LGU fare schedule is available.'}`}catch(error){distance.textContent=`${totalKm.toFixed(2)} km tracked · ${error.message}`}};
  container.querySelector('.gps-stop').onclick=stop;
  watchId=navigator.geolocation.watchPosition(position=>{const point={lat:position.coords.latitude,lon:position.coords.longitude,accuracy:position.coords.accuracy,time:position.timestamp};if(point.accuracy>60){distance.textContent='GPS accuracy is low. Waiting for a clearer fix…';return}if(previous){const segment=gpsDistanceKm(previous,point),seconds=Math.max(1,(point.time-previous.time)/1000);if(segment<0.012||segment/seconds>0.035)return;totalKm+=segment}previous=point;distance.textContent=`Tracking · ${totalKm.toFixed(2)} km · GPS accuracy ±${Math.round(point.accuracy)} m`},error=>{if(watchId!==null)navigator.geolocation.clearWatch(watchId);distance.textContent=error.code===1?'Location permission denied.':'GPS signal unavailable.'},{enableHighAccuracy:true,maximumAge:0,timeout:15000});
}
function rideMapGeometry(ride){
  const geometry=Array.isArray(ride.geometry)?ride.geometry.filter(point=>Array.isArray(point)&&Number.isFinite(Number(point[0]))&&Number.isFinite(Number(point[1]))):[];
  if(geometry.length<2)return geometry;
  const from=Number.isFinite(Number(ride.fromLat))&&Number.isFinite(Number(ride.fromLon))?{lat:Number(ride.fromLat),lon:Number(ride.fromLon)}:null;
  const to=Number.isFinite(Number(ride.toLat))&&Number.isFinite(Number(ride.toLon))?{lat:Number(ride.toLat),lon:Number(ride.toLon)}:null;
  if(!from||!to)return geometry;
  const nearestIndex=(point,line)=>line.reduce((best,coordinate,index)=>{const gap=gpsDistanceKm(point,{lat:Number(coordinate[1]),lon:Number(coordinate[0])});return gap<best.gap?{index,gap}:best},{index:0,gap:Infinity}).index;
  let path=geometry,start=nearestIndex(from,path),end=nearestIndex(to,path);
  if(start>end){path=geometry.slice().reverse();start=nearestIndex(from,path);end=nearestIndex(to,path)}
  if(start>=end)return path;
  const clipped=path.slice(start,end+1).map(point=>[Number(point[0]),Number(point[1])] );
  clipped[0]=[from.lon,from.lat];clipped[clipped.length-1]=[to.lon,to.lat];
  return clipped.length>1?clipped:geometry;
}
function drawJourneyOnMap(journey){
  journeyLayer.clearLayers();
  const points=[];const seen=new Set();
  journey.rides.forEach((ride,index)=>{
    const line=rideMapGeometry(ride).map(c=>[c[1],c[0]]);
    if(line.length>1){L.polyline(line,{color:index?'#2878db':'#167553',weight:6,opacity:.9}).addTo(journeyLayer);points.push(...line)}
    const from=knownTerminals.get(ride.from)||(index===0?journey.startTerminal:null);
    const to=knownTerminals.get(ride.to)||(index===journey.rides.length-1?journey.endTerminal:null);
    if(from&&!seen.has(from.id)){
      const transfer=index>0;seen.add(from.id);
      L.circleMarker([from.lat,from.lon],{radius:9,color:'#fff',weight:3,fillColor:transfer?'#e99a21':'#167553',fillOpacity:1})
        .bindPopup(`<strong>${transfer?'Transfer here · board next ride':'Board here'}</strong><br>${safe(from.name)}`).addTo(journeyLayer);
      points.push([from.lat,from.lon]);
    }
    if(index===journey.rides.length-1&&to&&!seen.has(to.id)){
      seen.add(to.id);
      L.circleMarker([to.lat,to.lon],{radius:9,color:'#fff',weight:3,fillColor:'#df765f',fillOpacity:1})
        .bindPopup(`<strong>Get off here</strong><br>${safe(to.name)}`).addTo(journeyLayer);
      points.push([to.lat,to.lon]);
    }
  });
  points.push([places.origin.lat,places.origin.lon],[places.destination.lat,places.destination.lon]);
  if(points.length)map.fitBounds(L.latLngBounds(points),{padding:[55,55],maxZoom:15});
}
function drawTripJourneysOnMap(journeys){
  journeyLayer.clearLayers();const points=[];const seen=new Set();
  journeys.forEach((journey,journeyIndex)=>journey.rides.forEach((ride,index)=>{
    const line=rideMapGeometry(ride).map(c=>[c[1],c[0]]);
    if(line.length>1){L.polyline(line,{color:journeyIndex%2?'#2878db':'#167553',weight:6,opacity:.88}).addTo(journeyLayer);points.push(...line)}
    for(const [id,role,lat,lon,name] of [[ride.from,'Board',ride.fromLat,ride.fromLon,ride.fromName],[ride.to,'Get off',ride.toLat,ride.toLon,ride.toName]]){if(seen.has(id))continue;const terminal=knownTerminals.get(id),point=terminal?[Number(terminal.lat),Number(terminal.lon)]:[Number(lat),Number(lon)];if(!point.every(Number.isFinite))continue;seen.add(id);L.circleMarker(point,{radius:role==='Get off'?9:8,color:'#fff',weight:3,fillColor:role==='Get off'?'#df765f':'#1678a8',fillOpacity:1}).bindPopup(`<strong>${safe(role)} here</strong><br>${safe(name||terminal?.name||'Route stop')}`).addTo(journeyLayer);points.push(point)}
  }));
  [places.origin,places.destination,...places.stops].filter(Boolean).forEach(place=>points.push([place.lat,place.lon]));
  if(points.length)map.fitBounds(L.latLngBounds(points),{padding:[55,55],maxZoom:15});
}
function updatePickerReadout(){
  if(!pickerMap)return;const center=pickerMap.getCenter();document.querySelector('#pickerCoordinates').textContent=`${center.lat.toFixed(5)}, ${center.lng.toFixed(5)}`;
}
function getCurrentLocationPlace(){
  if(cachedCurrentLocation&&Date.now()-cachedCurrentLocation.updatedAt<30000)return Promise.resolve(cachedCurrentLocation.place);
  if(currentLocationPromise)return currentLocationPromise;
  currentLocationPromise=new Promise((resolve,reject)=>{
    if(!navigator.geolocation){reject(new Error('Location services are not available in this browser.'));return}
    navigator.geolocation.getCurrentPosition(position=>{const place={name:'My location',displayName:'Current device location',lat:position.coords.latitude,lon:position.coords.longitude};cachedCurrentLocation={place,updatedAt:Date.now()};resolve(place)},error=>reject(new Error(error.code===1?'Location permission was denied. Allow location access or move the map manually.':error.code===3?'Could not get your location in time. Try again or move the map manually.':'Your location is unavailable. Check location services or move the map manually.')),{enableHighAccuracy:true,timeout:10000,maximumAge:30000});
  }).finally(()=>{currentLocationPromise=null});
  return currentLocationPromise;
}
async function centerMapOnUserLocation(){
  try{
    const place=await getCurrentLocationPlace();
    map.flyTo([place.lat,place.lon],16,{duration:1});
    if(currentMarker)map.removeLayer(currentMarker);
    currentMarker=L.circleMarker([place.lat,place.lon],{radius:8,color:'#fff',weight:3,fillColor:'#4285f4',fillOpacity:1})
      .addTo(map).bindPopup('Your location');
  }catch{
    // Keep the Pampanga fallback view when location permission is unavailable.
  }
}
centerMapOnUserLocation();
function setPickerPlace(place){
  pickerSelection=place;pickerMap.setView([place.lat,place.lon],Math.max(pickerMap.getZoom(),16));document.querySelector('#pickerLocationName').textContent=place.name;updatePickerReadout();
}
function centerPickerOnTap(event){
  pickerMap.setView(event.latlng,pickerMap.getZoom(),{animate:false});
}
async function locatePicker(){
  const sequence=++pickerOpenSequence;const button=document.querySelector('#pickerLocateMe');button.disabled=true;document.querySelector('#pickerLocationName').textContent='Finding your location…';
  try{
    const place=await getCurrentLocationPlace();if(sequence!==pickerOpenSequence||destinationPicker.hidden)return;pickerLocality=null;setPickerPlace(place);resolvePickerLocality(place,sequence);
  }catch(error){if(sequence===pickerOpenSequence&&!destinationPicker.hidden){document.querySelector('#pickerLocationName').textContent='Location unavailable';toast(error.message)}}
  finally{if(sequence===pickerOpenSequence)button.disabled=false}
}
function openLocationPicker(which){
  pickerTarget=which;if(which==='origin')pickerLocality=null;const opener=which.startsWith('stop')?document.querySelector(`[data-stop-index="${which.slice(4)}"]`):document.querySelector(`#open${which==='origin'?'Origin':'Destination'}Picker`);const location=which.startsWith('stop')?places.stops[Number(which.slice(4))]:places[which];const center=location?[location.lat,location.lon]:which==='origin'&&cachedCurrentLocation?[cachedCurrentLocation.place.lat,cachedCurrentLocation.place.lon]:map.getCenter();const zoom=location||which==='origin'&&cachedCurrentLocation?16:Math.max(map.getZoom(),14);
  if(!pickerMap){pickerMap=L.map('destinationPickerMap',{zoomControl:false}).setView(center,zoom);addMapTiles(pickerMap);L.control.zoom({position:'bottomright'}).addTo(pickerMap);pickerMap.on('moveend',()=>{const currentCenter=pickerMap.getCenter();if(pickerSelection&&Math.abs(pickerSelection.lat-currentCenter.lat)<0.00005&&Math.abs(pickerSelection.lon-currentCenter.lng)<0.00005){pickerSelection={...pickerSelection,lat:currentCenter.lat,lon:currentCenter.lng};updatePickerReadout();return}pickerSelection=null;document.querySelector('#pickerLocationName').textContent='Looking up location…';updatePickerReadout();if(pickerReverseTimer)clearTimeout(pickerReverseTimer);const sequence=pickerOpenSequence,place={lat:currentCenter.lat,lon:currentCenter.lng};pickerReverseTimer=setTimeout(()=>resolvePickerLocality(place,sequence),350)})}
  pickerMap.off('click',centerPickerOnTap);pickerMap.on('click',centerPickerOnTap);
  destinationPicker.hidden=false;destinationPicker.setAttribute('aria-hidden','false');destinationPicker.setAttribute('aria-label',`Choose ${which==='origin'?'starting point':'destination'}`);opener.setAttribute('aria-expanded','true');document.body.classList.add('picker-open');document.querySelector('#pickerLocateMe').disabled=false;destinationSearchResults.hidden=true;destinationSearchInput.value='';pickerSelection=location||(which==='origin'?cachedCurrentLocation?.place:null);pickerMap.setView(center,zoom);document.querySelector('#pickerLocationName').textContent=pickerSelection?.name||(which==='origin'?'Finding your location…':'Tap the map or move it to set your destination');updatePickerReadout();window.requestAnimationFrame(()=>pickerMap.invalidateSize());destinationSearchInput.focus();
  pickerSearchSessionToken=crypto.randomUUID();if(which==='origin'&&!location&&!cachedCurrentLocation)locatePicker();else pickerOpenSequence++;
}
function closeDestinationPicker(){
  const opener=pickerTarget.startsWith('stop')?document.querySelector(`[data-stop-index="${pickerTarget.slice(4)}"]`):document.querySelector(`#open${pickerTarget==='origin'?'Origin':'Destination'}Picker`);pickerOpenSequence++;if(pickerSearchTimer)clearTimeout(pickerSearchTimer);destinationPicker.hidden=true;destinationPicker.setAttribute('aria-hidden','true');opener?.setAttribute('aria-expanded','false');document.body.classList.remove('picker-open');document.querySelector('#pickerLocateMe').disabled=false;destinationSearchResults.hidden=true;if(pickerSearchController)pickerSearchController.abort();pickerSearchSequence++;opener?.focus();
}
document.querySelector('#openOriginPicker').addEventListener('click',()=>openLocationPicker('origin'));
document.querySelector('#openDestinationPicker').addEventListener('click',()=>openLocationPicker('destination'));
document.querySelector('#backToPlanner').addEventListener('click',backToPlanner);
document.querySelectorAll('.location-field.destination-field').forEach(field=>field.addEventListener('click',event=>{
  if(event.target.closest('.clear')||event.target.closest('.destination-picker-trigger'))return;
  field.querySelector('.destination-picker-trigger').click();
}));
document.querySelector('#closeDestinationPicker').addEventListener('click',closeDestinationPicker);
document.querySelector('#confirmDestination').addEventListener('click',async()=>{
  if(!pickerMap)return;const button=document.querySelector('#confirmDestination'),center=pickerMap.getCenter();let selection=pickerSelection;
  if(!selection?.name||selection.name==='Map pin'){
    button.disabled=true;button.textContent='Finding place…';
    try{selection=await requestPlaceApi('reverse',{lat:center.lat,lon:center.lng});document.querySelector('#pickerLocationName').textContent=selection.name||selection.locality||'Dropped pin'}
    catch{selection={};toast('Could not find a nearby place name. The pin will use its coordinates.')}
    finally{button.disabled=false;button.textContent='Confirm location'}
  }
  const fallbackName=selection?.name||selection?.locality||'Dropped pin';const place={name:fallbackName,displayName:selection?.displayName||selection?.locality||`Dropped pin · ${center.lat.toFixed(5)}, ${center.lng.toFixed(5)}`,lat:center.lat,lon:center.lng,locality:selection?.locality||(pickerTarget==='origin'&&selection?.name==='My location'?pickerLocality:null)};
  selectPlace(pickerTarget,place);closeDestinationPicker();if(pickerTarget==='origin'&&!place.locality&&place.name!=='My location')resolvePickerLocality(place,pickerOpenSequence);
});
document.querySelector('#pickerLocateMe').addEventListener('click',locatePicker);
getCurrentLocationPlace().catch(()=>{});
async function searchPickerPlaces(query){
  if(pickerSearchController)pickerSearchController.abort();
  const sequence=++pickerSearchSequence;
  if(query.length<2){destinationSearchResults.hidden=true;destinationSearchResults.replaceChildren();return}
  pickerSearchController=new AbortController();destinationSearchResults.hidden=false;destinationSearchResults.innerHTML='<div class="picker-search-message">Searching nearby places…</div>';
  try{
    const center=pickerMap.getCenter();
    const centerPlace={lat:center.lat,lon:center.lng};
    const nearOrigin=places.origin&&gpsDistanceKm(centerPlace,places.origin)<35;
    const proximity={lat:center.lat,lng:center.lng};
    const locality=nearOrigin?(places.origin?.locality||pickerLocality):(pickerTarget==='origin'?(pickerSelection?.locality||pickerLocality):null);
    const searchResponse=await fetchPlaceSuggestions(query,pickerSearchController.signal,[proximity.lat,proximity.lng],pickerSearchSessionToken,locality);if(sequence!==pickerSearchSequence)return;
    const found=searchResponse.suggestions||[];
    const providerWarning=searchResponse.warning?`<div class="picker-search-message">${safe(searchResponse.warning)}</div>`:'';
    if(!found.length){destinationSearchResults.innerHTML=providerWarning+'<div class="picker-search-message">No matching places found near this map area. Try adding the city or town, or move the map closer to the place.</div>';return}
    const reverseLocality=pickerTarget==='origin'&&!pickerLocality?(await pickerLocalityPromise.catch(()=>null))?.locality:null;
    const effectiveLocality=locality||(pickerTarget==='origin'?(pickerSelection?.locality||pickerLocality||reverseLocality):places.origin?.locality);const ranked=prioritizePickerLocality(found,effectiveLocality);
    destinationSearchResults.innerHTML=providerWarning+ranked.map((place,index)=>{const sameCity=effectiveLocality&&place.locality?.toLocaleLowerCase()===effectiveLocality.toLocaleLowerCase();const distanceLabel=Number.isFinite(place.distance)&&place.distance>20000?' · Farther away':effectiveLocality&&place.locality&&!sameCity?' · Outside your city':'';const sourceLabel=place.source==='openstreetmap'?'OpenStreetMap':'Mapbox';return`<button type="button" class="picker-search-result" role="option" data-index="${index}"><strong>${safe(place.name)}${sameCity?' · In your city':''}</strong><span>${safe(place.displayName)} · ${sourceLabel}${distanceLabel}</span></button>`}).join('')+'<div class="picker-search-attribution">Place data: © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a> · Vela Philippines POI pack</div>';
    destinationSearchResults.querySelectorAll('[data-index]').forEach(button=>{
      button.addEventListener('mousedown',event=>event.preventDefault());
      button.addEventListener('click',async()=>{
      const suggestion=ranked[Number(button.dataset.index)];button.disabled=true;button.querySelector('span').textContent='Loading location…';
      try{
        const place=await retrievePickerPlace(suggestion,pickerSearchController.signal,pickerSearchSessionToken);if(sequence!==pickerSearchSequence)return;
        if(!place)throw new Error('The place provider did not return coordinates for that result.');
        pickerSearchSessionToken=crypto.randomUUID();destinationSearchResults.hidden=true;setPickerPlace(place);
      }catch(error){if(error.name!=='AbortError'&&sequence===pickerSearchSequence){button.disabled=false;button.querySelector('span').textContent=suggestion.displayName;toast(error.message)}}
      });
    });
  }catch(error){if(error.name==='AbortError')return;if(sequence===pickerSearchSequence){destinationSearchResults.innerHTML=`<div class="picker-search-message">${safe(error.message==='Failed to fetch'?'Place search is unreachable. Check your connection and try again.':error.message)}</div>`}}
}
function hidePickerSuggestionsWhenUnfocused(){
  window.setTimeout(()=>{
    const activeElement=document.activeElement;
    if(destinationSearchInput.matches(':focus')||destinationSearchResults.contains(activeElement)||document.querySelector('.destination-search').contains(activeElement))return;
    if(pickerSearchTimer)clearTimeout(pickerSearchTimer);
    if(pickerSearchController)pickerSearchController.abort();
    pickerSearchSequence++;destinationSearchResults.hidden=true;
  },0);
}
destinationSearchInput.addEventListener('blur',hidePickerSuggestionsWhenUnfocused);
destinationSearchInput.addEventListener('input',()=>{
  if(pickerSearchTimer)clearTimeout(pickerSearchTimer);
  if(pickerSearchController)pickerSearchController.abort();
  pickerSearchSequence++;
  const query=destinationSearchInput.value.trim();
  if(query.length<2){destinationSearchResults.hidden=true;destinationSearchResults.replaceChildren();return}
  pickerSearchTimer=setTimeout(()=>searchPickerPlaces(query),300);
});
document.querySelector('#destinationSearchForm').addEventListener('submit',async event=>{
  event.preventDefault();if(pickerSearchTimer)clearTimeout(pickerSearchTimer);await searchPickerPlaces(destinationSearchInput.value.trim());
});
document.querySelectorAll('[data-clear]').forEach(button=>button.addEventListener('click',()=>{
  const id=button.dataset.clear;document.querySelector(`#${id}`).value='';places[id]=null;if(id==='origin')pickerLocality=null;button.style.display='none';document.querySelector(`#${id}Label`).textContent=id==='origin'?'Choose starting point':'Where do you want to go?';document.querySelector(`#open${id==='origin'?'Origin':'Destination'}Picker`).classList.remove('has-destination');
  if(id==='origin'&&originMarker){map.removeLayer(originMarker);originMarker=null}if(id==='destination'&&destinationMarker){map.removeLayer(destinationMarker);destinationMarker=null}
}));
document.querySelector('#addDestination').addEventListener('click',()=>{
  if(places.stops.length>=2){toast('You can add up to 3 destinations.');return}
  places.stops.push(null);renderAdditionalDestinations();
});
destinationPicker.addEventListener('keydown',event=>{if(event.key==='Escape')closeDestinationPicker()});
document.querySelector('#swap').onclick=()=>{
  const a=originInput.value,b=destinationInput.value;originInput.value=b;destinationInput.value=a;[places.origin,places.destination]=[places.destination,places.origin];
  const marker=originMarker;originMarker=destinationMarker;destinationMarker=marker;
  if(originMarker)originMarker.setIcon(destinationIconFor(0));if(destinationMarker)destinationMarker.setIcon(originIcon);
  pickerLocality=places.origin?.locality||null;
  document.querySelector('#originLabel').textContent=places.origin?.name||'Choose starting point';
  document.querySelector('#openOriginPicker').classList.toggle('has-destination',Boolean(places.origin));
  document.querySelector('#destinationLabel').textContent=places.destination?.name||'Where do you want to go?';
  document.querySelector('#openDestinationPicker').classList.toggle('has-destination',Boolean(places.destination));
  originInput.parentElement.querySelector('.clear').style.display=originInput.value?'block':'none';
  destinationInput.parentElement.querySelector('.clear').style.display=destinationInput.value?'block':'none';
  if(places.origin||places.destination){const pts=[places.origin,places.destination].filter(Boolean).map(p=>[p.lat,p.lon]);if(pts.length)map.fitBounds(pts,{padding:[60,60],maxZoom:15})}
};
document.querySelector('#tripForm').onsubmit=async e=>{e.preventDefault();
  if(!places.origin){openLocationPicker('origin');return}if(!places.destination){openLocationPicker('destination');return}const missingStop=places.stops.findIndex(place=>!place);if(missingStop>=0){openLocationPicker(`stop${missingStop}`);return}
  if(!originInput.value.trim()||!destinationInput.value.trim()){toast('Add both a starting point and destination.');return}
  journeyLayer.clearLayers();showRouteResults();document.querySelector('#routeLegend').hidden=true;
  try{
    const {network,fares}=await loadOfflinePackage();
    knownTerminals=new Map(network.terminals.map(t=>[t.id,t]));
    const destinations=[places.destination,...places.stops];const legResults=[];
    for(let index=0;index<destinations.length;index++){
      const legOrigin=index===0?places.origin:destinations[index-1],legDestination=destinations[index];
      renderRouteLoading('Building your trip details',`Checking available routes and fares to ${legDestination.name}…`,index+1,destinations.length);
      const routeInput={origin:legOrigin,destination:legDestination,vehicleMode:selectedMode,passengerCategory:selectedPassenger,routePreference:selectedRoutePreference};
      let data;
      if(navigator.onLine){
        const connectors=await autoRouteConnectors(legOrigin,legDestination,network,selectedMode);
        try{const response=await fetch(apiUrl('/api/journeys/search'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...routeInput,autoRouteConnectors:connectors})});const payload=await response.json();if(!response.ok)throw new Error(payload.error||'Route search failed.');data=payload}catch(error){const searchJourneys=await localPlannerPromise;if(!searchJourneys)throw error;data=searchJourneys(routeInput,network,fares.rules,{accessRadiusKm:1.5,maxRides:3})}
      }else{const searchJourneys=await localPlannerPromise;if(!searchJourneys)throw new Error('Offline trip planner is not available yet. Reconnect once and reload Wer2Go.');data=searchJourneys(routeInput,network,fares.rules,{accessRadiusKm:1.5,maxRides:3})}
      legResults.push({origin:legOrigin,destination:legDestination,data});
    }
    renderTripTimeline(legResults);
  }catch(error){journeyResults.classList.remove('journey-results','result-card');journeyResults.innerHTML=`<div class="route-loading-error"><strong>Route breakdown unavailable</strong><span>${safe(error.message)}</span></div>`}
};
document.querySelector('#locateMap').onclick=locate;
async function locate(){try{const place=await getCurrentLocationPlace();map.flyTo([place.lat,place.lon],16);if(currentMarker)map.removeLayer(currentMarker);currentMarker=L.circleMarker([place.lat,place.lon],{radius:8,color:'#fff',weight:3,fillColor:'#4285f4',fillOpacity:1}).addTo(map).bindPopup('Your location')}catch(error){toast(error.message)}}
document.querySelector('#zoomIn')?.addEventListener('click',()=>map.zoomIn());document.querySelector('#zoomOut')?.addEventListener('click',()=>map.zoomOut());
document.querySelectorAll('.nav-item').forEach(button=>button.onclick=async()=>{document.querySelectorAll('.nav-item').forEach(b=>b.classList.toggle('active',b===button));if(button.dataset.tab==='history'){toast('Trip history is not available yet.');return}if(button.dataset.tab==='matrix'){try{const data=await fetch(apiUrl('/api/fares')).then(r=>r.json());result.innerHTML=data.rules?.length?'<strong>Current published fare guides</strong>'+data.rules.map(r=>{const file=r.vehicleCategory==='traditional-jeepney'?'Traditional-PUJ.pdf':r.vehicleCategory==='modernized-jeepney'?'Modern-PUJ.pdf':null;return`<div class="candidate-terminal"><span><b>${safe(r.vehicleCategory)} · ${safe(r.geographicArea)}</b><small>First 4 km ₱${safe(r.minimumFare)} · succeeding km ₱${safe(r.succeedingDistanceRate)} · student, senior, and PWD fares: 20% discount · nearest ₱0.25 · effective ${safe(r.effectiveFrom)}</small><small>${file?`<a href="/public/fare-guides/${file}" target="_blank" rel="noreferrer">View source fare matrix</a>`:safe(r.sourceReference)}</small></span></div>`}).join(''):'<strong>No current fare rules published</strong><p class="subtle">Fare details appear when official or locally verified rules are approved.</p>'}catch{toast('Fare guide is unavailable right now.')}}});
const themeToggle=document.querySelector('#themeToggle');
function updateThemeToggle(){
  const dark=document.body.classList.contains('dark');
  themeToggle.textContent=dark?'Light':'Dark';
  themeToggle.setAttribute('aria-label',dark?'Switch to light mode':'Switch to dark mode');
  themeToggle.title=dark?'Switch to light mode':'Switch to dark mode';
}
if(localStorage.getItem('wer2go-theme')==='dark')document.body.classList.add('dark');
updateThemeToggle();
themeToggle.onclick=()=>{
  const dark=document.body.classList.toggle('dark');
  localStorage.setItem('wer2go-theme',dark?'dark':'light');
  updateThemeToggle();
};
