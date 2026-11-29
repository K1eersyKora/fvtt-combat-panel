import fs from 'node:fs/promises';
import {watch,createReadStream} from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {safeURLPath,staticPath,mime} from './shared.mjs';

export const inside=(root,file)=>{const r=path.relative(root,file);return r===''||(!r.startsWith('..'+path.sep)&&r!=='..'&&!path.isAbsolute(r));};
export function catalogKey(raw) {
  const key = safeURLPath(raw);
  return staticPath(key) ? key : null;
}

export function encodeResourcePath(decoded) {
  return decoded.split('/').map(encodeURIComponent).join('/');
}
export class Catalog extends EventEmitter{
 constructor({dataRoot,appRoot,roots=[]}={}){
  super();this.maps=[...roots.map(x=>({prefix:x.prefix??'/',root:path.resolve(x.directory)}))];
  if(appRoot){this.maps.push({prefix:'/',root:path.resolve(appRoot,'public')},{prefix:'/common/',root:path.resolve(appRoot,'common')});for(const p of ['handlebars/dist','handlebars-intl/dist','jquery/dist','pixi.js/dist','@pixi/particle-emitter/dist','@pixi/graphics-smooth/dist','@pixi/basis/dist','simple-peer','socket.io-client/dist','tinymce','showdown/dist','spark-md5'])this.maps.push({prefix:'/scripts/',root:path.resolve(appRoot,'node_modules',p)});this.maps.push({prefix:'/scripts/pdfjs/',root:path.resolve(appRoot,'node_modules/@foundryvtt/pdfjs')});}
  if(dataRoot)this.maps.push({prefix:'/',root:path.resolve(dataRoot)});
  this.memo=new Map();this.byFile=new Map();this.watchers=new Map();
 }
 async resolve(raw){
  const key=catalogKey(raw);if(!key)return null;
  const p=decodeURIComponent(key.split('?')[0]);
  for(const map of this.maps){if(!p.startsWith(map.prefix))continue;const candidate=path.resolve(map.root,p.slice(map.prefix.length));if(!inside(map.root,candidate))continue;
   try{const [root,file,stat]=await Promise.all([fs.realpath(map.root),fs.realpath(candidate),fs.stat(candidate)]);if(!inside(root,file)||!stat.isFile())continue;return {key,file,stat};}catch{}
  }return null;
 }
 watchFile(file,key){
  if(!this.byFile.has(file))this.byFile.set(file,new Set());this.byFile.get(file).add(key);
  const dir=path.dirname(file);if(this.watchers.has(dir))return;
  try{const w=watch(dir,{persistent:false},(_event,name)=>{for(const [f,keys] of this.byFile){if(path.dirname(f)!==dir||(name&&path.basename(f).toLowerCase()!==String(name).toLowerCase()))continue;this.memo.delete(f);for(const k of keys)this.emit('dirty',k);}});w.on('error',()=>{});this.watchers.set(dir,w);}catch{}
 }
 async entry(raw){
  let resolved;try{resolved=await this.resolve(raw);}catch{return {path:raw,status:'denied'};}
  if(!resolved)return {path:raw,status:'missing'};
  const {key,file}=resolved;this.watchFile(file,key);
  for(let attempt=0;attempt<2;attempt++){
   const before=await fs.stat(file).catch(()=>null);if(!before)return {path:key,status:'missing'};
   const signature=[before.size,before.mtimeMs,before.ctimeMs].join(':');
   let hash=this.memo.get(file)?.signature===signature?this.memo.get(file).hash:null;
   if(!hash){const h=crypto.createHash('sha256');for await(const b of createReadStream(file))h.update(b);hash=h.digest('hex');const after=await fs.stat(file).catch(()=>null);if(!after||[after.size,after.mtimeMs,after.ctimeMs].join(':')!==signature)continue;this.memo.set(file,{signature,hash});}
   return {path:key,status:'ok',hash,size:before.size,mime:mime(file)};
  }return {path:key,status:'unstable'};
 }
 async entries(paths){const result=[];for(let i=0;i<paths.length;i+=12)result.push(...await Promise.all(paths.slice(i,i+12).map(p=>this.entry(p))));return result;}
 close(){for(const w of this.watchers.values())w.close();this.watchers.clear();}
}
