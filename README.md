# Foundry 战斗面板与三维工具

v0.15.16 包含七个战斗与自动化模块，以及两个独立的三维工具。二维双弧锁定框支持悬停预览、顺时针旋转和解除淡出。验证环境为 Foundry 13.351 / D&D5e 5.1.10。

## 安装

在 Foundry 设置页打开「附加模组 → 安装模组」，复制所需模组清单的链接并粘贴至 Manifest URL。进入世界后启用相应模块和依赖。更新旧世界前先备份。[安装与升级](docs/UPGRADING.md)

| 模组 | 版本 | 用途 | Foundry 安装清单 |
|---|---:|---|---|
| BG3 战斗面板 | 0.15.16 | 底部 HUD、武器和法术准备、双弧锁定框与命中预测 | [module.json](https://github.com/K1eersyKora/fvtt-combat-panel/releases/latest/download/module.json) |
| 队伍与剧情 | 0.2.7 | 队伍总览、剧情和投票、集成 BG3 检定 | [fvtt-party-tools.json](https://github.com/K1eersyKora/fvtt-combat-panel/releases/latest/download/fvtt-party-tools.json) |
| 先攻栏 | 0.1.6 | 顶部先攻立绘、GM 切换回合、剧情开战联动 | [fvtt-bg3-initiative.json](https://github.com/K1eersyKora/fvtt-combat-panel/releases/latest/download/fvtt-bg3-initiative.json) |
| 倒地与死亡豁免 | 0.1.3 | 0 HP 标记、死亡豁免刻度和回合处理 | [fvtt-bg3-downed.json](https://github.com/K1eersyKora/fvtt-combat-panel/releases/latest/download/fvtt-bg3-downed.json) |
| 遭遇提示音 | 0.1.1 | 入战提示音与可选自动先攻 | [fvtt-bg3-encounter-sfx.json](https://github.com/K1eersyKora/fvtt-combat-panel/releases/latest/download/fvtt-bg3-encounter-sfx.json) |
| 统一自动化修复 | 1.0.9 | 职业、法术、物品、资源消耗与存量数据迁移 | [fvtt-automation-repair.json](https://github.com/K1eersyKora/fvtt-combat-panel/releases/latest/download/fvtt-automation-repair.json) |
| 物品与职业模板 | 1.5.5 | 14 张物品／职业模板和 29 张法术／特性模板 | [mystic-weapon-pack.json](https://github.com/K1eersyKora/fvtt-combat-panel/releases/latest/download/mystic-weapon-pack.json) |
| 三维跑团 | 0.1.7 | 三维镜头、高低差、施法与专注显示 | [fvtt-3d-tabletop.json](https://github.com/K1eersyKora/fvtt-combat-panel/releases/latest/download/fvtt-3d-tabletop.json) |
| 方块建造 | 0.6.8 | GM 方块场景编辑、构件、门和玩家通行 | [fvtt-mc-builder.json](https://github.com/K1eersyKora/fvtt-combat-panel/releases/latest/download/fvtt-mc-builder.json) |

独立 ZIP 适合按需安装。手动完整安装可将整包中的九个模组文件夹解压至 `Data/modules/`，再按实际用途启用。三维工具依赖使用者已有的 3D Canvas 8.x 和 libWrapper，建造场景与普通三维跑团请分别配置。[下载 v0.15.16](https://github.com/K1eersyKora/fvtt-combat-panel/releases/tag/v0.15.16)

## 掌上跑团 0.5.5

DM 在 Windows 电脑运行桌面服务并登录普通玩家席位，玩家用 Android App 或手机浏览器配对，查看二维地图、角色卡和聊天，并通过桌面玩家会话执行游戏操作。

- DM [Foundry 安装清单](https://github.com/K1eersyKora/fvtt-combat-panel/releases/download/mobile-v0.5.5/fvtt-mobile-table.json) · [Windows 桌面套件](https://github.com/K1eersyKora/fvtt-combat-panel/releases/download/mobile-v0.5.5/FVTT-DM-0.5.5.zip)
- 玩家 [Android APK](https://github.com/K1eersyKora/fvtt-combat-panel/releases/download/mobile-v0.5.5/FVTT-Mobile-0.5.5.apk)
- [中文使用说明](docs/MOBILE-TABLE.md) · [发行页](https://github.com/K1eersyKora/fvtt-combat-panel/releases/tag/mobile-v0.5.5) · [两端源码](mobile-table/)

## 三维渲染加速与本地缓存客户端

两套可独立使用的 Foundry VTT 性能与省流工具：

- **3D Canvas 渲染加速与显存优化（`fvtt-3d-canvas-turbo` 1.0.0）**：零强制依赖，不绑定特定规则系统或 `lib-wrapper`，未启用 3D Canvas 时安全静默待机；启用 3D Canvas 8.0.0 时自动提供选中描边裁剪、零画损 4096 阴影缓存、雾效合并、切景显存 LRU 自动回收与安全静态 GLB 实例化合批。
  - [Foundry 安装清单](https://github.com/K1eersyKora/fvtt-combat-panel/releases/download/3d-perf-cache-v1.0.0/fvtt-3d-canvas-turbo.json) · [模组 ZIP](https://github.com/K1eersyKora/fvtt-combat-panel/releases/download/3d-perf-cache-v1.0.0/fvtt-3d-canvas-turbo-1.0.0.zip) · [模组源码](submodules/fvtt-3d-canvas-turbo/)
- **FVTT 本地缓存客户端与同步网关（0.2.0）**：无需 Foundry 内置插件，通过同机同步网关 + Windows 桌面端内容寻址缓存与离线资源包一键导入，实现首次进服大体积 3D 模型 0 字节服务器出流量与单文件增量更新。
  - 玩家 [Windows 客户端 ZIP](https://github.com/K1eersyKora/fvtt-combat-panel/releases/download/3d-perf-cache-v1.0.0/FVTT-Cache-Client-0.2.0.zip) · 管理员 [同步网关 ZIP](https://github.com/K1eersyKora/fvtt-combat-panel/releases/download/3d-perf-cache-v1.0.0/FVTT-Cache-Sync-0.2.0.zip) · [SHA256SUMS](https://github.com/K1eersyKora/fvtt-combat-panel/releases/download/3d-perf-cache-v1.0.0/SHA256SUMS.json)
  - [中文使用说明](docs/3D-PERF-AND-CACHE.md) · [发行页](https://github.com/K1eersyKora/fvtt-combat-panel/releases/tag/3d-perf-cache-v1.0.0) · [客户端与网关源码](cache-client/)

## 文档

- [更新说明](CHANGELOG.md) · [面板安装与使用](docs/USAGE.md) · [各模组功能与依赖](docs/MODULES.md)
- [统一自动化与迁移 API](docs/AUTOMATION.md) · [43 项模板目录](docs/ITEM-CATALOG.md)
- [三维跑团与方块建造上手](docs/3D-USAGE.md) · [3D 地图生成、易错部位和排错](docs/3D-MAP-GUIDE.md)
- [本版验证范围](docs/VALIDATION.md)
- [3D Canvas 加速与本地缓存客户端](docs/3D-PERF-AND-CACHE.md)

根目录是战斗面板，其余八个模块的可编辑源码位于 `submodules/<模块ID>/`。模板 JSON 位于 `submodules/mystic-weapon-pack/sources/`。两个三维工具的动画来源与许可见各自的 `assets/fx/ATTRIBUTION.txt`。
