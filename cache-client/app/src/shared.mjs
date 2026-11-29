import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const VERSION='0.2.0';
export const PREFIX='/__fcc';
export const CONTROL='FCC1:';
export const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
export const validHash=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
export const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export const bytes=x=>Buffer.byteLength(JSON.stringify(x));
export async function readJSON(file,fallback=null){try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT'||e instanceof SyntaxError)return fallback;throw e;}}
export async function atomic(file,data){await fs.mkdir(path.dirname(file),{recursive:true});const tmp=file+'.'+crypto.randomUUID()+'.part';try{await fs.writeFile(tmp,data,{flag:'wx'});await fs.rename(tmp,file);}finally{await fs.unlink(tmp).catch(()=>{});}}
export async function jsonFile(file,value){await atomic(file,JSON.stringify(value));}
export function safeURLPath(raw){
 if(typeof raw!=='string'||!raw.startsWith('/')||raw.startsWith('//')||raw.length>8192||/[\r\n\0\\#]/.test(raw))throw new Error('Invalid resource path');
 const u=new URL(raw,'http://fcc.local');
 const decoded=decodeURIComponent(raw.split('?')[0]);
 if(/[\0\\:]/.test(decoded)||decoded.split('/').some(s=>s==='..'||s==='.'||s.endsWith('.')||s.endsWith(' ')))throw new Error('Unsafe resource path');
 return u.pathname+u.search;
}
const media=/\.(?:avif|webp|png|jpe?g|gif|svg|webm|mp4|m4v|mp3|ogg|wav|flac|woff2?|ttf|otf|hdr|ktx2?|glb|gltf|bin)$/i;
const code=/\.(?:m?js|css|json|hbs|html|wasm)$/i;
export function staticPath(raw){try{const p=decodeURIComponent(safeURLPath(raw).split('?')[0]);if(p.startsWith(PREFIX+'/')||/^\/(?:api|socket\.io|setup|join|auth|game)(?:\/|$)/.test(p)||/\/(?:packs|\.git|Config|Logs)\//i.test(p)||/\/(?:world|options|admin|license|package-lock|secrets?)\.(?:json|txt)$/i.test(p))return false;return media.test(p)||(/^\/(?:scripts|css|common|fonts|icons|modules|systems|templates)\//.test(p)&&code.test(p));}catch{return false;}}
const mimeTypes = {
  '.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css',
  '.json': 'application/json', '.html': 'text/html', '.hbs': 'text/plain', '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.ktx': 'image/ktx', '.ktx2': 'image/ktx2',
  '.avif': 'image/avif', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.hdr': 'image/vnd.radiance',
  '.webm': 'video/webm', '.mp4': 'video/mp4', '.m4v': 'video/mp4',
  '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.flac': 'audio/flac',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf'
};
export function mime(file){return mimeTypes[path.extname(file).toLowerCase()]??'application/octet-stream';}
export function sendJSON(res,status,data,extra={}){const b=Buffer.from(JSON.stringify(data));res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Content-Length':b.length,...extra});res.end(b);}
export async function bodyJSON(req,max=2*1024*1024){let size=0;const chunks=[];for await(const c of req){size+=c.length;if(size>max)throw new Error('Request too large');chunks.push(c);}return JSON.parse(Buffer.concat(chunks).toString()||'{}');}
export function worldRequest(s){if(typeof s!=='string')return null;const m=/^42(\d+)(\[.*)$/s.exec(s);if(!m)return null;try{const a=JSON.parse(m[2]);return a.length===1&&a[0]==='world'?m[1]:null;}catch{return null;}}
export function ack(s){if(typeof s!=='string')return null;const m=/^43(\d+)(\[.*)$/s.exec(s);if(!m)return null;try{const a=JSON.parse(m[2]);return a.length===1&&a[0]?.world&&a[0]?.userId?{id:m[1],world:a[0]}:null;}catch{return null;}}
export function sessionEvent(s){try{if(!s.startsWith('42['))return null;const a=JSON.parse(s.slice(2));return a[0]==='session'?a[1]:null;}catch{return null;}}
export const frame=o=>CONTROL+JSON.stringify(o);
export function control(s){if(!s.startsWith(CONTROL))return null;try{return JSON.parse(s.slice(CONTROL.length));}catch{return {type:'invalid'};}}
export function contextOf(w,namespace){const current=(w.users??[]).find(u=>(u._id??u.id)===w.userId);if(!current)return null;return sha(JSON.stringify({protocol:1,namespace,world:w.world.id,user:w.userId,role:current.role,release:w.release,system:[w.system?.id,w.system?.version],modules:(w.modules??[]).map(m=>[m.id,m.version]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])))}));}
export const serial=()=>{let p=Promise.resolve();return fn=>{p=p.then(fn);p.catch(()=>{});return p;};};
export const errorText=e=>String(e?.message??e).replace(/session=[^&\s]+/g,'session=[redacted]').slice(0,220);
