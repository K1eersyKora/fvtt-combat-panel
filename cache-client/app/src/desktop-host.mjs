import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {startClient} from './client.mjs';
import {profileName,serverOrigin} from './profiles.mjs';
import {VERSION,readJSON,jsonFile,bodyJSON,sendJSON,errorText} from './shared.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const dataArg=process.argv.indexOf('--data-dir');
const dataRoot=path.resolve(dataArg>=0?process.argv[dataArg+1]:path.join(process.env.LOCALAPPDATA??process.cwd(),'FVTTCacheClient'));
await fs.mkdir(dataRoot,{recursive:true});
const profilesFile=path.join(dataRoot,'profiles.json');
let profiles=await readJSON(profilesFile,null);
if(!Array.isArray(profiles)){profiles=[];await jsonFile(profilesFile,profiles);}
const token=crypto.randomBytes(32).toString('hex');const active=new Map();let controlOrigin=null;
const publicProfile=p=>({...p,state:active.get(p.id)?{url:active.get(p.id).url,stats:active.get(p.id).stats}:null});
const server=http.createServer(async(req,res)=>{
 try{
  if(req.headers.host!==new URL(controlOrigin).host)return sendJSON(res,403,{error:'Local host required'});
  const u=new URL(req.url,controlOrigin);
  if(u.pathname==='/'&&req.method==='GET'){
   if(u.searchParams.get('token')!==token)return sendJSON(res,401,{error:'Open the desktop client to continue'});
   const html=await fs.readFile(path.join(here,'../ui/index.html'));res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'"});return res.end(html);
  }
  if(['/ui/app.js','/ui/style.css'].includes(u.pathname)&&req.method==='GET'){
   const body=await fs.readFile(path.join(here,'..',u.pathname));res.writeHead(200,{'Content-Type':u.pathname.endsWith('.js')?'application/javascript':'text/css','Cache-Control':'no-store'});return res.end(body);
  }
  if(!u.pathname.startsWith('/api/')||req.headers['x-fcc-app']!==token||(req.headers.origin&&req.headers.origin!==controlOrigin))return sendJSON(res,403,{error:'Desktop authorization required'});
  if(req.method==='GET'&&u.pathname==='/api/profiles')return sendJSON(res,200,{version:VERSION,dataRoot,profiles:profiles.map(publicProfile)});
  if(req.method!=='POST')return sendJSON(res,405,{error:'Method not allowed'});
  const b=await bodyJSON(req,65536);
  if(u.pathname==='/api/save'){
   const url=serverOrigin(String(b.url));
   const existing=profiles.find(p=>p.id===b.id);if(existing&&active.has(existing.id))throw new Error('请先关闭此连接，再修改服务器配置');
   const id=existing?.id??crypto.randomUUID();const p={id,name:profileName(url,b.name),url,cacheDir:path.resolve(String(b.cacheDir||path.join(dataRoot,'servers',id))),port:existing?.port??0};
   if(existing)profiles=profiles.map(x=>x.id===id?p:x);else profiles.push(p);await jsonFile(profilesFile,profiles);return sendJSON(res,200,publicProfile(p));
  }
  const p=profiles.find(p=>p.id===b.id);if(!p)return sendJSON(res,404,{error:'服务器配置不存在'});
  if(u.pathname==='/api/connect'){
   let client=active.get(p.id);if(!client){client=await startClient({upstream:p.url,cacheDir:p.cacheDir,port:p.port,log:m=>console.error(m)});active.set(p.id,client);p.port=client.server.address().port;await jsonFile(profilesFile,profiles);}
   return sendJSON(res,200,{id:p.id,name:p.name,url:client.url,cacheDir:p.cacheDir,mode:client.stats.mode});
  }
  if(u.pathname==='/api/disconnect'){const client=active.get(p.id);if(client){await client.close();active.delete(p.id);}return sendJSON(res,200,{ok:true});}
  if(u.pathname==='/api/sync'){const client=active.get(p.id);if(!client)throw new Error('请先连接服务器');return sendJSON(res,200,await client.sync());}
  if(u.pathname==='/api/cache-size'){const client=active.get(p.id);return sendJSON(res,200,client?await client.store.stats():{bytes:null});}
  return sendJSON(res,404,{error:'Not found'});
 }catch(e){sendJSON(res,400,{error:errorText(e)});}
});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
controlOrigin='http://127.0.0.1:'+server.address().port;
console.log(JSON.stringify({ready:true,url:controlOrigin+'/?token='+token}));
let closing=false;async function close(){if(closing)return;closing=true;for(const c of active.values())await c.close();await new Promise(r=>server.close(r));process.exit(0);}
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,close);
process.stdin.resume();process.stdin.on('end',close);process.stdin.on('data',b=>{if(String(b).includes('quit'))void close();});
