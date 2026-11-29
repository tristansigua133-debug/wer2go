const $ = (s) => document.querySelector(s);
const api = async (url, options={}) => {
  const response = await fetch(url, options); const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`); return data;
};
function toast(message) { const el=$('#toast'); el.textContent=message; el.classList.add('show'); setTimeout(()=>el.classList.remove('show'),3200); }
const esc = (v='') => String(v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const terminalServiceRoutes = terminal => Array.isArray(terminal.serviceRoutes)
  ? terminal.serviceRoutes
  : terminal.serviceEndStop ? [{id:'legacy',endStop:terminal.serviceEndStop,segments:terminal.serviceSegments||[]}] : [];
const formatLastTripTime = value => {
  if (!value) return '';
  const [hour, minute] = value.split(':').map(Number);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return '';
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
};
function ensureLastTripTimeField(form) {
  if (form.elements.lastTripTime) return;
  form.querySelector('.grid').append($('#terminalTripTimesFields').content.cloneNode(true));
}
async function refreshMapboxStatus(){
  const status=$('#mapboxTokenStatus');
  try{
    const data=await api('/api/admin/mapbox-token');
    status.textContent=data.configured?'Mapbox token is configured.':'No Mapbox token configured.';
  }catch(error){status.textContent=error.message}
}
let routePickerMap=null,routeLayer=null,routePoints=[],routeStartPoint=null,routeEndPoint=null,routeViaPoints=[],routePickMode=null,routeFinished=false,routeRoadDistanceKm=null,routeRoadDurationMinutes=null,terminalPickerMap=null,terminalPickerMarker=null,terminalEndMarker=null,terminalServiceLayer=null,terminalPickMode='origin',terminalOriginPoint=null,terminalEndPoint=null,terminalViaPoints=[],terminalServicePath=null;
function addAdminMapTiles(map){L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap contributors'}).addTo(map)}
function routeDistanceKm(points){let total=0;for(let i=1;i<points.length;i++){const [lon1,lat1]=points[i-1],[lon2,lat2]=points[i],rad=x=>x*Math.PI/180;const dLat=rad(lat2-lat1),dLon=rad(lon2-lon1),a=Math.sin(dLat/2)**2+Math.cos(rad(lat1))*Math.cos(rad(lat2))*Math.sin(dLon/2)**2;total+=6371*2*Math.asin(Math.sqrt(a))}return total}
async function previewRoadPath(start,viaPoints,end){
  const coordinates=[start,...viaPoints,end].map(point=>`${point.lng},${point.lat}`).join(';');
  let response;try{response=await fetch(`https://router.project-osrm.org/route/v1/driving/${coordinates}?alternatives=false&steps=false&geometries=geojson&overview=full`)}catch{throw new Error('The browser could not reach the road routing service. Check internet access and try again.')}
  let result;try{result=await response.json()}catch{throw new Error(`Road routing service returned an unreadable response (${response.status}).`)}
  if(!response.ok||result.code!=='Ok')throw new Error(result.message||`Road routing service returned ${response.status}.`);
  const route=result.routes?.[0];if(!route?.geometry?.coordinates||route.geometry.coordinates.length<2)throw new Error('No drivable road route could be found through those points.');
  return{geometry:route.geometry.coordinates,distanceKm:Number((route.distance/1000).toFixed(3)),durationMinutes:Number((route.duration/60).toFixed(1)),source:'OSRM driving route suggestion'}
}
function refreshRouteMap(){
  if(!routePickerMap)return;
  routeLayer.clearLayers();
  if(routeStartPoint)L.circleMarker([routeStartPoint.lat,routeStartPoint.lng],{radius:9,color:'#fff',weight:3,fillColor:'#147450',fillOpacity:1}).bindPopup(`<strong>Start · ${esc($('#startStopName').value||'terminal')}</strong>`).addTo(routeLayer);
  if(routeEndPoint)L.circleMarker([routeEndPoint.lat,routeEndPoint.lng],{radius:9,color:'#fff',weight:3,fillColor:'#d86d59',fillOpacity:1}).bindPopup(`<strong>End · ${esc($('#endStopName').value||'stop')}</strong>`).addTo(routeLayer);
  routeViaPoints.forEach((point,index)=>L.circleMarker([point.lat,point.lng],{radius:8,color:'#fff',weight:3,fillColor:'#2878db',fillOpacity:1}).bindPopup(`<strong>Via point ${index+1}</strong>`).addTo(routeLayer));
  if(routePoints.length>1){const latlngs=routePoints.map(([lon,lat])=>[lat,lon]);L.polyline(latlngs,{color:'#167553',weight:5}).addTo(routeLayer);for(const point of routePoints.slice(1,-1))L.circleMarker([point[1],point[0]],{radius:4,color:'#fff',weight:2,fillColor:'#2878db',fillOpacity:1}).addTo(routeLayer)}
  const bounds=[];if(routeStartPoint)bounds.push([routeStartPoint.lat,routeStartPoint.lng]);if(routeEndPoint)bounds.push([routeEndPoint.lat,routeEndPoint.lng]);routeViaPoints.forEach(point=>bounds.push([point.lat,point.lng]));if(routePoints.length>1)bounds.push(...routePoints.map(([lon,lat])=>[lat,lon]));
  if(bounds.length>1)routePickerMap.fitBounds(L.latLngBounds(bounds),{padding:[35,35],maxZoom:15});else if(routeStartPoint)routePickerMap.setView([routeStartPoint.lat,routeStartPoint.lng],15);else if(routeEndPoint)routePickerMap.setView([routeEndPoint.lat,routeEndPoint.lng],15);
  $('#routeStartStatus').textContent=routeStartPoint?`${routeStartPoint.lat.toFixed(5)}, ${routeStartPoint.lng.toFixed(5)}`:'Start location not selected';$('#routeEndStatus').textContent=routeEndPoint?`${routeEndPoint.lat.toFixed(5)}, ${routeEndPoint.lng.toFixed(5)}`:'End location not selected';
  $('#routePathStatus').textContent=!routeStartPoint||!routeEndPoint?'Pick a start and end point first.':routeFinished?`Road route suggested · ${routeRoadDistanceKm.toFixed(2)} km · about ${Math.round(routeRoadDurationMinutes)} min${routeViaPoints.length?` · follows ${routeViaPoints.length} point(s)`:''}`:routeViaPoints.length?`${routeViaPoints.length} via point(s) set in order · find the road path.`:'Choose both points, then find a road path.';
}
function resetRoutePath(){routePoints=[];routeFinished=false;routeRoadDistanceKm=null;routeRoadDurationMinutes=null;refreshRouteMap()}
function updateRouteTypeFields(){
  const form=$('#routeForm'),isTricycle=form.elements.vehicleMode.value==='tricycle';
  form.classList.toggle('tricycle-mode',isTricycle);
  document.querySelectorAll('#routeForm .route-end-only').forEach(element=>{element.hidden=isTricycle;element.style.display=isTricycle?'none':''});
  document.querySelectorAll('#routeForm .resume-time-field').forEach(element=>{element.hidden=isTricycle;element.style.display=isTricycle?'none':''});
  form.elements.endStopName.required=!isTricycle;
  if(isTricycle)form.elements.resumeTripTime.value='';
  if(isTricycle){form.elements.endStopName.value='';routeEndPoint=null;routeViaPoints=[];resetRoutePath();routePickMode=null;$('#routePathStatus').textContent='Tricycles only need the boarding terminal. The commuter destination is selected during trip search.'}
}
function initializeRoutePicker(){
  if(!window.L||!$('#routePickerMap'))return;
  routePickerMap=L.map('routePickerMap').setView([15.032,120.684],12);addAdminMapTiles(routePickerMap);routeLayer=L.layerGroup().addTo(routePickerMap);
  routePickerMap.on('click',event=>{const point={lat:event.latlng.lat,lng:event.latlng.lng};if(routePickMode==='start'){routeStartPoint=point;routeViaPoints=[];routePickMode=null;$('#pickRouteStart').classList.remove('active');resetRoutePath();return}if(routePickMode==='end'){routeEndPoint=point;routeViaPoints=[];routePickMode=null;$('#pickRouteEnd').classList.remove('active');resetRoutePath();return}if(routePickMode==='via'){routeViaPoints.push(point);routePickMode=null;$('#addRouteVia').classList.remove('active');resetRoutePath()}});
  $('#pickRouteStart').onclick=()=>{routePickMode='start';$('#pickRouteStart').classList.add('active');$('#pickRouteEnd').classList.remove('active');$('#addRouteVia').classList.remove('active');toast('Click the map where the ride starts.')};
  $('#pickRouteEnd').onclick=()=>{routePickMode='end';$('#pickRouteEnd').classList.add('active');$('#pickRouteStart').classList.remove('active');$('#addRouteVia').classList.remove('active');toast('Click the map where the ride ends.')};
  $('#addRouteVia').onclick=()=>{if(!routeStartPoint||!routeEndPoint){toast('Pick start and end points before adding a via point.');return}routePickMode='via';$('#addRouteVia').classList.add('active');$('#pickRouteStart').classList.remove('active');$('#pickRouteEnd').classList.remove('active');toast('Click the map where the route should pass. Add as many points as needed.')};
  $('#removeLastRouteVia').onclick=()=>{if(routeViaPoints.length){routeViaPoints.pop();resetRoutePath()}};
  $('#startStopName').addEventListener('input',refreshRouteMap);$('#endStopName').addEventListener('input',refreshRouteMap);
  $('#buildRoutePath').onclick=async()=>{if(!routeStartPoint||!routeEndPoint){toast('Pick both route endpoints on the map first.');return}const button=$('#buildRoutePath');button.disabled=true;button.textContent='Finding road path…';try{const suggestion=await previewRoadPath(routeStartPoint,routeViaPoints,routeEndPoint);routePoints=suggestion.geometry;routeRoadDistanceKm=suggestion.distanceKm;routeRoadDurationMinutes=suggestion.durationMinutes;routeFinished=true;refreshRouteMap()}catch(error){toast(error.message)}finally{button.disabled=false;button.textContent='Find road path'}};
  $('#clearRoutePath').onclick=()=>{routeViaPoints=[];routePickMode=null;$('#addRouteVia').classList.remove('active');resetRoutePath()};
}
function initializeTerminalPicker(){
  if(!window.L||!$('#terminalPickerMap'))return;
  if(!terminalPickerMap){
    const center=routePickerMap?.getCenter()||[15.032,120.684];
    terminalPickerMap=L.map('terminalPickerMap').setView(center,13);
    addAdminMapTiles(terminalPickerMap);
    terminalServiceLayer=L.layerGroup().addTo(terminalPickerMap);
    terminalPickerMap.on('click',event=>{
      const lat=event.latlng.lat,lon=event.latlng.lng,form=$('#addTerminalForm'),point={lat,lng:lon};
      if(terminalPickMode==='via'){
        terminalViaPoints.push(point);
        terminalServicePath=null;
        terminalPickMode=null;
        $('#addTerminalVia').classList.remove('active');
        refreshTerminalPathLayer();
        $('#terminalMapStatus').textContent=`Path point ${terminalViaPoints.length} added. Add another point or find the road path.`;
        return;
      }
      if(terminalPickMode!=='end'&&terminalPickMode!=='origin')return;
      terminalServicePath=null;
      if(terminalPickMode==='end'){
        terminalEndPoint=point;
        form.elements.endLat.value=lat.toFixed(6);
        form.elements.endLon.value=lon.toFixed(6);
        if(terminalEndMarker)terminalPickerMap.removeLayer(terminalEndMarker);
        terminalEndMarker=L.marker([lat,lon]).addTo(terminalPickerMap);
        terminalPickMode=null;
        refreshTerminalPathLayer();
        $('#terminalMapStatus').textContent=`Trip end point selected: ${lat.toFixed(5)}, ${lon.toFixed(5)}. Find the road path next.`;
      }else if(terminalPickMode==='origin'){
        terminalOriginPoint=point;
        form.elements.lat.value=lat.toFixed(6);
        form.elements.lon.value=lon.toFixed(6);
        if(terminalPickerMarker)terminalPickerMap.removeLayer(terminalPickerMarker);
        terminalPickerMarker=L.marker([lat,lon]).addTo(terminalPickerMap);
        terminalPickMode=null;
        refreshTerminalPathLayer();
        $('#terminalMapStatus').textContent=`Terminal location selected: ${lat.toFixed(5)}, ${lon.toFixed(5)}. Choose the trip end point next.`;
      }
    });
  }
  setTimeout(()=>terminalPickerMap.invalidateSize(),80);
}
function refreshTerminalPathLayer(){
  if(!terminalServiceLayer)return;
  terminalServiceLayer.clearLayers();
  terminalViaPoints.forEach((point,index)=>L.circleMarker([point.lat,point.lng],{radius:8,color:'#fff',weight:3,fillColor:'#2878db',fillOpacity:1}).bindPopup(`<strong>Path point ${index+1}</strong>`).addTo(terminalServiceLayer));
  if(terminalServicePath?.geometry?.length>1)L.polyline(terminalServicePath.geometry.map(([lon,lat])=>[lat,lon]),{color:'#167553',weight:5}).addTo(terminalServiceLayer);
}
function updateTerminalPathFields(){const form=$('#addTerminalForm'),isTricycle=form.elements.vehicleMode.value==='tricycle';document.querySelectorAll('#addTerminalDialog .terminal-route-only').forEach(el=>el.hidden=isTricycle);document.querySelectorAll('#addTerminalDialog .resume-time-field').forEach(el=>el.hidden=isTricycle);form.elements.endStopName.required=!isTricycle;form.elements.endLat.required=!isTricycle;form.elements.endLon.required=!isTricycle;if(isTricycle){form.elements.resumeTripTime.value='';form.elements.endStopName.value='';form.elements.endLat.value='';form.elements.endLon.value='';terminalEndPoint=null;terminalViaPoints=[];terminalServicePath=null;if(terminalEndMarker&&terminalPickerMap){terminalPickerMap.removeLayer(terminalEndMarker);terminalEndMarker=null}if($('#addTerminalVia'))$('#addTerminalVia').classList.remove('active');refreshTerminalPathLayer();$('#terminalMapStatus').textContent='Tricycles can travel to your selected destination. Choose the terminal location; the app will find a road path for each search.'}else if(!terminalOriginPoint)$('#terminalMapStatus').textContent='Choose the terminal and trip end point on the map, then find the fastest road path.'}
function openAddTerminalDialog(){const dialog=$('#addTerminalDialog'),form=$('#addTerminalForm');ensureLastTripTimeField(form);form.reset();form.elements.id.value='';form.elements.serviceRouteId.value='';$('#addTerminalDialog h2').textContent='Add individual terminal';$('#saveAddTerminal').textContent='Add and approve terminal';terminalOriginPoint=null;terminalEndPoint=null;terminalViaPoints=[];terminalServicePath=null;terminalPickMode='origin';$('#addTerminalVia').classList.remove('active');if(terminalServiceLayer)terminalServiceLayer.clearLayers();if(terminalPickerMarker){terminalPickerMap.removeLayer(terminalPickerMarker);terminalPickerMarker=null}if(terminalEndMarker){terminalPickerMap.removeLayer(terminalEndMarker);terminalEndMarker=null}updateTerminalPathFields();dialog.showModal();initializeTerminalPicker()}
function openTerminalPathEditor(terminal,serviceRouteId=null){
  if(!terminal)return;
  const origin={lat:Number(terminal.lat),lng:Number(terminal.lon)};
  if(!Number.isFinite(origin.lat)||Math.abs(origin.lat)>90||!Number.isFinite(origin.lng)||Math.abs(origin.lng)>180){toast('This terminal has invalid coordinates. Edit its location before opening the trip path.');return}
  openAddTerminalDialog();
  const form=$('#addTerminalForm');
  form.elements.id.value=terminal.id;
  const serviceRoutes=Array.isArray(terminal.serviceRoutes)?terminal.serviceRoutes:terminal.serviceEndStop?[{id:'legacy',endStop:terminal.serviceEndStop,segments:terminal.serviceSegments||[]}]:[];
  const serviceRoute=serviceRouteId?serviceRoutes.find(route=>route.id===serviceRouteId):null;
  if(serviceRouteId&&!serviceRoute){toast('This terminal route could not be found. Refresh the terminal list and try again.');$('#addTerminalDialog').close();return}
  form.elements.serviceRouteId.value=serviceRoute?.id||'';
  for(const key of ['name','area'])form.elements[key].value=terminal[key]??'';
  form.elements.vehicleMode.value=serviceRoute?.vehicleMode||terminal.vehicleMode||'jeepney';
  updateTerminalPathFields();
  form.elements.lat.value=origin.lat.toFixed(6);
  form.elements.lon.value=origin.lng.toFixed(6);
  terminalOriginPoint=origin;
  terminalPickerMarker=L.marker([origin.lat,origin.lng]).addTo(terminalPickerMap);

  form.elements.allowDropOff.checked=serviceRoute?serviceRoute.allowDropOff===true:true;
  form.elements.resumeTripTime.value=terminal.resumeTripTime||'';
  const endStop=serviceRoute?.endStop;
  const endLat=Number(endStop?.lat),endLon=Number(endStop?.lon);
  const hasValidEndStop=Boolean(endStop?.name)&&endStop.lat!=null&&endStop.lon!=null&&Number.isFinite(endLat)&&Math.abs(endLat)<=90&&Number.isFinite(endLon)&&Math.abs(endLon)<=180;
  if(form.elements.vehicleMode.value!=='tricycle'&&hasValidEndStop){
    terminalEndPoint={lat:endLat,lng:endLon};
    form.elements.endStopName.value=endStop.name;
    form.elements.endLat.value=endLat.toFixed(6);
    form.elements.endLon.value=endLon.toFixed(6);
    terminalEndMarker=L.marker([endLat,endLon]).addTo(terminalPickerMap);
    const segment=serviceRoute?.segments?.[0];
    const validGeometry=Array.isArray(segment?.geometry)&&segment.geometry.length>=2&&segment.geometry.every(point=>Array.isArray(point)&&point.length>=2&&Number.isFinite(Number(point[0]))&&Number.isFinite(Number(point[1])));
    const savedViaPoints=Array.isArray(segment?.viaPoints)?segment.viaPoints.map(point=>({lat:Number(point.lat),lng:Number(point.lon)})).filter(point=>Number.isFinite(point.lat)&&Math.abs(point.lat)<=90&&Number.isFinite(point.lng)&&Math.abs(point.lng)<=180):[];
    terminalViaPoints=savedViaPoints;
    if(validGeometry&&Number.isFinite(segment.distanceKm)&&segment.distanceKm>0){
      terminalServicePath={distanceKm:segment.distanceKm,geometry:segment.geometry};
    }
  }
  refreshTerminalPathLayer();
  terminalPickMode=form.elements.vehicleMode.value==='tricycle'?'origin':'end';
  $('#terminalMapStatus').textContent=form.elements.vehicleMode.value==='tricycle'
    ?'Tricycles can travel to your selected destination. The app will find a road path for each search.'
    :hasValidEndStop
      ?terminalServicePath?'Edit the trip end point or road path, then save.':'Trip end point is set. Find its road path, then save.'
      :'Choose the trip end point on the map, find its road path, then save.';
  $('#addTerminalDialog h2').textContent=serviceRoute?`Edit route to ${serviceRoute.endStop.name}`:serviceRoutes.length?`Add another route from ${terminal.name}`:`Add trip path from ${terminal.name}`;
  $('#saveAddTerminal').textContent=form.elements.vehicleMode.value==='tricycle'?'Save and approve terminal':serviceRoute?'Save and publish route':'Add and publish route';
  terminalPickerMap.fitBounds(L.latLngBounds(terminalEndPoint?[terminalOriginPoint,terminalEndPoint]:[terminalOriginPoint]),{padding:[35,35],maxZoom:15});
}async function refresh() {
  try {
    const data=await api('/api/admin/records');
    $('#documents').innerHTML=data.documents.length?data.documents.map(d=>`<article class="record"><div class="record-head"><div><h3>${esc(d.filename)}</h3><div class="meta">${esc(d.vehicleCategory||'Category not set')} · ${esc(d.geographicArea||'Area not set')} · ${Math.ceil(d.sizeBytes/1024)} KB<br>Publication: ${esc(d.publicationDate||'missing')} · Effective: ${esc(d.effectiveDate||'missing')} · Extraction: ${esc(d.extractionStatus)}</div></div><span class="badge">${esc(d.status)}</span></div><div class="candidate"><strong>${d.suggestions.length} fare candidate(s)</strong>${d.suggestions.length?d.suggestions.map(s=>`<div>${esc(s.kind)}: ₱${esc(s.amount)} ${esc(s.unit)} <span class="meta">(${esc(s.excerpt)})</span></div>`).join(''):' · none detected; enter values manually from the source.'}</div>${d.extractedText?`<details class="source-text"><summary>Review extracted text preview</summary><p>${esc(d.extractedText.slice(0,5000))}</p></details>`:''}<div class="record-actions"><button data-file="${esc(d.id)}">Open original PDF</button><button data-doc="${esc(d.id)}">Edit document metadata</button></div></article>`).join(''):'<div class="empty">No fare documents imported.</div>';
    $('#documentSelect').innerHTML='<option value="">No linked document</option>'+data.documents.map(d=>`<option value="${esc(d.id)}">${esc(d.filename)} (${esc(d.status)})</option>`).join('');
    $('#rules').innerHTML=data.rules.length?data.rules.map(r=>`<article class="record"><div class="record-head"><div><h3>${esc(r.vehicleCategory)} · ${esc(r.geographicArea)}${r.routeName?' · '+esc(r.routeName):''}</h3><div class="meta">${esc(r.sourceType)} / ${esc(r.fareType||'matrix')} · ${esc(r.sourceStatus||'status assigned at approval')} · Effective ${esc(r.effectiveFrom)} to ${esc(r.effectiveTo||'open')} · Min ₱${esc(r.minimumFare??'—')} · Succeeding ₱${esc(r.succeedingDistanceRate??'—')}/km<br>Source: ${esc(r.sourceReference||r.documentId||'Not specified')} · ${r.fareBands?.length||0} matrix/band rows</div></div><span class="badge ${esc(r.status)}">${esc(r.status)}</span></div>${r.verificationStatus==='draft'?`<div class="record-actions"><button class="edit-rule" data-rule="${esc(r.id)}">Correct draft</button><button class="publish" data-rule="${esc(r.id)}">Approve and publish</button><span class="meta">Review source values, dates, geography, and discounts before publishing.</span></div>`:''}</article>`).join(''):'<div class="empty">No fare rules created.</div>';
    $('#documents').querySelectorAll('[data-doc]').forEach(b=>b.onclick=()=>editDocument(data.documents.find(d=>d.id===b.dataset.doc)));
    $('#documents').querySelectorAll('[data-file]').forEach(b=>b.onclick=async()=>{try{const response=await fetch(`/api/admin/documents/${b.dataset.file}/file`);if(!response.ok)throw new Error((await response.json()).error||'Could not open PDF');const blob=await response.blob();window.open(URL.createObjectURL(blob),'_blank','noopener')}catch(e){toast(e.message)}});
    $('#rules').querySelectorAll('.edit-rule').forEach(b=>b.onclick=()=>editRule(data.rules.find(r=>r.id===b.dataset.rule)));
    $('#rules').querySelectorAll('.publish').forEach(b=>b.onclick=async()=>{try{await api(`/api/admin/rules/${b.dataset.rule}/approve`,{method:'POST'});toast('Rule published.');await refresh()}catch(e){toast(e.message)}});
    await refreshNetwork();
  } catch(e) { toast(e.message); }
}
async function refreshNetwork(){
  const n=await api('/api/admin/network');
  $('#networkStatus').textContent=`${n.terminals.filter(t=>t.verificationStatus==='verified').length} verified terminals · ${n.terminals.filter(t=>t.verificationStatus!=='verified').length} unverified terminals · ${n.routes.filter(r=>r.status==='published').length} published routes`;
  const terminalCard=t=>{const serviceRoutes=terminalServiceRoutes(t);return `<article class="record"><div class="record-head"><div><h3>${esc(t.name)} · ${esc(t.vehicleMode)}</h3><div class="meta">${esc(t.area)} · ${Number(t.lat).toFixed(5)}, ${Number(t.lon).toFixed(5)} · manually entered · Last trip: ${t.lastTripTime?esc(formatLastTripTime(t.lastTripTime)):'Not set'} · Resume trips: ${t.resumeTripTime?esc(formatLastTripTime(t.resumeTripTime)):'Not set'}</div><code>${esc(t.id)}</code></div><span class="badge ${t.verificationStatus==='verified'?'published':''}">${esc(t.verificationStatus)}</span></div>${serviceRoutes.length?`<div class="terminal-service-routes"><strong>Saved destinations</strong>${serviceRoutes.map((route,index)=>`<div class="record-actions"><span class="meta">${index+1}. ${esc(route.endStop?.name||'Unnamed destination')} · ${esc(route.vehicleMode||t.vehicleMode)} · ${route.allowDropOff===true?'drop-off allowed':'continuous trip'}</span><button type="button" class="edit-terminal-route" data-id="${esc(t.id)}" data-route-id="${esc(route.id)}">Edit path</button></div>`).join('')}</div>`:''}${t.vehicleMode!=='tricycle'?`<div class="record-actions"><button type="button" class="add-terminal-route" data-id="${esc(t.id)}">${serviceRoutes.length?'Add another route':'Add trip path'}</button></div>`:''}${t.verificationStatus!=='verified'?`<div class="record-actions"><button class="edit-terminal" data-id="${esc(t.id)}">Review / edit</button><button class="verify-terminal" data-id="${esc(t.id)}">Verify terminal</button></div>`:''}<div class="record-actions"><button class="delete-terminal" data-id="${esc(t.id)}">Delete terminal</button></div></article>`};
  const groups=[['jeepney','Jeepney terminals'],['bus','Bus terminals'],['tricycle','Tricycle terminals']];
  const groupedTerminals=groups.map(([mode,label])=>{const terminals=n.terminals.filter(t=>t.vehicleMode===mode).sort((a,b)=>a.name.localeCompare(b.name));return terminals.length?`<section class="terminal-group"><h3 class="terminal-group-title">${label} <span>(${terminals.length})</span></h3>${terminals.map(terminalCard).join('')}</section>`:''}).join('');
  const otherTerminals=n.terminals.filter(t=>!groups.some(([mode])=>mode===t.vehicleMode)).sort((a,b)=>a.name.localeCompare(b.name));
  $('#terminals').innerHTML=n.terminals.length?groupedTerminals+(otherTerminals.length?`<section class="terminal-group"><h3 class="terminal-group-title">Other terminals <span>(${otherTerminals.length})</span></h3>${otherTerminals.map(terminalCard).join('')}</section>`:''):'<div class="empty">No terminal stops saved yet.</div>';
  $('#routes').innerHTML=n.routes.length?n.routes.map(r=>`<article class="record"><div class="record-head"><div><h3>${esc(r.name)} · ${esc(r.vehicleMode)}</h3><div class="meta">${esc(r.geographicArea)} · ${r.terminalIds.length} boarding terminal${r.terminalIds.length===1?'':'s'} · ${r.segments.length} road segment${r.segments.length===1?'':'s'} · ${r.allowDropOff===true?'drop-off allowed along path':'drop-off at vehicle stop only'}<br>${esc(n.terminals.find(t=>t.id===r.terminalIds[0])?.name||r.terminalIds[0])} → ${esc(r.endStop?.name||n.terminals.find(t=>t.id===r.terminalIds.at(-1))?.name||r.terminalIds.at(-1))} <span>(vehicle stop)</span></div></div><span class="badge ${r.status==='published'?'published':''}">${esc(r.status)}</span></div><div class="record-actions">${r.status!=='published'?`<button class="publish-route" data-id="${esc(r.id)}">Verify and publish route</button>`:''}<button class="delete-route" data-id="${esc(r.id)}">Delete route</button></div></article>`).join(''):'<div class="empty">No route drafts yet.</div>';

  $('#terminals').querySelectorAll('.add-terminal-route').forEach(b=>b.onclick=()=>{const terminal=n.terminals.find(t=>t.id===b.dataset.id);openTerminalPathEditor(terminal);$('#addTerminalForm').elements.lastTripTime.value=terminal?.lastTripTime||''});
  $('#terminals').querySelectorAll('.edit-terminal-route').forEach(b=>b.onclick=()=>{const terminal=n.terminals.find(t=>t.id===b.dataset.id);openTerminalPathEditor(terminal,b.dataset.routeId);$('#addTerminalForm').elements.lastTripTime.value=terminal?.lastTripTime||''});
  $('#terminals').querySelectorAll('.edit-terminal').forEach(b=>b.onclick=()=>openTerminalReview(n.terminals.find(t=>t.id===b.dataset.id),false));
  $('#terminals').querySelectorAll('.verify-terminal').forEach(b=>b.onclick=()=>openTerminalReview(n.terminals.find(t=>t.id===b.dataset.id),true));
  $('#terminals').querySelectorAll('.delete-terminal').forEach(b=>b.onclick=async()=>{const linked=n.routes.filter(route=>route.terminalIds?.includes(b.dataset.id));if(linked.length){toast(`Delete the linked route(s) first: ${linked.map(route=>route.name).join(', ')}.`);return}const name=n.terminals.find(t=>t.id===b.dataset.id)?.name||'';if(!confirm(`Delete terminal "${name}"?`))return;try{await api(`/api/admin/terminals/${b.dataset.id}`,{method:'DELETE'});toast('Terminal deleted.');await refreshNetwork()}catch(e){toast(e.message)}});
  $('#routes').querySelectorAll('.delete-route').forEach(b=>b.onclick=async()=>{const route=n.routes.find(item=>item.id===b.dataset.id);if(!confirm(`Delete route "${route?.name||''}"?${route?.status==='published'?' It will no longer appear in journey search.':''}`))return;try{await api(`/api/admin/routes/${b.dataset.id}`,{method:'DELETE'});toast('Route deleted.');await refreshNetwork()}catch(e){toast(e.message)}});
  $('#routes').querySelectorAll('.publish-route').forEach(b=>b.onclick=async()=>{try{await api(`/api/admin/routes/${b.dataset.id}/publish`,{method:'POST'});toast('Verified route published.');await refreshNetwork()}catch(e){toast(e.message)}});
}
function openTerminalReview(t,verify){if(!t)return;const dialog=$('#terminalReviewDialog'),form=$('#terminalReviewForm');ensureLastTripTimeField(form);form.elements.id.value=t.id;for(const key of ['name','vehicleMode','area','lat','lon','lastTripTime','resumeTripTime'])form.elements[key].value=t[key]??'';$('#terminalReviewTitle').textContent=verify?'Verify terminal':'Review terminal';$('#saveTerminalReview').textContent=verify?'Verify terminal':'Save changes';form.dataset.verify=verify?'true':'false';dialog.showModal()}
$('#closeTerminalReview').onclick=()=>$('#terminalReviewDialog').close();$('#cancelTerminalReview').onclick=()=>$('#terminalReviewDialog').close();
$('#terminalReviewForm').onsubmit=async event=>{event.preventDefault();const form=event.currentTarget,id=form.elements.id.value,button=$('#saveTerminalReview'),verify=form.dataset.verify==='true';const values={name:form.elements.name.value.trim(),vehicleMode:form.elements.vehicleMode.value,area:form.elements.area.value.trim(),lat:Number(form.elements.lat.value),lon:Number(form.elements.lon.value),lastTripTime:form.elements.lastTripTime.value,resumeTripTime:form.elements.resumeTripTime.value};if(!Number.isFinite(values.lat)||Math.abs(values.lat)>90||!Number.isFinite(values.lon)||Math.abs(values.lon)>180){toast('Enter valid latitude and longitude values.');return}button.disabled=true;try{await api(`/api/admin/terminals/${id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(verify?{...values,verificationStatus:'verified'}:values)});$('#terminalReviewDialog').close();toast(verify?'Terminal verified.':'Terminal draft updated.');await refreshNetwork()}catch(error){toast(error.message)}finally{button.disabled=false}};
function editRule(r) {
  const ask=(label,value)=>prompt(label,value??'');
  const vehicleCategory=ask('Vehicle category',r.vehicleCategory);if(vehicleCategory===null)return;
  const geographicArea=ask('Geographic area',r.geographicArea);if(geographicArea===null)return;
  const effectiveFrom=ask('Effective from (YYYY-MM-DD)',r.effectiveFrom);if(effectiveFrom===null)return;
  const effectiveTo=ask('Effective to (YYYY-MM-DD, optional)',r.effectiveTo||'');if(effectiveTo===null)return;
  const minimumFare=ask('Minimum or base fare (PHP)',r.minimumFare??'');if(minimumFare===null)return;
  const succeedingDistanceRate=ask('Succeeding rate (PHP/km)',r.succeedingDistanceRate??'');if(succeedingDistanceRate===null)return;
  const sourceReference=ask('Source reference',r.sourceReference||'');if(sourceReference===null)return;
  const body={vehicleCategory,geographicArea,effectiveFrom,effectiveTo:effectiveTo||null,minimumFare:minimumFare===''?null:Number(minimumFare),succeedingDistanceRate:succeedingDistanceRate===''?null:Number(succeedingDistanceRate),sourceReference};
  api(`/api/admin/rules/${r.id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(()=>{toast('Draft rule corrected.');refresh()}).catch(e=>toast(e.message));
}
function editDocument(d) {
  const publicationDate=prompt('Publication date (YYYY-MM-DD)',d.publicationDate||''); if(publicationDate===null)return;
  const effectiveDate=prompt('Effective date (YYYY-MM-DD)',d.effectiveDate||''); if(effectiveDate===null)return;
  const vehicleCategory=prompt('Vehicle category',d.vehicleCategory||''); if(vehicleCategory===null)return;
  const geographicArea=prompt('Geographic area',d.geographicArea||''); if(geographicArea===null)return;
  const notes=prompt('Review notes',d.notes||'')||'';
  api(`/api/admin/documents/${d.id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({publicationDate,effectiveDate,vehicleCategory,geographicArea,notes})}).then(()=>{toast('Document metadata saved.');refresh()}).catch(e=>toast(e.message));
}
$('#uploadForm').onsubmit=async e=>{e.preventDefault();const form=e.currentTarget;try{const d=await api('/api/admin/imports',{method:'POST',body:new FormData(form)});toast(`Uploaded. ${d.suggestions.length} candidate value(s) extracted for review.`);form.reset();await refresh()}catch(err){toast(err.message)}};
$('#routeForm').elements.vehicleMode.addEventListener('change',e=>{const category=$('#routeForm').elements.vehicleCategory;if(e.target.value==='tricycle')category.value='tricycle';else if(category.value==='tricycle')category.value=e.target.value==='bus'?'city-bus':'traditional-jeepney';updateRouteTypeFields()});updateRouteTypeFields();
$('#routeForm').onsubmit=async e=>{e.preventDefault();const form=e.currentTarget,isTricycle=form.elements.vehicleMode.value==='tricycle';if(!routeStartPoint){toast('Pick the boarding terminal on the map first.');return}const data=Object.fromEntries(new FormData(form));data.allowDropOff=data.allowDropOff==='on';try{if(isTricycle){await api('/api/admin/terminals',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:data.startStopName,vehicleMode:'tricycle',area:data.geographicArea||'Pampanga',lat:routeStartPoint.lat,lon:routeStartPoint.lng,lastTripTime:data.lastTripTime,resumeTripTime:data.resumeTripTime,sourceReference:data.sourceReference,verificationStatus:'draft'})});toast('Tricycle terminal saved and approved without an endpoint.');}else{if(!routeEndPoint||!routeFinished||routePoints.length<2||!Number.isFinite(routeRoadDistanceKm)){toast('Choose both ends on the map and find a road path first.');return}data.startStop={name:data.startStopName,lat:routeStartPoint.lat,lon:routeStartPoint.lng};data.endStop={name:data.endStopName,lat:routeEndPoint.lat,lon:routeEndPoint.lng};delete data.startStopName;delete data.endStopName;data.segments=[{distanceKm:Number(routeRoadDistanceKm.toFixed(3)),geometry:routePoints.map(point=>point.slice())}];await api('/api/admin/routes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});toast('Route published with its boarding terminal and vehicle stop.')}form.reset();routeStartPoint=null;routeEndPoint=null;routeViaPoints=[];routePoints=[];routeFinished=false;routePickMode=null;routeRoadDistanceKm=null;routeRoadDurationMinutes=null;$('#pickRouteStart').classList.remove('active');$('#pickRouteEnd').classList.remove('active');$('#addRouteVia').classList.remove('active');refreshRouteMap();updateRouteTypeFields();await refreshNetwork()}catch(err){toast(err.message)}};
$('#ruleForm').elements.sourceType.onchange=e=>{const status=$('#ruleForm').elements.sourceStatus;status.value=({'official-guide':'officially-sourced','route-matrix':'officially-sourced','local-verified':'locally-verified',estimated:'estimated'}[e.target.value]||'unavailable')};
$('#ruleForm').onsubmit=async e=>{e.preventDefault();const form=e.currentTarget;const f=new FormData(form);const data=Object.fromEntries(f.entries());
  data.minimumFare=data.minimumFare===''?undefined:Number(data.minimumFare);data.succeedingDistanceRate=data.succeedingDistanceRate===''?undefined:Number(data.succeedingDistanceRate);data.bandDistanceKm=Number(data.bandDistanceKm||0);
  data.discountRules={};for(const k of ['student','senior','pwd'])if(f.get(`${k}Discount`)!=='')data.discountRules[k]={percent:Number(f.get(`${k}Discount`))};
  const matrixRows=String(data.matrixRows||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(line=>{const [fromStopId,toStopId,fare]=line.split(',').map(x=>x.trim());return{fromStopId,toStopId,fare:Number(fare),sourceStatus:data.sourceStatus}});
  const distanceBands=String(data.distanceBands||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(line=>{const [upToKm,fare]=line.split(',').map(x=>x.trim());return{upToKm:Number(upToKm),fare:Number(fare)}});
  data.fareBands=data.sourceType==='route-matrix'?matrixRows:distanceBands;delete data.matrixRows;delete data.distanceBands;for(const k of ['studentDiscount','seniorDiscount','pwdDiscount'])delete data[k];
  try{await api('/api/admin/rules',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});toast('Draft rule saved. Review it below before publishing.');form.reset();await refresh()}catch(err){toast(err.message)}
};

initializeRoutePicker();
$('#refresh').onclick=refresh;
$('#mapboxSettingsForm').onsubmit=async event=>{
  event.preventDefault();
  const token=$('#mapboxAccessToken').value.trim(),button=event.currentTarget.querySelector('button[type="submit"]');
  button.disabled=true;
  try{
    const data=await api('/api/admin/mapbox-token',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})});
    $('#mapboxAccessToken').value='';
    $('#mapboxTokenStatus').textContent=data.configured?'Mapbox token is configured.':'No Mapbox token configured.';
    toast('Mapbox token saved. Reload the commuter page to use it.');
  }catch(error){toast(error.message)}finally{button.disabled=false}
};
$('#removeMapboxToken').onclick=async()=>{
  const button=$('#removeMapboxToken');
  button.disabled=true;
  try{
    const data=await api('/api/admin/mapbox-token',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:''})});
    $('#mapboxAccessToken').value='';
    $('#mapboxTokenStatus').textContent=data.configured?'Mapbox token is configured.':'No Mapbox token configured.';
    toast('Mapbox token removed. The commuter map will use OpenStreetMap tiles.');
  }catch(error){toast(error.message)}finally{button.disabled=false}
};
refreshMapboxStatus();
$('#addTerminalButton').onclick=openAddTerminalDialog;
$('#closeAddTerminalDialog').onclick=()=>$('#addTerminalDialog').close();
$('#cancelAddTerminal').onclick=()=>$('#addTerminalDialog').close();
$('#addTerminalForm').elements.vehicleMode.addEventListener('change',updateTerminalPathFields);
$('#pickTerminalOrigin').onclick=()=>{terminalPickMode='origin';$('#addTerminalVia').classList.remove('active');toast('Click the map to choose the terminal location.')};
$('#pickTerminalEnd').onclick=()=>{terminalPickMode='end';$('#addTerminalVia').classList.remove('active');toast('Click the map to choose where the vehicle ends its trip.')};
$('#addTerminalVia').onclick=()=>{
  if(!terminalOriginPoint||!terminalEndPoint){toast('Choose the terminal and trip end point before adding path points.');return}
  terminalPickMode='via';
  $('#addTerminalVia').classList.add('active');
  toast('Click the map where the vehicle should pass. Add points in order.');
};
$('#undoTerminalVia').onclick=()=>{
  if(!terminalViaPoints.length)return;
  terminalViaPoints.pop();
  terminalPickMode=null;
  terminalServicePath=null;
  $('#addTerminalVia').classList.remove('active');
  refreshTerminalPathLayer();
  $('#terminalMapStatus').textContent=terminalViaPoints.length
    ?`Last path point removed. ${terminalViaPoints.length} point(s) remain; find the road path again.`
    :'Last path point removed. Find the road path again.';
};
$('#buildTerminalPath').onclick=async()=>{
  if(!terminalOriginPoint||!terminalEndPoint){toast('Choose both the terminal and trip end point on the map first.');return}
  const button=$('#buildTerminalPath');
  button.disabled=true;
  button.textContent='Finding road path…';
  try{
    const path=await previewRoadPath(terminalOriginPoint,terminalViaPoints,terminalEndPoint);
    terminalServicePath={distanceKm:path.distanceKm,geometry:path.geometry};
    refreshTerminalPathLayer();
    terminalPickerMap.fitBounds(L.latLngBounds([terminalOriginPoint,...terminalViaPoints,terminalEndPoint]),{padding:[35,35],maxZoom:15});
    $('#terminalMapStatus').textContent=`Fastest road path ready · ${path.distanceKm.toFixed(2)} km · about ${Math.round(path.durationMinutes)} min${terminalViaPoints.length?` · follows ${terminalViaPoints.length} path point(s)`:''}.`;
  }catch(error){toast(error.message)}finally{button.disabled=false;button.textContent='Find fastest road path'}
};
$('#addTerminalForm').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget,data=Object.fromEntries(new FormData(form)),isTricycle=data.vehicleMode==='tricycle';
  data.allowDropOff=data.allowDropOff==='on';
  data.lat=Number(data.lat);
  data.lon=Number(data.lon);
  if(!Number.isFinite(data.lat)||!Number.isFinite(data.lon)){toast('Choose the terminal location on the map before saving.');return}
  if(isTricycle){
    data.endStop=null;
    data.segments=[];
  }else{
    data.endStop={name:String(data.endStopName||'').trim(),lat:Number(data.endLat),lon:Number(data.endLon)};
    if(!data.endStop.name||!Number.isFinite(data.endStop.lat)||!Number.isFinite(data.endStop.lon)){toast('Choose both the terminal and trip end point on the map before saving.');return}
    const button=$('#saveAddTerminal');
    if(!terminalServicePath){
      button.disabled=true;
      button.textContent='Finding road path…';
      try{
        const path=await previewRoadPath(terminalOriginPoint,terminalViaPoints,terminalEndPoint);
        terminalServicePath={distanceKm:path.distanceKm,geometry:path.geometry};
        refreshTerminalPathLayer();
        $('#terminalMapStatus').textContent=`Fastest road path ready · ${path.distanceKm.toFixed(2)} km · about ${Math.round(path.durationMinutes)} min${terminalViaPoints.length?` · follows ${terminalViaPoints.length} path point(s)`:''}.`;
      }catch(error){toast(error.message);button.disabled=false;button.textContent='Save terminal path';return}
    }
    data.segments=[{...terminalServicePath,viaPoints:terminalViaPoints.map(point=>({lat:point.lat,lon:point.lng}))}];
  }
  delete data.endStopName;
  delete data.endLat;
  delete data.endLon;
  const terminalId=data.id;
  const serviceRouteId=data.serviceRouteId;
  delete data.id;
  delete data.serviceRouteId;
  if(terminalId&&!isTricycle){
    data.serviceRoute={...(serviceRouteId?{id:serviceRouteId}:{}),endStop:data.endStop,segments:data.segments,allowDropOff:data.allowDropOff,vehicleMode:data.vehicleMode,vehicleCategory:data.vehicleMode==='modernized-jeepney'?'modernized-jeepney':data.vehicleMode==='bus'?'provincial-bus':data.vehicleMode==='tricycle'?'tricycle':'traditional-jeepney'};
    delete data.vehicleMode;
    delete data.endStop;
    delete data.segments;
  }else if(terminalId){
    delete data.endStop;
    delete data.segments;
  }
  const button=$('#saveAddTerminal');
  button.disabled=true;
  button.textContent='Saving…';
  try{
    if(terminalId)await api(`/api/admin/terminals/${terminalId}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    else await api('/api/admin/terminals',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...data,verificationStatus:'draft'})});
    $('#addTerminalDialog').close();
    toast(terminalId?(serviceRouteId?'Terminal route updated and published.':'Additional terminal route published.'):'Terminal and trip path saved and approved. It is available for route searches.');
    await refreshNetwork();
  }catch(error){toast(error.message)}finally{button.disabled=false;button.textContent=terminalId?'Save and publish path':'Add and approve terminal'}
};
refresh();
