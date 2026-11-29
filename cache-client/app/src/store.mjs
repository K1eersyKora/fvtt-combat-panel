import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import {gzip,gunzip} from 'node:zlib';
import {promisify} from 'node:util';
import {sha,validHash,atomic,jsonFile,readJSON} from './shared.mjs';
import { digestStream, verifyAssetStream } from './asset-stream.mjs';
const compress=promisify(gzip),decompress=promisify(gunzip);

export class DiskStore{
 constructor(root){this.root=path.resolve(root);this.index={schema:1,assets:{},worlds:{}};this.pending=Promise.resolve();this.verifiedWorlds=new Set();this.verifiedBlobs=new Map();}
 async init(){await fs.mkdir(this.root,{recursive:true});this.index=await readJSON(path.join(this.root,'index.json'),this.index);if(this.index.schema!==1)this.index={schema:1,assets:{},worlds:{}};return this;}
 blob(hash){if(!validHash(hash))throw new Error('Invalid content hash');return path.join(this.root,'blobs',hash.slice(0,2),hash);}
 async save(){this.pending=this.pending.catch(()=>{}).then(()=>jsonFile(path.join(this.root,'index.json'),this.index));return this.pending;}
 async put(data){const hash=sha(data);const file=this.blob(hash);if(!await this.get(hash))await atomic(file,data);return hash;}
 async get(hash){try{const b=await fs.readFile(this.blob(hash));if(sha(b)!==hash)return null;return b;}catch{return null;}}
 async putStream(hash, input, options) {
  const file = this.blob(hash);
  const temporary = file + '.' + crypto.randomUUID() + '.part';
  try {
   await fs.mkdir(path.dirname(file), { recursive: true });
   const verified = verifyAssetStream(hash, options);
   await pipeline(input, verified.stream, createWriteStream(temporary, { flags: 'wx' }));
   // Avoid replacing an identical object while another request may be reading it.
   if (!await this.getBlob(hash, verified.size())) {
    await fs.rename(temporary, file);
    const stat = await fs.stat(file);
    this.verifiedBlobs.set(hash, { signature: this.blobSignature(stat), verified: Promise.resolve(true) });
   }
   return { file, size: verified.size() };
  } finally {
   await fs.unlink(temporary).catch(() => {});
  }
 }
 blobSignature(stat) {
  return [stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino].join(':');
 }
 async getBlob(hash, size) {
  const file = this.blob(hash);
  try {
   const stat = await fs.stat(file);
   if (!stat.isFile() || stat.size !== size) return null;
   const signature = this.blobSignature(stat);
   let check = this.verifiedBlobs.get(hash);
   if (check?.signature !== signature) {
    const verified = (async () => {
     const actual = await digestStream(createReadStream(file), size);
     return actual.hash === hash && actual.size === size &&
       signature === this.blobSignature(await fs.stat(file));
    })().catch(() => false);
    check = { signature, verified };
    this.verifiedBlobs.set(hash, check);
   }
   return await check.verified ? file : null;
  } catch {
   return null;
  }
 }
 async asset(pathname,metadata){const key=sha(pathname);this.index.assets[key]={...metadata,path:pathname};await this.save();}
 async assetBatch(entries) {
  for (const { path: pathname, ...metadata } of entries)
   this.index.assets[sha(pathname)] = { ...metadata, path: pathname };
  await this.save();
 }
 async retire(pathname){const a=this.index.assets[sha(pathname)];if(a){a.retired=true;await this.save();}}
 lookup(pathname){return this.index.assets[sha(pathname)]??null;}
 worldFile(context,hash){if(!validHash(context)||!validHash(hash))throw new Error('Invalid world cache key');return path.join(this.root,'worlds',context,hash+'.json.gz');}
 async putWorld(context,world){const raw=Buffer.from(JSON.stringify(world));const hash=sha(raw);const file=this.worldFile(context,hash);if(!await this.getWorld(context,hash))await atomic(file,await compress(raw,{level:1}));return hash;}
 async getRawWorld(context,hash){const key=context+hash;try{const raw=await decompress(await fs.readFile(this.worldFile(context,hash)),{maxOutputLength:128*1024*1024});if(sha(raw)!==hash){this.verifiedWorlds.delete(key);return null;}this.verifiedWorlds.add(key);return raw;}catch{this.verifiedWorlds.delete(key);return null;}}
 async getWorld(context,hash){const raw=await this.getRawWorld(context,hash);if(!raw)return null;try{return JSON.parse(raw);}catch{return null;}}
 async rememberWorld(user,context,world){const hash=await this.putWorld(context,world);this.index.worlds[sha(user)]={context,hash};await this.save();return hash;}
 async world(user){const info=this.index.worlds[sha(user)];if(!info)return null;const data=await this.getWorld(info.context,info.hash);return data?{...info,data}:null;}
 async rawWorld(user){const info=this.index.worlds[sha(user)];if(!info)return null;const raw=await this.getRawWorld(info.context,info.hash);return raw?{...info,raw}:null;}
 async rememberRawWorld(user,context,raw,hash=sha(raw)){if(sha(raw)!==hash)throw new Error('World checksum mismatch');const file=this.worldFile(context,hash),key=context+hash;const exists=await fs.access(file).then(()=>true,()=>false);if(!exists||!this.verifiedWorlds.has(key))await atomic(file,await compress(raw,{level:1}));this.verifiedWorlds.add(key);this.index.worlds[sha(user)]={context,hash};await this.save();return hash;}
 async stats(){const current=new Set(Object.values(this.index.assets).filter(a=>!a.retired).map(a=>a.hash));let size=0,count=0;const dir=path.join(this.root,'blobs');for(const sub of await fs.readdir(dir,{withFileTypes:true}).catch(()=>[])){if(!sub.isDirectory()||!/^[a-f0-9]{2}$/.test(sub.name))continue;for(const n of await fs.readdir(path.join(dir,sub.name))){if(!validHash(n))continue;const st=await fs.stat(this.blob(n));size+=st.size;count++;}}return {bytes:size,blobs:count,activeAssets:current.size,knownPaths:Object.values(this.index.assets).length,worlds:Object.keys(this.index.worlds).length};}
 async deviceId(){const file=path.join(this.root,'device-id.txt');try{return (await fs.readFile(file,'utf8')).trim();}catch{const id=crypto.randomUUID();await atomic(file,id);return id;}}
}
