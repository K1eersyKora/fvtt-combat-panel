import {sha} from './shared.mjs';

// The sync server indexes slices of the native UTF-8 JSON. It never creates a
// second 47 MB object graph, nor reads an old world snapshot into RAM.
const whitespace=b=>b===32||b===9||b===10||b===13;
function skipSpace(b,p){while(p<b.length&&whitespace(b[p]))p++;return p;}
function stringEnd(b,p){if(b[p]!==34)throw new Error('Expected JSON string');for(let i=p+1;i<b.length;i++){if(b[i]===92){i++;continue;}if(b[i]===34)return i+1;}throw new Error('Unterminated JSON string');}
function valueEnd(b,p){p=skipSpace(b,p);if(b[p]===34)return stringEnd(b,p);if(b[p]===123||b[p]===91){let depth=0;for(let i=p;i<b.length;i++){const c=b[i];if(c===34){i=stringEnd(b,i)-1;continue;}if(c===123||c===91)depth++;else if(c===125||c===93){depth--;if(depth===0)return i+1;}}throw new Error('Unterminated JSON value');}let i=p;while(i<b.length&&b[i]!==44&&b[i]!==125&&b[i]!==93&&!whitespace(b[i]))i++;if(i===p)throw new Error('Empty JSON value');return i;}
function objectFields(b,start=0,end=b.length){let p=skipSpace(b,start);if(b[p++]!==123)throw new Error('Expected JSON object');const fields=[],seen=new Set();p=skipSpace(b,p);if(b[p]===125)return fields;
 while(p<end){const stop=stringEnd(b,p);const key=JSON.parse(b.subarray(p,stop).toString());if(seen.has(key))throw new Error('Duplicate JSON field');seen.add(key);p=skipSpace(b,stop);if(b[p++]!==58)throw new Error('Expected JSON colon');p=skipSpace(b,p);const finish=valueEnd(b,p);fields.push({key,start:p,end:finish});p=skipSpace(b,finish);if(b[p]===125)return fields;if(b[p++]!==44)throw new Error('Expected JSON comma');p=skipSpace(b,p);}
 throw new Error('Unterminated JSON object');
}
function documentId(b,start,end){if(b[start]!==123)return null;for(const f of objectFields(b,start,end)){if(f.key==='_id'||f.key==='id'){try{const id=JSON.parse(b.subarray(f.start,f.end).toString());if(typeof id==='string')return id;}catch{} }}return null;}
function arrayMembers(b,start,end){if(b[start]!==91)return null;let p=skipSpace(b,start+1);if(b[p]===93)return null;const members=[],seen=new Set();
 while(p<end){const finish=valueEnd(b,p);const id=documentId(b,p,finish);if(id===null||seen.has(id))return null;seen.add(id);members.push({id,start:p,end:finish,hash:sha(b.subarray(p,finish))});p=skipSpace(b,finish);if(b[p]===93)return members;if(b[p++]!==44)throw new Error('Invalid array');p=skipSpace(b,p);}throw new Error('Unterminated array');
}
export function indexWorld(raw){
 const fields=objectFields(raw).map(f=>({...f,hash:sha(raw.subarray(f.start,f.end)),members:arrayMembers(raw,f.start,f.end)}));
 const metadata={};for(const key of ['world','userId','users','release','system','modules']){const f=fields.find(f=>f.key===key);if(!f)throw new Error('World identity field absent');metadata[key]=JSON.parse(raw.subarray(f.start,f.end).toString());}
 return {schema:1,hash:sha(raw),fields,metadata};
}
export function storedIndex(index){return {schema:1,hash:index.hash,fields:index.fields.map(f=>({key:f.key,hash:f.hash,members:f.members?.map(m=>({id:m.id,hash:m.hash}))??null}))};}
export function buildRawDelta(raw,next,previous){
 if(previous?.schema!==1||!Array.isArray(previous.fields))return null;
 const before=new Map(previous.fields.map(f=>[f.key,f]));const fields=[];
 for(const f of next.fields){
  const old=before.get(f.key);const key=JSON.stringify(f.key);
  if(old?.hash===f.hash){fields.push(Buffer.from('{"key":'+key+',"kind":"same"}'));continue;}
  const replace=[Buffer.from('{"key":'+key+',"kind":"replace","value":'),raw.subarray(f.start,f.end),Buffer.from('}')];
  let patch=null;
  if(old?.members&&f.members){const olds=new Map(old.members.map(m=>[m.id,m.hash]));const updates=[];for(const m of f.members)if(olds.get(m.id)!==m.hash){if(updates.length)updates.push(Buffer.from(','));updates.push(Buffer.from('['+JSON.stringify(m.id)+','),raw.subarray(m.start,m.end),Buffer.from(']'));}
   const parts=[Buffer.from('{"key":'+key+',"kind":"collection","order":'+JSON.stringify(f.members.map(m=>m.id))+',"upsert":['),...updates,Buffer.from(']}')];
   if(parts.reduce((n,p)=>n+p.length,0)<replace.reduce((n,p)=>n+p.length,0))patch=parts;
  }
  fields.push(Buffer.concat(patch??replace));
 }
 const output=[Buffer.from('{"schema":1,"base":'+JSON.stringify(previous.hash)+',"target":'+JSON.stringify(next.hash)+',"fields":[')];
 fields.forEach((f,i)=>{if(i)output.push(Buffer.from(','));output.push(f);});output.push(Buffer.from(']}'));return Buffer.concat(output);
}
export function rawEnvelope(meta,name,value){const header=JSON.stringify(meta);return Buffer.concat([Buffer.from('FCC1:'+header.slice(0,-1)+','+JSON.stringify(name)+':'),value,Buffer.from('}')]);}
export function rawWorldAck(buffer){const prefix=/^43(\d+)\[\{/.exec(buffer.subarray(0,40).toString());if(!prefix||buffer.at(-1)!==93||buffer.at(-2)!==125)return null;return {id:prefix[1],raw:buffer.subarray(3+prefix[1].length,buffer.length-1)};}

export function rawControl(buffer){
 if(buffer.length<6||buffer.subarray(0,5).toString()!=='FCC1:')return null;
 const out={};for(const f of objectFields(buffer,5)){if(f.key==='data'||f.key==='patch')out[f.key+'Raw']=buffer.subarray(f.start,f.end);else Object.defineProperty(out,f.key,{value:JSON.parse(buffer.subarray(f.start,f.end).toString()),enumerable:true});}return out;
}
function arraySlices(b,start,end){let p=skipSpace(b,start);if(b[p++]!==91)throw new Error('Expected JSON array');p=skipSpace(b,p);const list=[];if(b[p]===93)return list;while(p<end){const finish=valueEnd(b,p);list.push({start:p,end:finish});p=skipSpace(b,finish);if(b[p]===93)return list;if(b[p++]!==44)throw new Error('Invalid array delimiter');p=skipSpace(b,p);}throw new Error('Unterminated array');}
function fieldsMap(b,start=0,end=b.length){return new Map(objectFields(b,start,end).map(f=>[f.key,f]));}
function fieldJSON(b,fields,key){const f=fields.get(key);if(!f)throw new Error('Missing delta field: '+key);return JSON.parse(b.subarray(f.start,f.end).toString());}

export function applyRawDelta(baseRaw,patchRaw,baseIndex=null){
 const top=fieldsMap(patchRaw);const schema=fieldJSON(patchRaw,top,'schema'),base=fieldJSON(patchRaw,top,'base'),target=fieldJSON(patchRaw,top,'target');
 if(schema!==1||sha(baseRaw)!==base)throw new Error('Raw delta baseline mismatch');
 const index=baseIndex??indexWorld(baseRaw);if(index.hash!==base)throw new Error('Raw index mismatch');const oldFields=new Map(index.fields.map(f=>[f.key,f]));
 const entries=top.get('fields');if(!entries)throw new Error('Delta fields absent');
 const output=[Buffer.from('{')],seen=new Set();
 for(const [n,entry] of arraySlices(patchRaw,entries.start,entries.end).entries()){
  const fields=fieldsMap(patchRaw,entry.start,entry.end);const key=fieldJSON(patchRaw,fields,'key'),kind=fieldJSON(patchRaw,fields,'kind');if(typeof key!=='string'||seen.has(key))throw new Error('Duplicate delta key');seen.add(key);
  if(n)output.push(Buffer.from(','));output.push(Buffer.from(JSON.stringify(key)+':'));
  const old=oldFields.get(key);
  if(kind==='same'){if(!old)throw new Error('Missing baseline field');output.push(baseRaw.subarray(old.start,old.end));}
  else if(kind==='replace'){const value=fields.get('value');if(!value)throw new Error('Missing replacement value');output.push(patchRaw.subarray(value.start,value.end));}
  else if(kind==='collection'){
   if(!old?.members)throw new Error('Collection baseline missing');const docs=new Map(old.members.map(m=>[m.id,baseRaw.subarray(m.start,m.end)]));const order=fieldJSON(patchRaw,fields,'order');const upsert=fields.get('upsert');if(!Array.isArray(order)||!upsert)throw new Error('Collection delta invalid');const changed=new Set();
   for(const item of arraySlices(patchRaw,upsert.start,upsert.end)){const pair=arraySlices(patchRaw,item.start,item.end);if(pair.length!==2)throw new Error('Invalid document update');const id=JSON.parse(patchRaw.subarray(pair[0].start,pair[0].end).toString());if(typeof id!=='string'||changed.has(id)||documentId(patchRaw,pair[1].start,pair[1].end)!==id)throw new Error('Invalid document identity');changed.add(id);docs.set(id,patchRaw.subarray(pair[1].start,pair[1].end));}
   const ordered=new Set();output.push(Buffer.from('['));order.forEach((id,i)=>{if(typeof id!=='string'||ordered.has(id)||!docs.has(id))throw new Error('Invalid document order');ordered.add(id);if(i)output.push(Buffer.from(','));output.push(docs.get(id));});output.push(Buffer.from(']'));
  }else throw new Error('Unknown raw delta operation');
 }
 output.push(Buffer.from('}'));const raw=Buffer.concat(output);if(sha(raw)!==target)throw new Error('Raw delta checksum mismatch');return raw;
}
