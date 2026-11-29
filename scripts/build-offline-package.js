import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const today=new Date().toISOString().slice(0,10);
const network=JSON.parse(await fs.readFile(path.join(root,'data/network.json'),'utf8'));
const fareData=JSON.parse(await fs.readFile(path.join(root,'data/fares.json'),'utf8'));
let mapboxToken=process.env.MAPBOX_ACCESS_TOKEN||process.env.MAPBOX_PUBLIC_TOKEN||'';
try{
  const mapboxConfig=JSON.parse(await fs.readFile(path.join(root,'data/mapbox.json'),'utf8'));
  if(typeof mapboxConfig.accessToken==='string')mapboxToken=mapboxConfig.accessToken;
}catch(error){if(error.code!=='ENOENT')throw error}
const packageData={
  generatedAt:new Date().toISOString(),
  network:{
    terminals:(network.terminals||[]).filter(terminal=>terminal.verificationStatus==='verified'),
    routes:(network.routes||[]).filter(route=>route.status==='published')
  },
  fares:{rules:(fareData.rules||[]).filter(rule=>rule.verificationStatus==='published'&&rule.effectiveFrom<=today&&(!rule.effectiveTo||rule.effectiveTo>=today))}
};
if(mapboxToken.startsWith('pk.'))packageData.mapboxToken=mapboxToken;
if(!packageData.network.terminals.length)throw new Error('No verified terminals were found; refusing to create an empty offline network package.');
const target=path.join(root,'public/offline/offline-package.json');
await fs.mkdir(path.dirname(target),{recursive:true});
await fs.access(path.join(root,'public/offline/pampanga.pmtiles'));
await fs.writeFile(target,JSON.stringify(packageData));
await fs.copyFile(path.join(root,'src/network-planner.js'),path.join(root,'public/offline/network-planner.js'));
await fs.copyFile(path.join(root,'src/fare-engine.js'),path.join(root,'public/offline/fare-engine.js'));
await fs.copyFile(path.join(root,'node_modules/protomaps-leaflet/dist/protomaps-leaflet.js'),path.join(root,'public/vendor/protomaps-leaflet.js'));
await fs.copyFile(path.join(root,'node_modules/pmtiles/dist/pmtiles.js'),path.join(root,'public/vendor/pmtiles.js'));
await fs.rm(path.join(root,'public/offline/pampanga-streets.geojson'),{force:true});
console.log(`Offline package saved: ${packageData.network.terminals.length} terminals, ${packageData.network.routes.length} routes, ${packageData.fares.rules.length} fare rules.`);
