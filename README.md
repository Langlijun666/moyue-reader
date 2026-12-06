# 墨阅 · Moyue

墨阅是一款本地优先的电子书阅读器，支持 EPUB、TXT、PDF、MOBI 和 AZW3。可以整理书架、记录进度、标记笔记，也可以在 Windows 上播放本地音乐和听书。

没有账号，没有云端同步。书籍、阅读进度、分类和音乐都留在这台电脑上。

## 下载

### Windows 10/11 · x64

| 发行版 | 适用场景 | GitHub Release | 阿里云 OSS |
| --- | --- | --- | --- |
| Local | 导入并阅读自己的电子书 | [Local 0.34.18](https://github.com/Langlijun666/moyue-reader/releases/tag/local-v0.34.18) | [下载安装包](https://moyue-release-files.oss-cn-hangzhou.aliyuncs.com/updates/Moyue_0.34.18_x64-setup.exe) |
| Online | 本地阅读，另带在线书城 | [Online 0.34.20](https://github.com/Langlijun666/moyue-reader/releases/tag/online-v0.34.20) | [下载安装包](https://moyue-release-files.oss-cn-hangzhou.aliyuncs.com/updates/online/Moyue.Online_0.34.20_x64-setup.exe) |

两个版本的书库分别保存。需要在版本间迁移时，可先在原版导出 ZIP，再在目标版恢复。后续版本可通过 [下载站](https://langlijun666.github.io/moyue-reader/) 或 [全部 Windows Releases](https://github.com/Langlijun666/moyue-reader/releases) 获取。

Windows 安装包未做 Authenticode 签名，SmartScreen 可能显示「未知发布者」。墨阅内置更新会验证 Tauri 更新签名。

### Windows Online 0.34.20 更新

- Windows Online 的旧书和未下载齐全的分卷，可在书架「⋯」菜单点「去书城找书源」，自动带上书名搜索。
- 找到同一本书后，可在详情关联书架旧版。已入库部分分卷的书会提示先补齐，再开启追更。

### Windows Online 0.34.19 更新

- Windows Online 的书架新增「开启追更」，支持线上书城和轻小说文库。打开应用时会检查已关注的书，书架会提示可获取的更新。
- 新卷会加入原书堆，保留阅读进度、书签和笔记。如果书源目录比下载文件更新，稍后可重试，原书可继续阅读。
- 书城详情可通过「关联书架旧版」核对已有正文，匹配后即可在原书上开启追更。

### Windows 0.34.18 更新

- Windows Local 和 Online 的 3D 翻页会卷起刚读过的书页，文字和插图随纸面翻过，回翻时方向相反。旧版 WebView2 无法捕获书页时会使用扫光效果。
- 横向滑动和淡入分别缩短至 130 和 105 毫秒。快速连按时可打断动画，按顺序翻页。轻微缩放只作用于正文和划线，修复长章节翻页时可能保存到前一页的问题。
- 触控板支持水平滑动翻页，并过滤手势结束后的惯性。上下滚动时会累计细小位移，Page Up 和 Page Down 的滚动距离也已对齐。

### Windows 0.34.17 更新

- Windows 阅读设置改为右侧悬浮面板。打开或关闭设置时，正文保留原宽度和阅读位置，避免重新加载。调整字号和行距仍可实时预览。

### Windows 0.34.16 更新

- Windows 连续翻页等页面就绪后处理下一次输入。纸页扫光更短，「无动画」和系统「减少动态效果」会跳过翻页特效。
- 阅读目录、排版和软件设置统一开合节奏，合上排版面板时会保留原阅读位置。置顶单本书或分卷时，书卡会短距离移到新位置。
- PDF 新页绘制完成后才替换旧页，切到双页时两张页面会一起显示。Online 书城、公版书城和轻小说文库刷新当前列表时会保留已有书目，并显示刷新状态。

### Windows 0.34.14 更新

- Windows Local 和 Online 的书架统一整理了网格和列表。打开书籍、置顶和更多操作各有入口，键盘也能操作书架菜单。
- EPUB、TXT、MOBI、AZW3 和 PDF 的阅读页统一了返回书架、目录和全文搜索的位置，并将低频操作收进菜单。
- EPUB 排版设置与正文并排，调整字号和行距时可以直接查看效果。应用设置按功能分区，弹窗关闭后焦点返回原入口。
- Online 版整理了书城、在线书库、书籍详情和下载面板的布局，方便在窄桌面窗口中找书和操作。

### Online 0.34.13 更新

- 古登堡主站维护时，公版书城和跨书源搜索会尝试备用目录，EPUB 下载会尝试镜像。
- 公版目录暂时不可用时，可点击「重试加载」。

### Online 0.34.12 更新

- 书城详情显示已入库的书和卷数，可以直接打开并续读。没准备读的书可以先加入「想读」。
- 左侧「下载」集中显示进度、取消和重试。轻小说可单独重试本次未入库的卷。
- 「跨书源搜索」同时查询线上书城、公版书和轻小说文库，分组显示结果。

### Windows 0.34.11 共同更新

- 书架顶部的「继续阅读」显示上次阅读的章节和进度，点击直接回到对应卷的阅读位置。
- 在书架或阅读页按 `Ctrl+K`，按书名、作者或分卷找书，按回车直接打开。
- 网格和列表均可置顶单本书或整套分卷，置顶随书库备份保存。

完整版本记录见 [CHANGELOG.md](CHANGELOG.md)。

![安装程序](docs/installer.png)

![墨阅首页](docs/home.png)

## Android

Android 版源码和发布已拆到独立仓库：[moyue-android](https://github.com/Langlijun666/moyue-android)，独立官网：[langlijun666.github.io/moyue-android](https://langlijun666.github.io/moyue-android/)。

- GitHub APK：[Releases](https://github.com/Langlijun666/moyue-android/releases/latest)，直接下载 APK
- OSS 镜像：[APK 压缩包](https://moyue-release-files.oss-cn-hangzhou.aliyuncs.com/updates/android/Moyue.Android_0.34.6_arm64.apk.zip)（阿里云默认域名不允许直接分发 APK，下载后解压安装）
- 当前 v0.34.6 · arm64 · Android 7.0+，debug 签名测试包；安装时需要允许「安装未知应用」
- 手机端包含书架、书城、轻小说文库、超大 EPUB 自动分卷、EPUB / TXT / PDF / MOBI / AZW3 阅读、目录、书签、划线笔记和统计；暂不含音乐、离线听书和自动更新
- 阅读页默认沉浸：轻点正文中间切换工具栏，左右滑动或点屏幕两侧翻页；非沉浸模式下轻点任意位置只收起工具栏
- 底部抽屉可以从顶部把手向下拖动关闭；设置里提供赞助入口和手动检查更新

从源码构建：

1. 安装 JDK 17、Android SDK（platform 37 / build-tools 37）和 NDK 27，并执行
   `rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android`
2. `npx tauri android init --ci`
3. 设置 `JAVA_HOME`、`ANDROID_HOME`、`NDK_HOME`、`GRADLE_USER_HOME`（建议都放到非系统盘）
4. `node scripts/build-android.mjs --apk --debug -t aarch64`

脚本会核对本次 APK 的包名、版本、架构、构建模式和签名。Windows ARM64 调试构建遇到符号链接权限错误时，只有本次刚生成的原生库可用于 Gradle 回退。中文路径所需的 Gradle 设置只在构建期间调整。

## 功能

- **EPUB 2 / EPUB 3**：导入、解析元数据、封面、目录与正文
- **TXT 纯文本**：识别 UTF-8 / UTF-16 / GBK 编码、章节标题和文件开头的书籍信息
- **文件名识别**：从 `书名_作者.txt`、`书名 - 作者.txt`、`《书名》作者.txt` 等文件名自动提取书名和作者
- **本地书库**：使用 IndexedDB 保存书籍文件，重启后仍然可读；支持 EPUB / TXT / PDF / MOBI / AZW3，支持从资源管理器直接拖入
- **书库管理**：批量导入、文件夹监视、重复提示、系列分组、批量分类与换封面。通过书库管理移入回收站的书可在 30 天内恢复
- **EPUB 分卷**：大型 EPUB 通过正文和资源校验后自动分卷。同一原文件的卷在书架上叠放为一张卡片，点击可选卷，书库管理中仍可分别管理各卷
- **在线书城（Online 版）**：可浏览、搜索并下载第三方书目，包含线上书城、Project Gutenberg 公版书和轻小说文库。支持跨书源搜索、想读收藏、已入库直读和统一下载任务
- **自动更新**：支持后台检查与下载、跳过版本、选择更新源。自动模式可在国内镜像和 GitHub 之间切换，安装前验证更新签名
- **下载镜像**：Windows 安装包同时发布到 GitHub Releases 和阿里云 OSS
- **错误报告**：本地记录崩溃和异常，错误页面可重新加载、导出诊断；设置中可反馈问题或功能建议
- **内置更新日志**：软件内查看当前版本和历史更新内容，更新后首次启动自动显示
- **书库备份**：手动备份 / 每天自动备份，保留最近 8 份；支持从 ZIP 恢复书籍、封面、进度、分类、置顶状态、书签、划线笔记、阅读统计、主题、字体和背景
- **继续阅读**：从书架回到最近读过的章节。分卷书会打开上次读的那一卷
- **快速打开**：从书架或阅读页按 `Ctrl+K` 搜索并打开本地书籍
- **置顶常读**：单本书和整套分卷都可以置顶，分类和搜索照常筛选
- **全文搜索**：搜索整本书的内容，显示章节和上下文，点击结果跳到具体位置
- **书签**：给当前位置添加书签，在阅读助手中快速跳转或删除
- **目录定位**：打开目录自动停在正在读的章节，也可以点「当前章节」一键跳回
- **上一章 / 下一章**：阅读界面底部直接跳到上一章或下一章，首尾自动禁用
- **划线与笔记**：选中正文划线，支持四种颜色、备注、笔记编辑和点击跳回原文
- **阅读统计**：记录每天阅读时长、页数、连续天数，提供最近 7 天和半年热力图
- **两种阅读模式**：左右翻页（按钮 / 滚轮 / 方向键）与上下滚动（一镜到底），默认上下滚动
- **翻书动效**：纸页扫光、3D 翻页、横向滑动、淡入、轻微缩放、无动画六种可选，支持上一页反向动画
- **专注阅读**：进入阅读后左侧导航自动收起，正文占满窗口
- **排版设置**：九套完整主题，字号、字重、行距、宋体 / 黑体切换；支持导入本地字体、双栏、页边距、段间距和实验性竖排
- **个性主题**：自定义背景色、文字色、强调色，内置六套配色，也可导入自己的图片作为阅读背景
- **书架分类**：自己创建分类，书籍可加入多个分类，支持「全部 / 分类 / 未分类」查看
- **统一书架**：左侧固定导航（书架 / 书城），右侧全宽书架网格，阅读进度直接显示在封面下
- **软件设置**：外观主题、本机数据目录、版本与仓库信息
- **九套完整主题**：纸白、茶褐、夜墨、青瓷、樱粉、海盐、暮紫、松烟、深海，同步改变书库、侧栏、设置和阅读界面
- **自定义外观**：背景色、文字色、强调色可自由调整，也支持导入图片作为阅读背景
- **一键卸载**：应用内卸载，询问卸载原因，默认保留书库和阅读进度，也可选择彻底删除本地数据
- **品牌安装程序**：中文安装界面、墨阅头图与侧边图、应用图标
- **自定义封面**：为任意书籍选择本地图片，只修改书库显示，不改写原文件
- **本地音乐**：扫描本地音乐文件夹，支持 MP3 / FLAC / WAV / M4A / AAC / OGG / OPUS
- **音乐播放器**：顺序播放、列表循环、单曲循环、随机播放；上一首 / 下一首、进度、音量；关闭面板后继续播放
- **听书**：用系统中文语音朗读当前章节，从当前位置开始，当前句子在正文中高亮；支持暂停、语速、音色、定时关闭和自动下一章
- **离线自然语音**：可选下载 sherpa-onnx + MeloTTS 中文模型（下载约 190MB，安装后约 245MB），下载后不联网使用更自然的音色

| 阅读界面 | 目录 |
| --- | --- |
| ![阅读界面](docs/reader.png) | ![目录](docs/toc.png) |

| 夜间模式 | 书架进度 |
| --- | --- |
| ![夜间模式](docs/night.png) | ![书架进度](docs/continue.png) |

| TXT 阅读 | 自定义封面 |
| --- | --- |
| ![TXT 阅读](docs/txt.png) | ![自定义封面](docs/cover.png) |

| 上下滚动 | 阅读设置 |
| --- | --- |
| ![上下滚动](docs/scroll.png) | ![阅读设置](docs/typography.png) |

| 书架分类 | 本地音乐 |
| --- | --- |
| ![书架分类](docs/categories.png) | ![音乐](docs/music.png) |

![在线书城（Online 版）](docs/store.png)

| 书架 | 软件设置 |
| --- | --- |
| ![书架](docs/full-shelf.png) | ![软件设置](docs/settings.png) |

| 听书 | 卸载 |
| --- | --- |
| ![听书](docs/tts.png) | ![卸载](docs/uninstall.png) |

| 全文搜索 | 书签 |
| --- | --- |
| ![全文搜索](docs/search.png) | ![书签](docs/bookmarks.png) |

![划线与笔记](docs/highlights.png)

![阅读统计](docs/stats.png)

![自定义主题](docs/custom-theme.png)

![主题预设](docs/themes.png)

![帮助与反馈](docs/feedback.png)

![更新日志](docs/changelog.png)

![书库管理](docs/library-manager.png)

## 技术栈

- **桌面外壳**：Tauri 2（Rust + 系统 WebView2）
- **前端**：React 19 + TypeScript + Vite 8
- **EPUB 渲染**：epub.js
- **TXT 转换**：JSZip 在内存中生成轻量 EPUB
- **本地存储**：IndexedDB（书籍、封面、TXT 原文）+ localStorage（进度、设置、分类、划线、统计）
- **音乐**：HTMLAudioElement + Tauri asset protocol
- **听书**：Web Speech API + Windows 系统中文语音（离线）
- **图标**：Python / Pillow 生成

## 开发环境

### Windows（主要支持平台）

- Node.js 22.13+（22.x）或 24+
- Rust 1.90+（推荐 stable）
- Visual Studio C++ Build Tools，勾选「使用 C++ 的桌面开发」
- WebView2 Runtime（Windows 10/11 通常已预装）

### macOS / Linux

需要安装 Tauri 对应的系统依赖，见 [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)。
当前音乐文件夹的「打开文件夹」按钮仅实现了 Windows 版本。

## 本地开发

```bash
npm ci
npm run tauri:dev
```

Online 版使用 `npm run tauri:dev:online`，会启动带书城的前端并使用独立的应用标识。

在 Windows 上可用 Edge 或 Chrome 运行 `npm test`。测试会构建两版前端，并在临时目录和独立浏览器上下文中运行本地夹具。可通过 `MOYUE_TEST_BROWSER` 指定 Chromium 可执行文件。Rust 回归测试可在 `npm run build` 后运行 `cargo test --manifest-path src-tauri/Cargo.toml --locked --test regressions`。

只构建前端：

```bash
npm run build
npm run build:online
```

构建桌面应用：

```bash
npm run tauri:build
npm run tauri:build:online
```

生成安装包需要在系统中安装 Tauri 的打包依赖（Windows 通常是 NSIS / WiX）。

## 项目结构

```text
.
├─ src/                      # React 前端
│  ├─ components/            # 书架、阅读器、书城、分类、音乐、设置
│  ├─ lib/                   # IndexedDB、EPUB/TXT 解析、书城抓取、分类、进度
│  ├─ App.tsx                # 应用状态与页面组合
│  └─ styles.css             # 主题与全部界面样式
├─ src-tauri/                # Tauri 2 / Rust
│  ├─ src/lib.rs             # 应用入口、音乐目录与文件扫描命令
│  ├─ src/store_commands.rs   # 原生书城请求、下载和分卷
│  ├─ src/app_update.rs       # Windows 更新检查、下载和安装
│  ├─ capabilities/          # 窗口权限
│  ├─ icons/                 # 应用图标
│  ├─ installer/             # 安装程序头图、侧边图和中文文案
│  ├─ Cargo.toml
│  └─ tauri.conf.json
├─ public/
│  └─ sample.epub            # 内置示例书（原创内容）
├─ scripts/                  # 图标、示例书等开发脚本
├─ docs/                     # README 截图
├─ package.json
├─ package-lock.json
├─ LICENSE
└─ README.md
```

## 数据保存位置

书籍和阅读数据保存在本机。Online 书城、检查更新和下载离线语音需要联网。

- WebView2 应用数据（书库、进度、分类、设置）：
  `%LOCALAPPDATA%\com.moyue.reader\EBWebView`
- 音乐文件夹：
  `%APPDATA%\com.moyue.reader\music`
- 书库备份：
  `%LOCALAPPDATA%\com.moyue.reader\backups`
- 应用安装目录：
  `%LOCALAPPDATA%\Moyue`

Online 版使用独立的应用标识 `com.moyue.reader.online`。

把歌曲文件放进音乐文件夹，打开音乐面板后点「刷新」即可。





## 书城（Online 版）

Online 版可从左侧导航打开「书城」，并在顶部切换三个来源。

- **线上书城**：玄幻、仙侠、都市、历史等 16 个分类，按分类翻页浏览；也可以按完整书名搜索（站点不支持模糊搜索）。
- **公版书**：Project Gutenberg 的 OPDS 目录，直接下载公版 EPUB。
- **轻小说文库**：浏览目录和榜单、搜索书名并下载 EPUB。

- 线上书城会按站点提供的下载分段合并 TXT，去掉重复的页眉页脚后以 UTF-8 入库。站点提供封面时会一并保存。
- 公版书下载后导入书架。轻小说可选「下载 EPUB 并阅读」或「只放进书架」。两个来源的 EPUB 任务可独立取消。
- 轻小说部分分卷入库失败时会显示失败数量。打开该书详情，选择「重试未入库文件」可继续导入剩余文件。
- Rust 端校验各书源的请求地址、重定向和响应大小。超过导入上限时，应用会中止任务并提示原因。

书城内容来自第三方站点，请在合法范围内使用。

## 听书

阅读界面右上角的耳机按钮打开听书面板：

- 使用 Windows 系统语音，不需要联网
- 可选择「离线自然语音」，首次需下载约 190MB（安装后约 245MB），之后完全离线
- 从当前位置开始朗读，当前句子在正文中高亮
- 读完当前章节自动进入下一章
- 暂停 / 继续、语速调节、中文音色选择
- 平静 / 叙事 / 悬疑 / 轻快四种朗读风格，按标点自动调整节奏和停顿
- 15 / 30 / 60 分钟定时关闭
- 关闭面板后继续朗读，左下角显示迷你播放条

当前版本支持句子高亮，但不会逐字高亮。音色取决于所选引擎：系统语音使用 Windows 已安装的语音；也可以在听书设置中下载离线自然语音。如果系统只有英文语音，可以在 Windows「设置 → 时间和语言 → 语音」中安装中文语音。

## 发布

发布流程和阿里云 OSS 自动镜像配置见 [docs/RELEASE.md](docs/RELEASE.md)。

## 官网

单页下载站源码位于 [`site/`](site/)，可直接上传到阿里云 OSS 静态托管。Windows 下载按钮按版本读取 OSS 清单，清单不可用时会尝试 GitHub Release。部署说明见 [site/README.md](site/README.md)。

如果使用 GitHub Pages，地址为：<https://langlijun666.github.io/moyue-reader/>

![官网首页](docs/website.png)

## 书库备份

在「软件设置 → 书库备份」中：

- **立即备份**：生成一个包含书籍文件、封面、进度、分类、置顶状态、书签、划线笔记、阅读统计、主题、字体和背景的 ZIP
- **自动备份**：桌面版启动且书架有书时会尝试备份。距离上次成功备份超过 24 小时才会再执行。手动、自动和恢复前备份按时间一起保留最近 8 份
- **恢复备份**：选择 `.zip` 备份文件恢复
  - 恢复前会备份当前书库，包括回收站里的书籍
  - 采用合并方式，不会删除备份中没有的现有书籍
  - 同一本书会以备份中的版本为准
  - 恢复中途失败会回滚。若应用在恢复途中退出，下次启动会先处理未完成的恢复

备份保存在：

```text
%LOCALAPPDATA%\com.moyue.reader\backups
```

备份不包含音乐文件夹中的歌曲。

## 阅读助手

阅读界面右上角的搜索按钮打开阅读助手，也可以按 `Ctrl+F`。

### 全文搜索

- 输入至少两个字，搜索整本书
- 首次搜索会建立索引，长书可能需要几秒
- 结果显示章节、上下文和匹配高亮
- 点击结果跳到具体匹配位置，而不是只跳到章节开头

### 书签

- 切换到「书签」标签
- 点击「添加当前位置书签」
- 点击书签跳转，点击垃圾桶删除
- 书签按书籍分别保存，重启后仍然保留

## 软件设置与卸载

点击书架底部的齿轮按钮打开「软件设置」：

- 切换纸白 / 茶褐 / 夜墨主题
- 查看本机数据目录，并直接打开文件夹
- 查看版本、GitHub 仓库和开源许可证
- 进入卸载流程

卸载时会先询问原因，并给出两个选项：

- **默认**：只卸载程序，保留书库、阅读进度、分类和设置
- **勾选删除本地数据**：同时清除书库、阅读进度、分类和设置，不可恢复
- 音乐文件夹里的歌曲始终不会被卸载程序删除

确认后会关闭墨阅并启动 NSIS 卸载程序。

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `←` / `PageUp` | 上一页 |
| `→` / `PageDown` / `Space` | 下一页 |
| 触控板横向滚动 | 左右翻页模式下前后翻页 |
| 鼠标滚轮向下 / 向上 | 左右翻页模式：下一页 / 上一页；滚动模式：向下 / 向上滚动 |
| `Ctrl+K` | 快速搜索并打开本地书籍 |
| `Ctrl+F` | 打开全文搜索 |
| `Ctrl+O` | 导入 EPUB / TXT / PDF / MOBI / AZW3 |
| `Esc` | 关闭目录 / 设置 / 分类弹窗 |

> 上下滚动模式下，滚轮和方向键直接滚动正文，不再触发翻页动画。

## 已知限制

- EPUB、TXT、PDF、MOBI、AZW3 均已支持；PDF 第一版暂不支持划线和朗读，MOBI/AZW3 仅支持无 DRM 文件
- TXT 章节识别依赖常见标题格式；没有标题时会按长度自动分节
- 音乐只读取本地文件夹，不读取音频内嵌标签；歌名 / 歌手按文件名解析
- 听书使用系统 TTS 或可选离线神经语音，音色取决于所选引擎
- 竖排为实验性功能，仅支持单栏左右翻页；双栏仅用于左右翻页模式
- Online 版书城需要联网；线上书城只支持完整书名搜索，目录最多显示 1000 章，整本下载依赖站点打包
- 音乐「打开文件夹」目前只支持 Windows
- 安装包暂未使用 Windows 代码签名证书，首次安装可能触发 SmartScreen；自动更新使用独立的 minisign 签名校验
- 本地数据保存在 WebView2 中；清除应用数据会同时清除书库和进度
- Android 版暂不含音乐、离线听书和自动更新；文件导入和系统分享还在真机验证阶段

## 贡献

欢迎提交 issue 和 pull request。开发说明见 [CONTRIBUTING.md](CONTRIBUTING.md)。

反馈邮箱：`xuxinyang121@gmail.com`

## 支持墨阅

如果墨阅帮你省下了一点时间，可以请我喝杯咖啡。

赞助是一次性的，不会解锁任何功能，所有功能仍然免费。赞助主要用于代码签名证书、域名和后续开发。

| 支付宝 | 微信支付 |
| --- | --- |
| <img src="docs/sponsor-alipay.png" width="260" alt="支付宝赞助二维码"> | <img src="docs/sponsor-wechat.png" width="260" alt="微信支付赞助二维码"> |

付款前请确认收款方为「浪里君」。

赞助后如果想出现在公开感谢名单，可以提交[赞助登记](https://github.com/Langlijun666/moyue-reader/issues/new?template=sponsorship.yml)。名单只显示昵称，不显示金额或付款信息。

### 感谢支持者

- 浪里君
- 老霜某

## 更新记录

见 [CHANGELOG.md](CHANGELOG.md)。

## License

[MIT](LICENSE)
