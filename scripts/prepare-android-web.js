import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const source=path.join(root,'public');
const target=path.join(root,'android-web');
await fs.rm(target,{recursive:true,force:true});
await fs.mkdir(target,{recursive:true});
await fs.copyFile(path.join(source,'index.html'),path.join(target,'index.html'));
await fs.copyFile(path.join(source,'service-worker.js'),path.join(target,'service-worker.js'));
await fs.cp(source,path.join(target,'public'),{recursive:true});
console.log('Android web bundle prepared with the existing /public asset paths.');
