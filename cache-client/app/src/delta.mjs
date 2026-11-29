import {sha,validHash} from './shared.mjs';

// Object member order and array order are preserved so the restored JSON has an
// exact, reproducible SHA-256. No JSON merge semantics or prototype assignment.
const text=x=>JSON.stringify(x);
const id=x=>x&&typeof x==='object'&&!Array.isArray(x)?(typeof x._id==='string'?x._id:typeof x.id==='string'?x.id:null):null;
const index=a=>{if(!Array.isArray(a)||!a.length)return null;const m=new Map();for(const x of a){const k=id(x);if(k===null||m.has(k))return null;m.set(k,x);}return m;};
export function createDelta(base,next){
 const fields=[];
 for(const key of Object.keys(next)){
  const value=next[key];
  if(Object.hasOwn(base,key)&&text(base[key])===text(value)){fields.push({key,kind:'same'});continue;}
  const a=index(base[key]),b=index(value);
  if(a&&b){const upsert=[];for(const [k,v] of b)if(!a.has(k)||text(a.get(k))!==text(v))upsert.push([k,v]);const patch={key,kind:'collection',order:[...b.keys()],upsert};if(text(patch).length<text(value).length){fields.push(patch);continue;}}
  fields.push({key,kind:'replace',value});
 }
 return {schema:1,base:sha(text(base)),target:sha(text(next)),fields};
}
export function applyDelta(base,patch){
 if(patch?.schema!==1||!validHash(patch.base)||!validHash(patch.target)||sha(text(base))!==patch.base||!Array.isArray(patch.fields))throw new Error('Delta baseline mismatch');
 const result=Object.create(null);const seen=new Set();
 for(const f of patch.fields){
  if(typeof f.key!=='string'||seen.has(f.key))throw new Error('Duplicate delta field');seen.add(f.key);
  let value;
  if(f.kind==='same'){if(!Object.hasOwn(base,f.key))throw new Error('Missing baseline field');value=base[f.key];}
  else if(f.kind==='replace')value=f.value;
  else if(f.kind==='collection'){
   const entries=index(base[f.key]);if(!entries||!Array.isArray(f.order)||!Array.isArray(f.upsert))throw new Error('Invalid collection delta');
   const updated=new Set();for(const pair of f.upsert){if(!Array.isArray(pair)||pair.length!==2||typeof pair[0]!=='string'||updated.has(pair[0])||id(pair[1])!==pair[0])throw new Error('Invalid document update');updated.add(pair[0]);entries.set(pair[0],pair[1]);}
   const ordered=new Set();value=f.order.map(k=>{if(typeof k!=='string'||ordered.has(k)||!entries.has(k))throw new Error('Invalid document order');ordered.add(k);return entries.get(k);});
  }else throw new Error('Unknown delta operation');
  Object.defineProperty(result,f.key,{value,enumerable:true,configurable:true,writable:true});
 }
 if(sha(text(result))!==patch.target)throw new Error('Delta result hash mismatch');
 return result;
}
