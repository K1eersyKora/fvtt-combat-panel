# 3D Canvas 渲染加速与本地缓存客户端使用说明

本指南涵盖两套互相独立、可按需单独或组合使用的 Foundry VTT 性能工具：

1. **`fvtt-3d-canvas-turbo`（v1.0.0）**：零强制依赖的 Foundry VTT 3D Canvas 运行时加速与显存回收模组，不改动任何 3D 模型文件（GLB）或 3D Canvas 插件源码。
2. **`FVTT 缓存客户端` + `同步网关`（v0.2.0）**：面向远程联机服务器的 Windows 桌面缓存客户端与同机同步网关，支持离线资源包一键导入，避免玩家每次进入服务器重复下载大体积 `.glb` / `.webp` / `.ogg` 资源耗尽服务器流量。

- 发行页与安装包下载：[3d-perf-cache-v1.0.0](https://github.com/K1eersyKora/fvtt-combat-panel/releases/tag/3d-perf-cache-v1.0.0)
- 模组源码：[submodules/fvtt-3d-canvas-turbo/](../submodules/fvtt-3d-canvas-turbo/)
- 缓存客户端与网关源码：[cache-client/](../cache-client/)

---

## 一、3D Canvas 渲染加速与显存优化（`fvtt-3d-canvas-turbo 1.0.0`）

### 1.1 适用范围与零依赖设计

- **优化对象**：Foundry VTT 的 **3D Canvas（`levels-3d-preview` 8.0.0 / Three.js r132）** 运行时渲染、描边、阴影、迷雾、模型加载与切景显存管理，验证环境为 Foundry 13.351（兼容 v12–v13）。
- **严格零强制依赖**：`module.json` 不声明任何 `requires` 依赖，不绑定 D&D 5e 等特定规则系统，也不强制要求 `lib-wrapper`：
  - 任何人、任何规则系统、任何来源的 3D Canvas 均可一键安装并勾选启用，不会触发 Foundry 依赖拦截弹窗；
  - 若当前世界未安装或未启用 `levels-3d-preview`，模组会自动进入 `standby` 静默待机，**0 报错、0 HTTP 404、不影响 2D 跑团**；
  - 若世界启用了 `lib-wrapper`，优先通过 `libWrapper` 注册；未安装 `lib-wrapper` 时自动切换内置安全链式包装器。

### 1.2 核心优化项（默认零画损）

| 模块能力 | 优化内容 | 效果 |
| --- | --- | --- |
| **选中描边裁剪** | 消除 `OutlinePass` 在玩家控制/选中棋子时每帧重绘全图阴影与全屏深度，改为仅对选中棋子紧致屏幕区域做深度裁剪 | 可见边与墙后隐藏边 0 像素差异，显著消除选中棋子掉帧 |
| **零画损主阴影缓存** | 严格校验光源与全部投影物体（含棋子、门、齿轮、动画）状态，静止帧直接复用 4096 阴影图，任意变化立即完整重绘 | 阴影图逐字节一致，大幅降低静止与轻交互帧耗 |
| **雾效合并与缓存** | 缓存材质 Fog uniform，并将移动动画期间同帧高频触发的 `sightRefresh` 合并刷新，拦截切景晚到回调 | 消除移动尾帧毛刺与切景异常 |
| **切景显存 LRU 回收** | 按引用计数自动释放离开场景后的零引用模型几何、BVH、材质、独立纹理与 GLTF parser 缓冲（默认保留当前景 + 最近离开 1 景） | 防止连续切换多张 3D 地图后显存持续爬坡吃满 |
| **安全静态 GLB 合批与空间剔除** | 拦截高重复度静态 GLB，避免重复焊接与多次构建 BVH，转为 `THREE.InstancedMesh` + 4×4 空间视锥剔除（自动保护动画、骨骼、morph 与门/齿轮等交互命名节点） | 大型高密度 3D 城市加载与帧率提升 10–30 倍，原始 GLB 文件零修改 |

### 1.3 安装与启用

**方式 A：Foundry 一键清单安装（推荐）**

1. 在 Foundry 主界面进入 **「附加模组（Add-on Modules）→ 安装模组（Install Module）」**。
2. 将以下清单地址粘贴到最底部的 **Manifest URL** 并点击安装：
   ```text
   https://github.com/K1eersyKora/fvtt-combat-panel/releases/download/3d-perf-cache-v1.0.0/fvtt-3d-canvas-turbo.json
   ```
3. 进入世界，在 **「管理模组」** 中勾选 **「3D Canvas 渲染加速与显存优化」** 并保存重载即可生效。

**方式 B：手动解压安装**

从发行页下载 `fvtt-3d-canvas-turbo-1.0.0.zip`，解压至 Foundry 的 `Data/modules/` 目录（确认目录结构为 `Data/modules/fvtt-3d-canvas-turbo/module.json`），重启或刷新 Foundry 后启用。

### 1.4 客户端设置项

在游戏内 **「配置设置 → 模组设置 → 3D Canvas 渲染加速与显存优化」** 中可按本机硬件调整（均为客户端独立设置，修改后重载生效）：

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| **三维画质**（`qualityPreset`） | `原画质`（`ultra`） | `原画质` 保持 4096 阴影与 1.0 渲染倍率（零画损）；集显/轻薄本可选 `均衡（2048 阴影，关 Bloom/DOF）` 或 `性能（1024 阴影、85% 分辨率）` |
| **静态 GLB 合批**（`batchMode`） | `自动合批高重复度静态模型`（`safe-auto`） | 仅对高重复度静态 GLB 自动启用实例化与空间剔除；若怀疑某第三方特制地图异常，可切为 `关闭合批`（其余描边/阴影/雾效/显存回收仍照常生效） |
| **合批排除路径**（`batchExcludePatterns`） | `fvtt-fane-3d,fvtt-tomb-3d` | 逗号分隔的路径关键词（不区分大小写），命中该路径的 GLB 不走几何合批，保留全部原始节点层级与脚本交互 |
| **保留最近离开的场景数**（`maxInactiveScenes`） | `1`（范围 `0–16`） | 切景时额外保留多少个最近退场场景的热缓存；显存紧张的 4 GB 显卡可设为 `0`，12 GB+ 显卡可适当调大 |

### 1.5 实测参考数据（GTX 1080 · 1366×768 · 默认 `ultra`）

| 实机测试工况（独立仅启用本模组） | 关闭 Turbo | 开启 Turbo |
| --- | ---: | ---: |
| 地下城带原生墙体、3D 迷雾、16 NPC，玩家控制开启视野 PC 移动（九神之墓 5.5） | `28.56 FPS` | **`82.04 FPS`** |
| 大型高密度 3D 城市（863 万面 / 18,753 Draw Calls，奥姆整城 v2）静置 FPS | `5.56 FPS` | **`181.92 FPS`** |
| 同上大型城市每帧绘制调用（Draw Calls） | `18,753` | **`780`** |
| 同上大型城市冷切换至首帧耗时 | `31.40 s` | **`2.93 s`** |
| 无 3D Canvas / 无 libWrapper 纯空世界启用 | — | `standby`（0 报错 / 0 404） |

### 1.6 排错与状态查看

在浏览器按 `F12` 打开控制台，输入以下命令查看实时运行状态与命中统计：

```js
game.modules.get("fvtt-3d-canvas-turbo")?.api?.getPerfStats()
```

- `mode: "active"`：已挂载生效；
- `mode: "standby"`：当前世界未启用 `levels-3d-preview`，安全待机；
- `mode: "unsupported"`：当前 3D Canvas / Three.js 版本非 `8.0.0 / r132`，已自动跳过以防不兼容；
- `mode: "coexisting"`：检测到同世界已有旧版同源优化补丁，自动避让防重复挂载。

---

## 二、FVTT 本地缓存客户端与同步网关（v0.2.0）

### 2.1 架构原理：为什么能省流量且不需要 Foundry 插件

- **无需在 Foundry 内安装任何模组插件**；需要在 **Foundry 所在的同一台服务器** 上并排运行轻量同步网关 `FVTT-Cache-Sync-0.2.0`。
- 玩家在 Windows 电脑上打开 `FVTT-Cache-Client.exe`，连接管理员提供的**同步网关地址**（如 `https://foundry.example.com` 或 `http://服务器IP:43435`）。
- 进服与切图时，客户端仅与同步网关做一次**几 KB 的 SHA-256 清单核对**：
  - 本地磁盘已有且哈希一致的资源（`.glb`、`.webp`、`.png`、`.ogg` 等同源静态文件）直接从 `127.0.0.1` 硬盘流式返回，**服务器出流量为 0 字节**；
  - 服务器更新了某个文件时，网关通过 WebSocket 推送失效通知，客户端仅增量拉取变更的那 1 个文件；
  - 配合**离线资源包一键导入**，玩家提前从网盘/群文件导入后，**连第一次进服也 0 字节下载大体积 3D 模型**。

### 2.2 服务器管理员部署步骤

1. 从发行页下载 **`FVTT-Cache-Sync-0.2.0.zip`**，解压到 Foundry 所在主机（例如 `C:\FoundryVTT\CacheSync-0.2.0\`）。
2. 复制 `server-config.example.json` 为 `server-config.json`，按实际路径修改：
   - `listenHost` / `listenPort`：同步网关监听地址与端口（如 `0.0.0.0` / `43435`，如经本机 Nginx/Caddy 反代则填 `127.0.0.1`）；
   - `foundryOrigin`：本机 Foundry 地址（如 `http://127.0.0.1:30000`）；
   - `dataRoot`：Foundry 的 `Data` 目录绝对路径（用于扫描 `/modules/`、`/worlds/`、`/systems/` 计算 SHA-256）。
3. 启动同步网关：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\Start-Sync-Server.ps1
   ```
4. **公网 HTTPS（推荐）**：参考包内随附的 `nginx.example.conf` 或 `Caddyfile.example`，将 HTTPS 与 WebSocket（`Upgrade` / `Connection`）整站反代到同步网关端口。
5. **验收网关握手**：在浏览器访问 `https://你的域名/__fcc/hello`（或 `http://服务器IP:43435/__fcc/hello`），确认返回包含同步协议信息的 JSON 即部署成功。

### 2.3 管理员导出通用离线资源包（可选，用于首次进服 0 流量）

当你的世界包含数百 MB 的 3D 模型、立绘或音频时，可一次性打包成离线资源包通过网盘/群文件发给玩家：

```powershell
# 使用缓存客户端源码目录中的 tools\Build-Offline-Pack.ps1（或同步网关/仓库自带脚本）
powershell -NoProfile -ExecutionPolicy Bypass -File .\Build-Offline-Pack.ps1 `
  -DataRoot 'C:\FoundryVTT\Data' `
  -Paths 'modules/my-3d-maps/assets,worlds/my-world/maps,systems/my-system/audio' `
  -OutZip 'D:\Session-Assets-v1.zip' `
  -PackName '我的战役资源包'
```

- 仅打包玩家有权访问的静态资源目录（支持 `/modules/`、`/worlds/`、`/systems/` 递归扫描）；
- 单文件上限 `256 MiB`，单卷标准 ZIP 须小于 `4 GiB`（超过请按章节分批导出多个包）；
- 命令会同时生成 `Session-Assets-v1.zip` 与校验文件 `.sha256.json`，一并分发给玩家。

### 2.4 玩家安装与使用步骤（Windows 10/11 x64）

**系统前提**：Windows 10/11 x64，需具备 Microsoft Edge WebView2 Runtime 与 .NET Framework 4.8（Win11 默认自带）。

1. 从发行页下载 **`FVTT-Cache-Client-0.2.0.zip`** 并解压到任意英文/中文目录（内置 Node.js 与 WebView2 依赖，绿色免安装）。
2. **（若 DM 发放了离线资源包）导入离线包**：先确保 `FVTT-Cache-Client.exe` 已关闭，在解压目录打开 PowerShell 运行：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\Import-Offline-Pack.ps1 `
     -Pack 'D:\Session-Assets-v1.zip' `
     -Server 'https://你的同步网关地址'
   ```
   > 也可直接双击/无参数运行 `Import-Offline-Pack.ps1`，按提示拖入 ZIP 路径并输入同步网关地址。看到全部资源 SHA-256 校验通过后即导入完成。
3. 双击启动 **`FVTT-Cache-Client.exe`**：
   - 点击 **「添加服务器」**，填入管理员提供的**同步网关地址**（须与导入离线包时填写的根地址完全一致，包含协议与端口）；
   - 保存后点击 **「进入世界」** 正常登录即可。
4. 默认配置与缓存保存在 `%LOCALAPPDATA%\FVTTCacheClient`。

### 2.5 防坑自查：什么情况下会触发重新下载？

若发现进服依然在消耗服务器流量，按以下 3 条逐一排查：

1. **填错了地址**：玩家连的是 Foundry 原端口而不是同步网关地址。访问 `<填写的地址>/__fcc/hello` 必须能返回握手 JSON；若握手失败，客户端会自动退回兼容模式而不启用持久缓存。
2. **服务器路径与离线包路径不一致**：例如离线包里资源路径是 `/modules/map-pack/a.glb`，服务器上实际放到了 `/worlds/xxx/a.glb`，或文件内容被改动导致 SHA-256 变化（此时仅变更文件会回源一次，后续仍本地命中）。
3. **资源放在第三方外链**：外链图床/CDN 属于跨域请求，缓存客户端仅拦截同源静态资源；请将大体积模型和贴图放在本机 Foundry 的 `Data/modules`、`Data/worlds` 或 `Data/systems` 内。

### 2.6 当前限制说明

- 本缓存客户端便携包与导入脚本仅支持 **Windows 10/11 x64**（EXE 未签名，首次运行如遇 SmartScreen 提示请选择“仍要运行”，可通过发行页 `SHA256SUMS.json` 自行核对哈希）；
- macOS / Linux 玩家仍可直接使用 Chrome / Edge / Safari 访问同步网关地址或 Foundry 正常游戏（不走本地桌面壳缓存）。
