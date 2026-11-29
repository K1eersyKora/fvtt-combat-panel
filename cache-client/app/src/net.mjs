import http from 'node:http';
import https from 'node:https';
import {pipeline} from 'node:stream/promises';
import {WebSocket} from 'ws';

const hop=new Set(['host','connection','keep-alive','proxy-authenticate','proxy-authorization','te','trailer','transfer-encoding','upgrade','content-length']);
export function cleanHeaders(headers){const out={};for(const [k,v] of Object.entries(headers))if(!hop.has(k.toLowerCase())&&!k.toLowerCase().startsWith('x-fcc-')&&v!==undefined)out[k]=v;return out;}
export function targetURL(upstream,raw){const target=new URL(upstream);const incoming=new URL(raw,'http://fcc.local');const prefix=target.pathname.replace(/\/$/,'');target.pathname=prefix+incoming.pathname;target.search=incoming.search;return target;}
export function upstreamHeaders(headers,target){const out=cleanHeaders(headers);out.host=target.host;if(out.origin)out.origin=target.origin;if(out.referer){try{const r=new URL(out.referer);out.referer=target.origin+r.pathname+r.search;}catch{delete out.referer;}}return out;}
export function responseHeaders(headers,upstream,options={}){const out=cleanHeaders(headers);if(out.location){try{const loc=new URL(out.location,upstream);if(loc.origin===new URL(upstream).origin)out.location=loc.pathname+loc.search+loc.hash;}catch{}}
 if(out['set-cookie'])out['set-cookie']=[].concat(out['set-cookie']).map(s=>{s=s.replace(/;\s*Domain=[^;]+/ig,'');return options.local?s.replace(/;\s*Secure\b/ig,'').replace(/;\s*SameSite=None\b/ig,'; SameSite=Lax'):s;});
 return out;
}
export async function forwardHTTP(req,res,upstream,extra={},options={}){
 const target=targetURL(upstream,req.url);const headers={...upstreamHeaders(req.headers,target),...extra};
 await new Promise((resolve,reject)=>{const q=(target.protocol==='https:'?https:http).request(target,{method:req.method,headers},async r=>{const h=responseHeaders(r.headers,upstream,options);res.writeHead(r.statusCode??502,h);try{await pipeline(r,res);resolve();}catch(e){reject(e);}});q.setTimeout(120000,()=>q.destroy(new Error('Upstream timeout')));q.on('error',reject);req.on('aborted',()=>q.destroy());req.pipe(q);});
}
export function makeUpstreamSocket(upstream,raw,headers,extra={},options={}){const target=targetURL(upstream,raw);target.protocol=target.protocol==='https:'?'wss:':'ws:';const hs=upstreamHeaders(headers,new URL(upstream));delete hs['sec-websocket-key'];delete hs['sec-websocket-version'];delete hs['sec-websocket-extensions'];delete hs['sec-websocket-protocol'];return new WebSocket(target,{headers:{...hs,...extra},perMessageDeflate:options.compression!==false,maxPayload:128*1024*1024,handshakeTimeout:15000});}
export const wsSend=(ws,data,binary=false)=>new Promise((resolve,reject)=>{if(ws.readyState!==WebSocket.OPEN)return reject(new Error('Connection closed'));ws.send(data,{binary},e=>e?reject(e):resolve());});
export const waitOpen=ws=>new Promise((resolve,reject)=>{if(ws.readyState===WebSocket.OPEN)return resolve();ws.once('open',resolve);ws.once('error',reject);ws.once('close',()=>reject(new Error('Connection closed before open')));});
