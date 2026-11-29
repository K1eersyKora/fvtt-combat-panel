const $=id=>document.getElementById(id);
$('url').readOnly=true;
const token=new URL(location.href).searchParams.get('token');history.replaceState(null,'','/');
let profiles=[],selected=null,editing=null;
const size=n=>n==null?'—':n>=1048576?(n/1048576).toFixed(1)+' MB':n>=1024?(n/1024).toFixed(1)+' KB':n+' B';
async function api(name,data){const r=await fetch('/api/'+name,{method:data?'POST':'GET',headers:{'X-FCC-App':token,...(data?{'Content-Type':'application/json'}:{})},body:data?JSON.stringify(data):undefined});const result=await r.json();if(!r.ok)throw new Error(result.error??'请求失败');return result;}
function tell(text,error=false){$('status').textContent=text;$('status').classList.toggle('error',error);}
function native(message){if(window.chrome?.webview){window.chrome.webview.postMessage(message);return true;}return false;}
function render(){
 const list=$('servers');list.replaceChildren();for(const p of profiles){const b=document.createElement('button');b.className='server'+(p.id===selected?' selected':'');b.textContent=p.name;const small=document.createElement('small');small.textContent=new URL(p.url).host;b.append(small);b.onclick=()=>{selected=p.id;render();};list.append(b);}
 const p=profiles.find(p=>p.id===selected);
 for(const id of ['connect','sync','folder','edit','disconnect'])$(id).disabled=!p||$(id).dataset.busy==='true';
 if(!p){$('name').textContent='尚未配置服务器';$('url').value='';$('cache-path').textContent='';return;}
 $('name').textContent=p.name;$('url').value=p.url;$('cache-path').textContent=p.cacheDir;
 const s=p.state?.stats;$('mode').className='mode'+(s?(s.mode==='accelerated'?' good':' compatible'):'');$('mode').textContent=s?(s.mode==='accelerated'?'增量同步已连接':'兼容连接 · 未接同步服务'):'尚未连接';
 $('hits').textContent=s?String(s.cacheHits):'—';$('world').textContent=s?.lastWorld?(s.lastWorld.mode==='delta'?'增量更新':'完整快照'):'—';$('world-detail').textContent=s?.lastWorld?('本次还原 '+size(s.lastWorld.decodedBytes)):'等待首次进入';$('downloads').textContent=s?size(s.downloadedBytes):'—';$('prefetch').textContent=s?.prefetch.running?`预下载 ${s.prefetch.done} / ${s.prefetch.total}`:'新资源与更新的资源';
}
async function refresh(){const r=await api('profiles');profiles=r.profiles;selected??=profiles[0]?.id;$('version').textContent=r.version;render();}
async function busy(id,fn){const b=$(id);b.dataset.busy='true';b.disabled=true;try{await fn();}catch(e){tell(e.message,true);}finally{delete b.dataset.busy;b.disabled=!selected;}}
$('connect').onclick=()=>busy('connect',async()=>{const p=profiles.find(p=>p.id===selected);if($('url').value!==p.url)throw new Error('地址已修改，请在“编辑”中保存后连接');tell('正在连接并核对资源清单…');const r=await api('connect',{id:selected});if(!native({type:'openGame',...r}))window.open(r.url+'/join','fcc-game');await refresh();tell(r.mode==='accelerated'?'已接入同步网关，正在打开游戏窗口。':'已打开兼容连接。部署服务器同步组件后，可启用完整增量加速。');});
$('sync').onclick=()=>busy('sync',async()=>{tell('正在检测资源变化…');const r=await api('sync',{id:selected});tell(r.accelerated?`检测完成：${r.checked} 个资源，${r.changed} 项待更新。`:'当前为直连模式；请先配置服务器同步组件。');await refresh();});
$('disconnect').onclick=()=>busy('disconnect',async()=>{native({type:'closeGame',id:selected});await api('disconnect',{id:selected});await refresh();tell('连接已关闭，本地缓存保留。');});
$('folder').onclick=()=>{const p=profiles.find(p=>p.id===selected);if(!native({type:'openFolder',path:p.cacheDir}))tell('缓存目录：'+p.cacheDir);};
function edit(isNew){const p=isNew?null:profiles.find(p=>p.id===selected);editing=p?.id??null;$('edit-name').value=p?.name??'';$('edit-url').value=p?.url??'';$('edit-path').value=p?.cacheDir??'';$('editor-title').textContent=isNew?'添加服务器':'服务器配置';$('editor').showModal();}
$('add').onclick=()=>edit(true);$('edit').onclick=()=>edit(false);$('cancel').onclick=()=>$('editor').close();$('choose').onclick=()=>{if(!native({type:'chooseFolder',current:$('edit-path').value}))$('edit-path').focus();};
$('form').onsubmit=async e=>{e.preventDefault();try{const p=await api('save',{id:editing,name:$('edit-name').value,url:$('edit-url').value,cacheDir:$('edit-path').value});selected=p.id;$('editor').close();await refresh();tell('配置已保存。');}catch(e){tell(e.message,true);}};
if(window.chrome?.webview)window.chrome.webview.addEventListener('message',e=>{if(e.data?.type==='folderSelected')$('edit-path').value=e.data.path;if(e.data?.type==='error')tell(e.data.message,true);});
refresh().catch(e=>tell(e.message,true));setInterval(()=>refresh().catch(()=>{}),2000);
