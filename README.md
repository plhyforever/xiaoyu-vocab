# 小鱼背单词（xiaoyu-vocab）

一款离线可用的初中英语课标 1600 词背单词应用，支持词库分组、手写默写识别、间隔重复与不熟单词集，内置插件扩展系统；使用 Web 技术栈 + Capacitor 打包为安卓 APK。

> 当前版本：v1.4.2 · 作者：周奥央

## 功能特性

- **首页三步流程**：`开始学习`（今日新词）→ `开始复习`（到期词 + 抽检 + 不熟词加练）→ `开始默写`（看中文手写英文）；学完新词后也可直接去默写巩固。不熟单词集有内容时首页额外出现「不熟词加练」。
- **内置 1600 词**：《义务教育英语课程标准》三级词汇表（初中），含英文、音标、词性与中文释义。
- **多词库分组**：
  - 内置「初中课标 1600 词」+ 可新建任意多个自定义词库（导入词表时可选导入到已有词库或新建词库）；
  - 每个词库有启用开关，关闭的词库不参与学习、复习、默写与统计；
  - 单词列表支持**多选**：全选结果、批量删除（自定义词）、批量移动到其他词库。
  - 每个词库组（以及「全部」行）都有**总复习**按钮：可自选复习词数、勾选参与的词库组，从所选词库中随机抽词复习（不受到期时间限制，模式可随时切换）。
- **艾宾浩斯间隔重复**：默认 `1 / 2 / 4 / 7 / 15 / 30` 天，可任意自定义；卡片模式保留「认识 / 模糊 / 忘了」自评，忘了的词本轮再次出现。
- **语音拼写（懒人默写）**：默写页可一键在「手写默写 / 语音拼写」间切换（学习/复习页的模式标签与设置里的默认模式也有「语音拼写」）。看中文释义后**一个字母一个字母读出来**（如 `a - c - r - o - s - s`），系统语音识别实时显示听到的字母，读完停顿或点「说完了，判定」即自动比对；直接读整个单词不算数，会提示逐字母读。识别字母读音词（`see`=C、`are`=R、`oh`=O、`double u`=W 等）；拼错可「再说一次 / 下一词 / 识别有误算写对」。安卓端使用自研原生插件 `XySpeechPlugin`（封装系统 `SpeechRecognizer`）：收音时显示麦克风电平条，实时回传已听到的字母，并把「没听到声音 / 没识别出字母 / 语音服务连不上 / 缺少英语语音包 / 权限」等错误原因直接显示在界面上（附带错误码）；一次收音失败时会自动轮换引擎重试：标准引擎（听写模式）→ 离线引擎（设备支持时）/ 标准引擎（普通模式）；偶发的 client/busy 会重建识别器再试。收尾不抢跑：说完后最多等引擎 6 秒返回结果，就绪后 8.5 秒仍无任何声音、或 5 秒未就绪才判失败。失败时界面会显示诊断行（系统语音识别服务、是否支持离线识别、语音引擎是否收到声音、麦克风自测电平、事件过程），前端兜底超时也会先取诊断信息再显示；设置 → 手写与默写里也能看到当前使用的语音识别引擎。若设备确实没有可用的语音服务，会提示改用「手写默写」。
- **自动判分（拼写不再手点自评）**：看英说中、看中拼英、手写默写、语音拼写模式在作答后由程序**直接判对错**：拼写逐字母一致才算对，错一个字母即判错（`ablity` ≠ `ability`）；错误答案记为忘了，并进入不熟单词集。「看英说中」的中文释义做了宽松匹配：多个义项任一即可（`能力` / `才能` 都对），省略号与括号可省（`在……上面` 写 `在上` 也算对，`到(在)国外` 写 `到国外` / `在国外` 都对）。手写识别完成会先展示判定结果（识别为 xxx ✓/✗、正确答案），并提供明确的**「下一词」按钮**（可先点「重写」）；识别不出字母时可直接「没写出来，记为忘了」。
- **短时巩固（防“5 分钟就忘”）**：新词首次学习、答错 / 模糊的词先走分钟级短时步骤（默认 5 分钟、30 分钟后复查，可自定义）；处于巩固期的词在同一轮里隔几张卡再次出现，趁热反复（同一词本轮最多重排 2 次，避免一直答错时本轮无法结束，后续仍由短时到期复查接管）。
- **出其不意的抽检**：复习队列会从「以前学过、今天还没出现」的旧词里随机抽取一定比例（默认 15%，可调 0–60%）混进中段，卡片标「🔍 抽检旧词」；抽检答错立即进不熟单词集。
- **不熟单词集**：答错 / 模糊 / 抽检失败的词自动进入；复习时额外加练未到期的不熟词（默认 3 个，可调），不熟词最多隔 1 天再抽查；**连续答对 5 次（可调）才移出**，中途答错 / 模糊则连对计数清零。统计页可查看全部不熟词与连对进度。
- **手写默写 + 本地离线识别**：内置 Tesseract.js（WASM 核心 + 英文快速模型 `eng.traineddata` 约 4MB），写作后点击「识别手写」在本机完成识别；进入手写模式时即后台预加载识别引擎，缩短等待。
  - **竖屏、横屏均可手写**：横竖屏各有适配布局，工具栏提供「竖屏手写 / 横屏手写」按钮随时切换（进入时可按设置自动横屏）；竖屏手写时自动隐藏顶部进度卡片，把空间让给画布；旋转、缩放过程中笔迹不丢失。
  - 关闭自动识别、看答案核对、或识别引擎出错时，都可点「写对了，下一词」直接按正确记入；判分面板也能随时切换模式。
  - 识别引擎可通过插件整体替换（例如换成更高精度的 ONNX 模型）。
- **单词发音**：安卓端通过系统原生 TTS（`@capacitor-community/text-to-speech`）朗读单词，浏览器预览退化为 `speechSynthesis`。设置 → 背诵里有「遇到新词自动朗读」（默认开启：卡片出现、英文可见时自动读一遍）与「翻开卡片自动发音」两个开关。手写默写按「听写」处理：每个词出现时自动朗读，翻开答案后也会再读一遍；看中拼英 / 语音拼写不自动朗读，避免泄露拼写。
- **自定义背景 + 透明度**：从相册选图，自动压缩后仅保存在本机；实时调节背景图不透明度、卡片不透明度、背景模糊；支持一键移除。
- **设置分类可折叠**：外观 / 背诵 / 手写与默写 / 提醒 / 数据，分组折叠收起；改动即保存。插件作为设置的子页进入（底部导航只保留 首页 / 词库 / 统计 / 设置）。
- **返回键与退出确认**：学习页、插件编辑页等二级页面顶部有返回键；一轮学习中途退出会弹确认框（已完成进度保留）。
- **每日本地提醒**：可开关并选择时间（默认 20:00），系统本地通知，支持「发送测试通知」；Android 13+ 未授予精确闹钟权限时自动降级为普通每日定时，避免提醒失效。
- **插件系统**：在「设置 → 插件」里新建 / 编辑 / 导入 `.js`、`.json`、`.zip`，保存即热重载生效；插件可注册页面、注入 CSS、改写界面、替换记忆算法、替换手写识别器、读写全部数据、挂载钩子。完整 API 见 **[docs/PLUGIN_API.md](docs/PLUGIN_API.md)**。
- **词库导入导出**：TXT（TAB / 空格 / 逗号 / `|` 分隔）、JSON 数组、CSV 文本；支持 `abroad [ə'brɔːd] adv. 到国外`、`abroad /ə'brɔːd/ adv. 到国外` 等常见单行格式，自动分离音标与词性；同词库重复词自动跳过；TXT 导出为「英文 TAB 音标 TAB 释义」，重新导入可还原音标；JSON 含全部字段；「设置 → 数据」可备份（恢复前会确认并清理旧数据）与恢复全部数据。
- **短语支持（预留）**：词条带 `type` 字段（`word` / `phrase`），含空格的英文自动识别为短语；支持 `look after 照顾`、`take care of,照料` 这类短语行导入，词库列表标「短语」，看英说中 / 看中拼英 / 手写比对均按忽略空格处理，后续可继续扩展。
- **主题**：清爽白 / 护眼深色 / 纸张米色，可与自定义背景叠加。
- **应用图标**：`resources/icon.png` 为小鱼 Logo 原图，`scripts/make-icons.mjs` 自动生成安卓各密度图标（方形、圆形、自适应前景）、启动图与应用内 logo / favicon。

## 快速开始

### 环境要求

| 工具 | 版本 |
|---|---|
| Node.js | 20+（推荐 22） |
| JDK | 21（编译安卓） |
| Android SDK | platform 35 / build-tools 35.0.1 |

### 在浏览器预览

```bash
npm install          # 自动执行 postinstall：准备 vendor 资源与词库
cd www && python -m http.server 8080
# 浏览器打开 http://127.0.0.1:8080
```

### 本地编译 APK

```bash
npm install
npx cap add android      # 首次
npm run build:apk        # cap sync → patch-android → make-icons → gradlew assembleDebug
# 产物：android/app/build/outputs/apk/debug/app-debug.apk
```

> `scripts/patch-android.mjs` 补齐定时提醒所需权限并同步版本号；`scripts/make-icons.mjs` 由 `resources/icon.png` 生成图标与启动图。Windows 下请先设置 `JAVA_HOME` 与 `ANDROID_HOME`。

### GitHub Actions 自动构建

推送 `main` 或打 `v*` 标签时，`.github/workflows/android.yml` 自动安装 JDK 21 / Android SDK，生成图标并编译 Debug APK：

- 每次构建：APK 作为 Actions Artifact 上传（`xiaoyu-vocab-debug-apk`）；
- 打标签（如 `v1.3.0`）：同时附加到 GitHub Release。

## 目录结构

```
xiaoyu-vocab/
├─ resources/icon.png        # 应用图标原图（小鱼 Logo）
├─ www/                      # Web 应用（Capacitor 的 webDir）
│  ├─ index.html
│  ├─ img/                   # logo.png / favicon.png（由 make-icons 生成）
│  ├─ css/app.css            # 主题、背景层、首页、设置折叠、词库多选、手写横竖屏布局
│  ├─ js/
│  │  ├─ ui.js               # 提示、弹窗、发音（原生 TTS + 浏览器降级）、下载
│  │  ├─ store.js            # 存储、词库分组、设置、导入解析
│  │  ├─ srs.js              # 艾宾浩斯调度、学习/复习/默写队列、不熟集、抽检
│  │  ├─ plugins.js          # 插件系统（注册、钩子、热重载、导入）
│  │  ├─ handwriting.js      # 手写识别（Tesseract 封装、多行切分、严格比对、可替换识别器）
│  │  ├─ voice.js            # 语音拼写输入（原生 XySpeech 插件 / 浏览器 Web Speech，字母解析）
│  │  ├─ reminders.js        # 每日本地通知提醒
│  │  ├─ app.js              # 导航、返回键、主题、背景应用
│  │  └─ views/              # home / study / words / stats / plugins / settings
│  ├─ plugins/               # 内置插件（manifest.json 列出）
│  ├─ vendor/                # 由 postinstall 生成：ocr/、tessdata/eng.traineddata、jszip
│  └─ data/words-1600.json   # 课标 1600 词（由 postinstall 生成并复制）
├─ scripts/
│  ├─ fetch-vendor.mjs       # 复制 OCR / JSZip、下载英文模型、生成词库
│  ├─ make-icons.mjs         # 生成安卓图标、启动图、应用内 logo/favicon
│  └─ patch-android.mjs      # 安卓工程权限 / 版本号修补
├─ docs/PLUGIN_API.md
├─ examples/plugins/
└─ .github/workflows/android.yml
```

## 词库导入格式

在「词库」页新建词库或导入词表，逐行解析。

- `apple	苹果`（TAB 分隔，可带音标列：`word	phonetic	meaning`）
- `apple 苹果`（空格）、`apple,苹果`、`apple|苹果`
- 短语：`look after 照顾`、`take care of,照料`（英文含空格自动识别为短语）
- JSON 数组：`[{"word":"apple","phonetic":"ˈæpl","pos":"n.","meaning":"苹果"}]`，短语可带 `"type":"phrase"`

导入时可选择已有词库或新建词库（默认以文件名命名）。内置词表来源：开源整理的《深圳中考英语词汇表》（对应课标 1600 词），已清洗为 `data/words-1600.json`。

## 数据存储

全部数据保存在本机 `localStorage`（键前缀 `xyv.`）：

| 键 | 说明 |
|---|---|
| `xyv.settings` | 设置（间隔、主题、背景参数、手写选项、每日词数等） |
| `xyv.groups` | 词库分组（名称、启用状态） |
| `xyv.customWords` | 自定义导入的单词（含所属 `groupId`） |
| `xyv.progress` | 各单词记忆记录 |
| `xyv.userPlugins` | 用户插件（源码 + 启用状态） |
| `xyv.bgImage` | 自定义背景图（压缩后的 dataURL） |
| `xyv.notes.*` | 示例插件「单词助记笔记」的笔记 |
| `xyv.reminderShownDate` | 浏览器预览模式下当日是否已弹过提醒 |

「设置 → 数据」支持一键备份全部数据为 JSON 及从备份恢复。

## 插件系统

在「设置 → 插件」中可启用 / 停用 / 重载 / 删除插件，直接编辑代码并保存即生效，也可导入 `.js`、`.json`、包含多个 `.js` 的 `.zip`。

插件以 `XiaoYu.registerPlugin({ id, name, version, description, install(api) {...} })` 声明。内置示例插件：

| id | 名称 | 演示内容 |
|---|---|---|
| `theme-quick` | 快捷换肤 | 顶栏按钮、CSS 注入、设置读写 |
| `streak-goal` | 每日打卡目标 | 注册新页面、统计、`afterRate` 钩子 |
| `word-notes` | 单词助记笔记 | `afterRenderCard` 钩子扩展卡片 |

## 手写识别说明

- 引擎：Tesseract.js 7（本地 `worker.min.js` + `tesseract-core-simd-lstm.wasm(.js)`，不支持 SIMD 的设备自动回退 `tesseract-core-lstm`），模型 `eng.traineddata`（tessdata_fast，未压缩约 4MB，随 APK 打包）。
- 识别前自动裁剪笔迹包围盒并**按行切分**（单词分两行写也能合并识别），每行缩放到约 120px 字高并轻微加粗；识别参数为单单词（PSM 8）+ 字符集 `a-z`。
- 若手写识别结果与答案不一致但你认为识别有误，判定面板上可点「识别有误，算写对」按正确记入。
- 判定规则：识别结果与目标单词**逐字母完全一致**才算正确，否则判错并记为忘了。
- 对工整手写效果较好，连笔草书识别率有限；可在「设置 → 手写与默写」关闭自动识别，或通过插件替换为其他本地识别器。

## 致谢与许可

- 词表数据整理自开源社区（深圳中考英语词汇表 / 义务教育英语课程标准三级词汇）。
- 手写识别：[Tesseract.js](https://github.com/naptha/tesseract.js)（Apache-2.0）与 [tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast)（Apache-2.0）。
- 语音合成：[capacitor-community/text-to-speech](https://github.com/capacitor-community/text-to-speech)（MIT）。语音识别不使用第三方插件，原生实现位于 `native/XySpeechPlugin.java`（基于 Android 系统 `SpeechRecognizer`），构建时由 `scripts/patch-android.mjs` 安装并注册到 `MainActivity`。
- 作者：周奥央
- 本仓库代码以 [MIT License](LICENSE) 开源。
