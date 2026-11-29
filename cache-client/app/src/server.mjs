import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import {WebSocketServer} from 'ws';
import {Catalog} from './catalog.mjs';
import {DiskStore} from './store.mjs';
import {indexWorld,storedIndex,buildRawDelta,rawEnvelope,rawWorldAck} from './raw-delta.mjs';
import {VERSION,PREFIX,CONTROL,sha,validHash,readJSON,jsonFile,bodyJSON,sendJSON,staticPath,worldRequest,ack,sessionEvent,frame,control,contextOf,errorText} from './shared.mjs';
import {forwardHTTP,makeUpstreamSocket,wsSend,waitOpen} from './net.mjs';

export async function startServer(config){
 const upstream=new URL(config.upstream);if(!['http:','https:'].includes(upstream.protocol)||upstream.username||upstream.password)throw new Error('Invalid upstream URL');
 const root=path.resolve(config.cacheDir??'server-cache');const store=await new DiskStore(root).init();
 const identityFile=path.join(root,'identity.json');let identity=await readJSON(identityFile);if(!identity){identity={namespace:crypto.randomUUID()};await jsonFile(identityFile,identity);}
 const namespace=identity.namespace;
 const catalog=new Catalog(config);const sockets=new Set();
 const stats={connections:0,full:0,delta:0,rawWorldBytes:0,sentWorldBytes:0,fallback:0,lastTransformMs:0};
 const server=http.createServer(async(req,res)=>{
  try{
   const u=new URL(req.url,'http://local');
   if(u.pathname===PREFIX+'/hello'&&req.method==='GET')return sendJSON(res,200,{protocol:1,version:VERSION,namespace,worldDelta:config.worldDelta!==false});
   if(u.pathname===PREFIX+'/catalog'&&req.method==='POST'){
    const body=await bodyJSON(req);if(!Array.isArray(body.paths)||body.paths.length>5000||body.paths.some(x=>typeof x!=='string'))return sendJSON(res,400,{error:'Invalid path list'});
    const entries=await catalog.entries([...new Set(body.paths)]);return sendJSON(res,200,{protocol:1,namespace,revision:sha(JSON.stringify(entries)),entries});
   }
   if(u.pathname.startsWith(PREFIX+'/'))return sendJSON(res,404,{error:'Not found'});
   let extra={};if(['GET','HEAD'].includes(req.method)&&staticPath(req.url)){
    const entry=await catalog.entry(req.url).catch(()=>null);if(entry?.status==='ok')extra={'X-FCC-Asset-Hash':entry.hash,'X-FCC-Asset-Size':String(entry.size)};
   }
   // Add response metadata, never a new file-serving bypass around Foundry.
   const original=res.writeHead;res.writeHead=function(code,headers){return original.call(this,code,{...headers,...extra,'X-FCC-Namespace':namespace});};
   await forwardHTTP(req,res,upstream);
  }catch(e){if(!res.headersSent)sendJSON(res,502,{error:errorText(e)});else res.destroy();}
 });
 const wss=new WebSocketServer({noServer:true,maxPayload:128*1024*1024,perMessageDeflate:true});
 server.on('upgrade',(req,socket,head)=>{
  const url=new URL(req.url,'http://local');if(!url.pathname.endsWith('/socket.io/')&&!url.pathname.endsWith('/socket.io'))return socket.destroy();
  wss.handleUpgrade(req,socket,head,ws=>{
   const accelerated=req.headers['x-fcc-protocol']==='1';
   const device=/^[a-zA-Z0-9-]{16,64}$/.test(req.headers['x-fcc-device']??'')?req.headers['x-fcc-device']:'anonymous';
   const localUpstream=['127.0.0.1','localhost','[::1]'].includes(upstream.hostname);
   // A same-host hop need not spend CPU compressing 47 MB that will immediately
   // be decoded again. WAN transport to the cache client remains compressed.
   const upstreamWS=makeUpstreamSocket(upstream,req.url,req.headers,{}, {compression:!localUpstream});sockets.add(ws);stats.connections++;
   const requested=new Set(),bases=new Map(),pending=new Map();let user=null;let incoming=Promise.resolve(),outgoing=Promise.resolve();
   const fail=()=>{ws.close(1011,'Upstream unavailable');upstreamWS.close();};
   const dirty=p=>{if(accelerated&&ws.readyState===1)ws.send(frame({type:'invalidate',paths:[p]}));};catalog.on('dirty',dirty);
   const safeSend=(target,data,binary=false)=>wsSend(target,data,binary);
   ws.on('message',(buffer,binary)=>{
    const s=binary?null:buffer.toString();const c=accelerated&&s?control(s):null;
    if(c){
     if(c.type==='base'&&typeof c.id==='string'&&/^\d+$/.test(c.id))bases.set(c.id,{hash:validHash(c.hash)?c.hash:null,context:validHash(c.context)?c.context:null});
     if(c.type==='commit'&&typeof c.tx==='string'){const p=pending.get(c.tx);if(p&&p.hash===c.hash){clearTimeout(p.timer);pending.delete(c.tx);}}
     if(c.type==='full'&&typeof c.tx==='string'){const p=pending.get(c.tx);if(p){stats.fallback++;safeSend(ws,rawEnvelope({...p.meta,mode:'full'},'data',p.raw),false).catch(fail);}}
     return;
    }
    outgoing=outgoing.then(async()=>{await waitOpen(upstreamWS);if(s!==null){const id=worldRequest(s);if(id!==null)requested.add(id);}await safeSend(upstreamWS,buffer,binary);}).catch(fail);
   });
   upstreamWS.on('message',(buffer,binary)=>{
    incoming=incoming.then(async()=>{
     if(!accelerated||binary)return safeSend(ws,buffer,binary);
     const session=buffer.length<65536?sessionEvent(buffer.toString()):null;if(session)user=session.userId??null;
     const data=rawWorldAck(buffer);if(!data||!requested.has(data.id))return safeSend(ws,buffer,false);
     requested.delete(data.id);const base=bases.get(data.id);bases.delete(data.id);
     if(!user||config.worldDelta===false)return safeSend(ws,buffer,false);
     const start=performance.now();const raw=data.raw;let index;try{index=indexWorld(raw);}catch(e){stats.lastError='Unsupported world shape; using native response';return safeSend(ws,buffer,false);}if(index.metadata.userId!==user)return safeSend(ws,buffer,false);
     const context=contextOf(index.metadata,namespace+':'+device);if(!context)return safeSend(ws,buffer,false);
     const hash=index.hash,tx=crypto.randomUUID();let patch=null;
     const meta={type:'world',schema:1,mode:'full',id:data.id,tx,context,hash};
     if(base?.context===context&&base.hash){const previous=await readJSON(path.join(root,'indexes',context,base.hash+'.json'));if(previous){const candidate=buildRawDelta(raw,index,previous);if(candidate&&candidate.length<raw.length*0.85){meta.mode='delta';patch=candidate;}}}
     // Only document hashes and IDs are retained on the server. The client
     // chooses an immutable baseline; no previous world object is loaded here.
     try{await jsonFile(path.join(root,'indexes',context,hash+'.json'),storedIndex(index));}catch(e){stats.lastError='Snapshot index unavailable: '+errorText(e);}
     const timer=setTimeout(()=>pending.delete(tx),180000);timer.unref();pending.set(tx,{raw,hash,meta,timer});
     const encoded=rawEnvelope(meta,patch?'patch':'data',patch??raw);stats[meta.mode]++;stats.rawWorldBytes+=raw.length;stats.sentWorldBytes+=encoded.length;stats.lastTransformMs=performance.now()-start;
     await safeSend(ws,encoded,false);
    }).catch(fail);
   });
   ws.on('error',()=>{});upstreamWS.on('error',fail);
   ws.on('close',()=>{upstreamWS.close();sockets.delete(ws);catalog.off('dirty',dirty);for(const p of pending.values())clearTimeout(p.timer);pending.clear();});
   upstreamWS.on('close',()=>ws.close());
  });
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(config.port??43435,config.bind??'127.0.0.1',resolve);});
 return {server,catalog,stats,namespace,url:'http://127.0.0.1:'+server.address().port,close:async()=>{for(const s of sockets)s.terminate();catalog.close();await new Promise(r=>wss.close(r));await new Promise(r=>server.close(r));}};
}
