# FVTT Cache Client 0.2.0

Extract the Windows x64 ZIP and run `FVTT-Cache-Client.exe`. The launcher requires the Microsoft Edge WebView2 Runtime and .NET Framework 4.8. The ZIP includes Node.js and the WebView2 SDK libraries. The launcher saves profiles and caches in `%LOCALAPPDATA%\FVTTCacheClient` by default.

Choose **添加服务器** (Add server), enter the origin provided by your GM, then choose **进入世界** (Enter world). A Sync Gateway enables verified asset reuse and change notifications. A direct Foundry connection uses compatibility mode.

Close the launcher before importing an offline resource pack. With no arguments, the script prompts for the pack and the server profile. Use the same public origin you will connect to in the launcher.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Import-Offline-Pack.ps1 -Pack 'D:\Session Assets.zip' -Server https://foundry.example.com
```

## 中文说明

解压 Windows x64 便携包，双击 `FVTT-Cache-Client.exe`。系统需具备 Microsoft Edge WebView2 Runtime 与 .NET Framework 4.8。应用默认在 `%LOCALAPPDATA%\FVTTCacheClient` 保存配置与缓存。

点击「添加服务器」，填入主持人提供的同步网关地址，保存后点击「进入世界」。导入前退出客户端。可以用上面的命令直接指定资源包，也可以只运行脚本，按提示输入 ZIP 或解压目录，并选已有配置或填写网关地址。

## Build an offline pack / 管理员导出资源包

```powershell
.\Build-Offline-Pack.ps1 -DataRoot 'C:\FoundryVTT\Data' -Paths 'modules/my-map/assets,worlds/my-world/maps,systems/my-system/audio' -OutZip 'D:\Session Assets.zip' -PackName 'Session assets'
```

Select Foundry Data-relative paths or root-relative asset URLs under `modules`, `worlds` and `systems`. Directories are scanned recursively. Distribute the ZIP and its `.sha256.json` to the intended players. Each asset is limited to 256 MiB and the single-volume ZIP must stay below 4 GiB. Export multiple groups for larger collections. Add `-ManifestOnly` to write `fvtt-seed-manifest.json` and its hash next to the requested ZIP path. Import a manifest directory with `-AssetRoot` if its assets are stored separately.

目录递归扫描，使用同步网关的静态资源允许列表。每个文件最大 256 MiB，单卷 ZIP 须小于 4 GiB。请仅分发玩家有权收到的资源。加 `-ManifestOnly` 可只导出清单和哈希，资源位于其他目录时，导入可用 `-AssetRoot` 指向该目录。
