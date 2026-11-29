(() => {
  if (globalThis.__FCC_ASSET_BRIDGE) return;
  globalThis.__FCC_ASSET_BRIDGE = true;
  const extension = /\.(?:avif|webp|png|jpe?g|gif|svg|webm|mp4|m4v|mp3|ogg|wav|flac|woff2?|ttf|otf|hdr|ktx2?|glb|m?js|css|json|hbs|wasm)(?:\?|$)/i;
  function collect() {
    const paths = new Set(); const seen = new WeakSet();
    const add = value => { if (typeof value !== 'string' || value.length > 8192 || !extension.test(value) || /^(?:data|blob|javascript):/i.test(value)) return;
      try { const url = new URL(value, location.origin + '/'); if (url.origin === location.origin && !url.pathname.startsWith('/socket.io')) paths.add(url.pathname + url.search); } catch {} };
    const walk = (v, depth = 0) => { if (depth > 16 || v == null) return; if (typeof v === 'string') { if (v.length < 8192) add(v); if (v.includes('<') && v.length < 1000000) for (const m of v.matchAll(/(?:src|href)=["']([^"']+)["']/gi)) add(m[1]); return; } if (typeof v !== 'object' || seen.has(v)) return; seen.add(v); for (const x of Object.values(v)) walk(x, depth + 1); };
    for (const name of ['actors','items','scenes','journal','playlists','tables']) for (const doc of game[name] ?? []) {
      if (game.user.isGM || doc.testUserPermission?.(game.user, 'LIMITED')) walk(doc._source);
    }
    if (globalThis.canvas?.scene) {
      add(canvas.scene.background?.src); add(canvas.scene.foreground);
      for (const token of canvas.scene.tokens ?? []) if (game.user.isGM || !token.hidden) add(token.texture?.src);
      for (const tile of canvas.scene.tiles ?? []) if (game.user.isGM || !tile.hidden) add(tile.texture?.src);
    }
    for (const pack of game.packs ?? []) if (game.user.isGM || pack.visible) { add(pack.metadata?.banner); for (const entry of pack.index ?? []) add(entry.img); }
    for (const mod of game.modules ?? []) if (mod.active) for (const key of ['scripts','esmodules','styles']) for (const value of mod[key] ?? []) add('modules/' + mod.id + '/' + value);
    for (const e of performance.getEntriesByType('resource')) add(e.name);
    return [...paths];
  }
  globalThis.fccPreloadVisible = async () => {
    if (!globalThis.game?.ready) throw new Error('请等待世界加载完成');
    const status = await fetch('/__fcc/local/status', {cache:'no-store'}).then(r=>r.ok?r.json():null).catch(()=>null);
    if (!status || status.mode !== 'accelerated') { ui.notifications?.info('完整预下载需要连接服务器同步组件。'); return; }
    const paths = collect();
    const r = await fetch('/__fcc/local/prefetch', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({paths})});
    if (!r.ok) throw new Error('无法开始预下载');
    ui.notifications?.info('已开始后台预下载 ' + paths.length + ' 个可见资源。');
  };
  let attempts = 0;
  const timer = setInterval(() => { attempts++; if (attempts > 180) return clearInterval(timer); if (globalThis.game?.ready && globalThis.canvas?.ready) { clearInterval(timer); void fccPreloadVisible().catch(()=>{}); } }, 2000);
})();
