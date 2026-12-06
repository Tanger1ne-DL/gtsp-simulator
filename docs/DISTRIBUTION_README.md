# GTSP Simulator 分发说明

这是《小燕子的卫戍协议模拟器》的代码版 PC + Android 运行包。代码包本身不含
《明日方舟》/ PRTS 的图片、文本或数值；这些内容在单独的 `ResourcePacks` 目录里。

## 目录

```text
GT's SP Simulator\
├─ PC\
│  ├─ GTSP-1.0.2-Setup.exe       Windows 安装版（x64 + arm64）
│  ├─ GTSP-1.0.2-Setup.exe.blockmap
│  └─ latest.yml                 应用更新清单
├─ Android\
│  ├─ GTSP-1.0.2.apk
│  ├─ android.json               APK 更新清单
│  └─ android.json.sig
├─ ResourcePacks\
│  ├─ index.json / index.sig     资源包索引（已签名）
│  └─ Packs\gtsp-pack-v2-full.zip  完整资源包（AES-256-GCM 加密）
├─ Manifests\                    资源包清单副本
├─ Tools\                        本地更新源
├─ CHECKSUMS.sha256              所有分发文件的 SHA-256
└─ README.md / LICENSE / THIRD_PARTY_NOTICES.md / ASSETS_POLICY.md
```

## PC

1. 运行 `PC\GTSP-1.0.2-Setup.exe` 安装。
2. 首次启动会自动扫描应用目录、下载、桌面、文档等常见位置，找到签名资源包后会
   直接列出来，点“导入”即可。
3. 也可以点「从百度网盘获取资源包」：应用会打开带提取码的百度网盘页面；登录并
   下载 `gtsp-pack-v2-full.zip` 后回到应用，会自动发现并提示导入。
4. 如果自动查找没有找到（安装版常见，因为安装目录和本目录不在一起），点
   “选择文件夹查找”，选中本目录 `GT's SP Simulator`（包含 `ResourcePacks`
   的那一层）即可。也可以直接点“导入本地资源包”，选择
   `ResourcePacks\Packs\gtsp-pack-v2-full.zip`。
5. 另一种方式是本地更新源：双击 `Tools\start-release-server.bat`（需要已安装
   Node.js），在应用里把资源包索引地址设为 `http://127.0.0.1:8780/index.json`，
   然后点击“检查并下载资源包”。
6. 安装资源包后会自动进入主界面。之后赛季/数据变化只需更新资源包。

自动查找只读取本地 zip 里的 `pack.json` / `pack.sig` 并验证签名，不会上传
任何文件。扫描本地文件用于导入资源包本身不违法；但资源包里的游戏素材版权仍归
原权利方，请勿公开再分发。

## 资源包下载（百度网盘）

- 分享链接和提取码由发布者通过 QQ 群等受控渠道提供，不写入公开代码仓库；
  应用内「从百度网盘获取资源包」按钮会使用构建时注入的配置打开带提取码的页面。
- 文件：`gtsp-pack-v2-full.zip`（102.9MB，SHA-256 `d6eb5bf7…cf23e`）
- 百度可能要求登录后下载；下载完回到应用，PC 端资源管理器会自动发现。
- Android 端百度手机网页会强制唤起百度网盘 App，因此手机上需要先安装百度网盘 App。
  未安装时 1.0.2 会弹窗说明并自动复制链接，不会再把用户丢到浏览器的错误页；
  也可以从 QQ 群或电脑把 zip 传到手机的 Download 文件夹，再用应用内导入。
- 本文件是公开版说明；实际分发目录的 README 由发布脚本注入本地链接版本。

## Android

1. 把 `Android\GTSP-1.0.2.apk` 传到手机并安装。这是新的 release 签名；如果装过
   旧的 debug 签名版本，需要先卸载一次（localStorage 会丢，重要卡组请先导出分享码）。
2. 首次启动点「从百度网盘获取资源包」时，手机需要先安装百度网盘 App：百度手机
   网页会强制唤起 App，未安装时应用会弹窗说明、自动复制链接，并提供官方下载入口。
   安装并登录后，在百度网盘 App 中打开复制的链接，把 zip 保存/下载到手机。
   也可以从 QQ 群或电脑把 `gtsp-pack-v2-full.zip` 复制到手机的 `Download` 文件夹。
3. 下载完成后点“从下载文件夹导入资源包”，文件选择器会从 Download 开始；选中
   资源包即可。Android 受系统分区存储限制，应用不会自动扫描全盘。
4. 以后有新的资源包或 APK 时，应用内“更新”面板会读取对应清单并提示下载。

## 更新

- **资源包/赛季数据**：应用内热更新，不重装。
- **PC 功能更新**：安装版通过 `latest.yml` 的 electron-updater 源更新；便携版提示
  手动下载新版。
- **Android 功能更新**：下载新 APK，校验包名、版本号和签名后交给系统安装。
- 代码仓库：<https://github.com/Tanger1ne-DL/gtsp-simulator>；资源包按上面的百度网盘方式分发。
- 更新地址仍由发布者配置；也可以继续使用本地/自建 HTTPS 源。

## 校验与签名

- `CHECKSUMS.sha256` 包含分发目录内所有文件的校验和，可用
  `Get-FileHash` 或 `sha256sum` 核对。
- 资源包索引和资源包清单使用 ECDSA P-256 签名；每个资源文件另有 SHA-256。
- 资源包内容用 AES-256-GCM 逐文件加密，PC 本地服务与 Android WebView 在内存中
  解密后提供给页面，不会把明文资源写回磁盘。
- 加密用于防止“解压即用”的随意搬运，不是绝对 DRM：有能力的用户仍可从客户端
  提取密钥，或截取已解密画面。请勿公开再分发资源包。

## 版权与数据来源

`ResourcePacks` 中的《明日方舟》/ PRTS 图片、文本和数值归原权利方所有，不属于
本项目的 MIT 代码许可。资源包由发布者基于 PRTS Wiki（prts.wiki）与 PRTS
gamedata 镜像（torappu.prts.wiki）的数据、图片整理和重新打包；标注来源不代表
PRTS 或鹰角网络的认可或授权，也不能替代原权利方的许可。

请不要公开上传或商业分发资源包。代码部分见 `LICENSE`，第三方说明见
`THIRD_PARTY_NOTICES.md`，素材政策见 `ASSETS_POLICY.md`。

## 系统要求

- PC：Windows 10/11 x64 或 arm64。
- Android：Android 7.0（API 24）及以上。
