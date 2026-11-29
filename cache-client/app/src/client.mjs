import http from 'node:http';
import {WebSocketServer} from 'ws';
import {DiskStore} from './store.mjs';
import {AssetIntegrityError} from './asset-stream.mjs';
import {respondAsset} from './asset-response.mjs';
import {encodeResourcePath} from './catalog.mjs';
import {indexWorld,rawControl,applyRawDelta} from './raw-delta.mjs';
import {PREFIX,VERSION,sha,validHash,staticPath,safeURLPath,bodyJSON,sendJSON,worldRequest,sessionEvent,control,frame,contextOf,errorText} from './shared.mjs';
import {targetURL,upstreamHeaders,responseHeaders,forwardHTTP,makeUpstreamSocket,wsSend,waitOpen} from './net.mjs';

export async function startClient(config){
 const upstream=new URL(config.upstream);if(!['http:','https:'].includes(upstream.protocol)||upstream.username||upstream.password)throw new Error('Use an HTTP(S) server address without credentials');
 const store=await new DiskStore(config.cacheDir).init();const device=await store.deviceId();
 let hello=null;try{const r=await fetch(targetURL(upstream,PREFIX+'/hello'),{signal:AbortSignal.timeout(4000)});if(r.ok){const h=await r.json();if(h.protocol===1&&typeof h.namespace==='string')hello=h;}}catch{}
 const approved=new Map(),inflight=new Map(),sockets=new Set();let syncing=null, catalogEpoch=0;
 const maxAssetBytes=config.maxAssetBytes??256*1024*1024;
 const stats={mode:hello?'accelerated':'compatible',cacheHits:0,downloads:0,downloadedBytes:0,localBytes:0,integrityFailures:0,invalidations:0,worldFull:0,worldDelta:0,worldDecodedBytes:0,worldProtocolBytes:0,worldFallbacks:0,syncs:0,lastError:null,prefetch:{running:false,total:0,done:0,failed:0}};
 const log=e=>{stats.lastError=errorText(e);config.log?.(stats.lastError);};
 function assetKey(raw) {
  if (store.lookup(raw)) return raw;
  const base = raw.split('?')[0];
  if (store.lookup(base)?.seeded) return base;
  const encoded = encodeResourcePath(decodeURIComponent(base));
  return store.lookup(encoded)?.seeded ? encoded : raw;
 }
 async function sync(paths=null){
  if(!hello)return {accelerated:false};
  if(!paths&&syncing)return syncing;
  const task=(async()=>{const all=paths??Object.values(store.index.assets).map(a=>a.path);let changed=0;
   for(let i=0;i<all.length;i+=1000){
    const batch=all.slice(i,i+1000);
    const requested=new Set(batch);
    let accepted=false;
    for(let attempt=0;attempt<2&&!accepted;attempt++){
     const epoch=catalogEpoch;
     const r=await fetch(targetURL(upstream,PREFIX+'/catalog'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({paths:batch}),signal:AbortSignal.timeout(30000)});
     if(!r.ok)throw new Error('Resource catalogue unavailable');
     const data=await r.json();
     if(data.protocol!==1||data.namespace!==hello.namespace)throw new Error('Sync server identity changed; reconnect');
     if(epoch!==catalogEpoch)continue;
     for(const p of batch)approved.delete(p);
     const retired=[];
     for(const e of data.entries??[]){
      if(!requested.has(e.path)||!staticPath(e.path))continue;
      if(e.status==='ok'&&validHash(e.hash)){
       approved.set(e.path,e);
       if(store.lookup(e.path)?.hash!==e.hash)changed++;
      }else retired.push(store.retire(e.path));
     }
     await Promise.all(retired);
     accepted=true;
    }
    if(!accepted)throw new Error('Catalogue changed during synchronization');
   }
   stats.syncs++;return {accelerated:true,checked:all.length,changed};
  })();
  if(!paths)syncing=task;try{return await task;}catch(e){approved.clear();log(e);throw e;}finally{if(!paths)syncing=null;}
 }
 async function fetchAsset(raw,key,headers={},attempt=0){
  const epoch=catalogEpoch, before=approved.get(key);
  const url=targetURL(upstream,raw);const hs=upstreamHeaders(headers,url);delete hs['if-none-match'];delete hs['if-modified-since'];delete hs.range;delete hs['if-range'];
  hs['accept-encoding']='identity';
  const r=await fetch(url,{headers:hs,redirect:'manual',signal:AbortSignal.timeout(120000)});
  const response=Object.fromEntries(r.headers);
  const expected=response['x-fcc-asset-hash']??before?.hash;
  const declared=Number(response['x-fcc-asset-size']??before?.size??response['content-length']??NaN);
  if(declared>maxAssetBytes){await r.body?.cancel();return {passthrough:true};}
  const output={status:r.status,headers:responseHeaders(response,upstream,{local:true})};
  delete output.headers['content-encoding'];delete output.headers['content-length'];
  if(r.status===200&&r.body&&validHash(expected)){
   let result;
   try {
    result=await store.putStream(expected,r.body,{size:Number.isSafeInteger(declared)&&declared>=0?declared:undefined,maxBytes:maxAssetBytes});
   }catch(e){
    if(e instanceof AssetIntegrityError){
     stats.integrityFailures++;
     if(attempt===0){await sync([key]);return fetchAsset(raw,key,headers,1);}
     throw new Error('Resource changed during download; retry after synchronization');
    }
    if(!['EACCES','EPERM','EROFS','ENOSPC','EDQUOT','EBUSY'].includes(e.code))throw e;
    await r.body.cancel().catch(()=>{});
    log(new Error('缓存写入失败，改用原始网络响应：'+errorText(e)));
    return {passthrough:true};
   }
   stats.downloads++;stats.downloadedBytes+=result.size;
   const metadata={
    hash:expected,size:result.size,mime:response['content-type']??'application/octet-stream',
    headers:output.headers,retired:false,seeded:store.lookup(key)?.seeded===true
   };
   // Do not replace a newer catalogue result after a concurrent refresh.
   const stillCurrent=()=>catalogEpoch===epoch&&(approved.get(key)===before||approved.get(key)?.hash===expected);
   if(stillCurrent()){
    try{
     await store.asset(key,metadata);
     if(stillCurrent())approved.set(key,{path:key,status:'ok',...metadata});
    }catch(e){log(new Error('缓存索引写入失败：'+errorText(e)));}
   }
   return {...output,...result,hash:expected};
  }
  // Keep the existing compatible response behavior for non-catalogued URLs.
  output.body=Buffer.from(await r.arrayBuffer());
  if(r.status===200){stats.downloads++;stats.downloadedBytes+=output.body.length;}
  return output;
 }
 async function getAsset(raw,headers={}){
  const key=assetKey(raw);
  const valid=approved.get(key),cached=store.lookup(key);
  if(valid&&cached&&!cached.retired&&valid.hash===cached.hash){
   const file=await store.getBlob(cached.hash,cached.size);
   if(file&&approved.get(key)?.hash===cached.hash){
    stats.cacheHits++;stats.localBytes+=cached.size;
    return {status:200,file,hash:cached.hash,size:cached.size,headers:{...cached.headers,'content-type':cached.mime}};
   }
   if(!file)stats.integrityFailures++;
  }
  if(!inflight.has(key))inflight.set(key,fetchAsset(raw,key,headers).finally(()=>inflight.delete(key)));
  return inflight.get(key);
 }
 async function prefetch(paths){if(stats.prefetch.running)return;const unique=[...new Set(paths)].filter(p=>staticPath(p)).slice(0,10000);stats.prefetch={running:true,total:unique.length,done:0,failed:0};
  try{await sync([...new Set(unique.map(assetKey))]);let cursor=0;await Promise.all(Array.from({length:3},async()=>{while(cursor<unique.length){const p=unique[cursor++];try{const r=await getAsset(p);if(r.status!==200)stats.prefetch.failed++;}catch(e){stats.prefetch.failed++;log(e);}stats.prefetch.done++;}}));}finally{stats.prefetch.running=false;}
 }
 const server=http.createServer(async(req,res)=>{
  try{
   if(!/^127\.0\.0\.1(?::\d+)?$/.test(req.headers.host??''))return sendJSON(res,403,{error:'Loopback host required'});
   if(req.headers.origin&&req.headers.origin!=='http://'+req.headers.host)return sendJSON(res,403,{error:'Local origin required'});
   const u=new URL(req.url,'http://local');
   if(u.pathname===PREFIX+'/local/status'&&req.method==='GET')return sendJSON(res,200,{version:VERSION,...stats,rssBytes:process.memoryUsage.rss(),peakRssBytes:process.resourceUsage().maxRSS*1024});
   if(u.pathname===PREFIX+'/local/prefetch'&&req.method==='POST'){
    if(req.headers.origin!=='http://'+req.headers.host)return sendJSON(res,403,{error:'Same-origin request required'});
    const b=await bodyJSON(req);if(!Array.isArray(b.paths)||b.paths.some(x=>typeof x!=='string'))return sendJSON(res,400,{error:'Expected resource paths'});void prefetch(b.paths).catch(log);return sendJSON(res,202,{started:true});
   }
   if(u.pathname.startsWith(PREFIX+'/'))return sendJSON(res,404,{error:'Not found'});
   if(req.method==='GET'&&(u.pathname==='/game'||u.pathname==='/join'))await sync().catch(()=>{});
   if(hello&&['GET','HEAD'].includes(req.method)&&staticPath(req.url)){
    const raw=safeURLPath(req.url),key=assetKey(raw);
    if(syncing)await syncing.catch(()=>{});
    if(!approved.has(key)&&store.lookup(key))await sync([key]).catch(()=>{});
    const result=await getAsset(raw,req.headers);if(result.passthrough)return forwardHTTP(req,res,upstream,{}, {local:true});
    return await respondAsset(req,res,result);
   }
   await forwardHTTP(req,res,upstream,{}, {local:true});
  }catch(e){log(e);if(!res.headersSent)sendJSON(res,502,{error:errorText(e)});else res.destroy();}
 });
 const wss=new WebSocketServer({noServer:true,maxPayload:128*1024*1024,perMessageDeflate:true});
 server.on('upgrade',(req,socket,head)=>{
  if(!/^127\.0\.0\.1(?::\d+)?$/.test(req.headers.host??''))return socket.destroy();
  if(req.headers.origin&&req.headers.origin!=='http://'+req.headers.host)return socket.destroy();
  if(!new URL(req.url,'http://local').pathname.startsWith('/socket.io'))return socket.destroy();
  wss.handleUpgrade(req,socket,head,ws=>{
   sockets.add(ws);const upstreamWS=makeUpstreamSocket(upstream,req.url,req.headers,hello?{'X-FCC-Protocol':'1','X-FCC-Device':device}:{});
   let user=null,fromBrowser=Promise.resolve(),fromServer=Promise.resolve();const bases=new Map(),fallback=new Map(),timings=new Map();
   const fail=e=>{log(e);ws.close(1011,'Synchronization failed; reconnect');upstreamWS.close();};
   ws.on('message',(buffer,binary)=>{fromBrowser=fromBrowser.then(async()=>{await waitOpen(upstreamWS);const id=!binary?worldRequest(buffer.toString()):null;
    if(hello&&id!==null&&user){const start=performance.now();const base=await store.rawWorld(user);if(base)bases.set(id,base);timings.set(id,{started:start,baseReadMs:performance.now()-start,sent:performance.now()});await wsSend(upstreamWS,frame({type:'base',id,hash:base?.hash??null,context:base?.context??null}));}
    await wsSend(upstreamWS,buffer,binary);
   }).catch(fail);});
   upstreamWS.on('message',(buffer,binary)=>{
    let c;try{c=!binary?rawControl(buffer):null;}catch(e){return fail(e);}const s=!binary&&!c&&buffer.length<65536?buffer.toString():null;
    if(c?.type==='world'&&c.mode==='full'&&fallback.has(c.tx)){fallback.get(c.tx)(c);fallback.delete(c.tx);return;}
    if(c?.type==='invalidate'){
     catalogEpoch++;stats.invalidations++;
     for(const p of c.paths??[])if(staticPath(p))approved.delete(assetKey(p));
     return;
    }
    fromServer=fromServer.then(async()=>{
     if(c?.type==='world'){
      if(!hello||!user||c.schema!==1||!validHash(c.hash)||!validHash(c.context)||!/^\d+$/.test(c.id))throw new Error('Invalid world synchronization envelope');
      const entered=performance.now();let packet=c,raw;
      try{if(c.mode==='delta'){const base=bases.get(c.id);if(!base||base.context!==c.context||!c.patchRaw)throw new Error('World baseline unavailable');raw=applyRawDelta(base.raw,c.patchRaw);}else raw=c.dataRaw;
       if(!raw||sha(raw)!==c.hash)throw new Error('World checksum mismatch');
      }catch(e){stats.worldFallbacks++;packet=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{fallback.delete(c.tx);reject(new Error('Full world fallback timed out'));},30000);fallback.set(c.tx,p=>{clearTimeout(timer);resolve(p);});wsSend(upstreamWS,frame({type:'full',tx:c.tx})).catch(reject);});raw=packet.dataRaw;}
      if(!raw)throw new Error('World data absent');const indexed=indexWorld(raw);
      if(indexed.metadata.userId!==user||contextOf(indexed.metadata,hello.namespace+':'+device)!==packet.context||indexed.hash!==packet.hash)throw new Error('World identity or checksum mismatch');
      try{await store.rememberRawWorld(user,packet.context,raw,packet.hash);}catch(e){log(new Error('快照写入失败，下次将回退完整世界数据：'+errorText(e)));}bases.delete(c.id);
      const measured=timings.get(c.id);timings.delete(c.id);stats[packet.mode==='delta'?'worldDelta':'worldFull']++;stats.worldDecodedBytes+=raw.length;stats.worldProtocolBytes+=buffer.length;stats.lastWorld={mode:packet.mode,decodedBytes:raw.length,protocolBytes:buffer.length,world:indexed.metadata.world.id,user,timings:{baseReadMs:measured?.baseReadMs??null,upstreamMs:measured?entered-measured.sent:null,restoreAndPersistMs:performance.now()-entered}};
      await wsSend(ws,Buffer.concat([Buffer.from('43'+packet.id+'['),raw,Buffer.from(']')]),false);await wsSend(upstreamWS,frame({type:'commit',tx:packet.tx,hash:packet.hash}));return;
     }
     if(c)throw new Error('Unexpected synchronization control frame');
     if(s){const session=sessionEvent(s);if(session)user=session.userId??null;}
     await wsSend(ws,buffer,binary);
    }).catch(fail);
   });
   ws.on('error',()=>{});upstreamWS.on('error',fail);ws.on('close',()=>{upstreamWS.close();sockets.delete(ws);fallback.clear();});upstreamWS.on('close',()=>ws.close());
  });
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(config.port??0,'127.0.0.1',resolve);});
 return {server,store,stats,hello,url:'http://127.0.0.1:'+server.address().port,sync,prefetch,close:async()=>{for(const ws of sockets)ws.terminate();await new Promise(r=>wss.close(r));await new Promise(r=>server.close(r));}};
}
