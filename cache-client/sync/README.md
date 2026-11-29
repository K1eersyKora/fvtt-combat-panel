# FVTT Cache Sync Gateway 0.2.0

1. Extract the Windows x64 ZIP on the Foundry host. Copy `server-config.example.json` to `server-config.json`. Set `dataRoot` to the Foundry Data directory, `appRoot` to the application directory if you also want to catalogue core static files, and `cacheDir` to a writable directory.
2. Keep Foundry listening on port `30000` or set `upstream` to its actual origin. Start the gateway with `powershell -NoProfile -ExecutionPolicy Bypass -File .\Start-Sync-Server.ps1`. Use `-Config` to select an alternate configuration file.
3. Route public HTTPS and WebSocket traffic to the gateway at `127.0.0.1:43435` using the included nginx or Caddy example. Replace `foundry.example.com` with your own hostname and share that origin with players.

The gateway hashes catalogue files as streams and forwards resource responses from Foundry. A seeded client's catalogue checks transfer metadata, and cache hits serve the previously verified files from the player's disk.

## 中文说明

将示例复制为 `server-config.json`，填写 Foundry Data 目录和可写缓存目录，按需填写 Foundry 应用目录。示例中 Foundry 监听 `30000`，同步网关监听本机 `43435`。运行 `Start-Sync-Server.ps1` 后，用 nginx 或 Caddy 模板配置外部 HTTPS 域名，将该域名提供给玩家。
