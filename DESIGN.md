# Vinyl-Vue 通用版设计稿

> 状态：**已批准**（2026-11-28 用户「设计按推荐来」，§10 四项均按推荐口径），分批实现中
> 日期：2026-11-28
> 基线：main @ e70f8e9（Initial + Umami 提交）
> 参照：ilovenanjing.live（李志专版生产站）——只借功能形态，不绑其内容与代码

## 1. 目标与非目标

### 目标

把当前「ventuss 的通用公开版」改造成**任何人部署一份、填一份配置、导入任意曲库就能用**的通用黑胶唱机：

1. 代码与文案里不出现任何具体艺人、原作者域名/统计 ID；李志、Eagles 都只是可导入的数据集。
2. 功能补齐到专版水平：可分享的专辑路由、Cover Flow 浏览、about 页、PWA。
3. 曲库导入工具化：扫一个音乐文件夹即可生成曲库 JSON 并上传 R2，不再手写 JSON、不再有写死某位艺人的生成脚本。
4. 修掉本地审计的 6 个问题（见 §8 对照表）。

### 非目标

- 不做用户系统、歌单云同步、评论/社交。
- 不做后端服务（统计 Worker 仅做可选对接，不在本设计内重写）。
- 不抄 ilovenanjing.live 的编译产物；所有功能在本仓代码上实现。
- 首版不读 ID3/内嵌标签（见 §5 取舍），不做歌词。

## 2. 现状关键事实（设计依据）

| 事实 | 出处 |
|---|---|
| 路由只有 `/` 与 `/tower`；AlbumPlayer 已有读 `route.params.albumId` 的代码但路由从未定义该参数，是死代码 | `src/router/index.ts`、`src/views/AlbumPlayer.vue:30` |
| 浏览页选专辑靠内存中的 navigationStore 传 ID，刷新即丢、URL 不可分享 | `src/store/navigationStore.ts`、`AlbumBrowse.vue:135` |
| 占位符 `${R2_PUBLIC_URL}` 仅在 env 非空时才替换，未配 R2 时封面/音频全 404 | `src/store/libraryStore.ts:44-62` |
| 现有曲库生成脚本写死李志 21 张专辑 + 作者本机绝对路径 `/Users/jason/...` | `scripts/generate-lizhi-library.js` |
| 统计与统计脚本写死 ventuss：Umami ID、stats Worker 默认地址、sitemap 域名；seo 默认域名拼错（viny-vue） | `index.html`、`src/App.vue:52`、`src/utils/seo.ts:3` |
| wrangler.toml 引用不存在的 `build:server` 脚本；无 CI、无测试 | `wrangler.toml`、`package.json` |
| Tone Arm SVG 1.85MB（gzip 1.32MB），占构建产物体积约九成；JS 仅 118KB | 本地构建实测 2026-11-28 |
| playerStore 无随机/循环模式（源码 TODO 未做） | `src/store/playerStore.ts:11` |

## 3. 配置层（批 1）

### 3.1 运行时配置优先

通用部署的核心取舍：**站名类配置走运行时 `public/site.json`，构建一次即可改名换库，不重新打包**；只有密钥类（R2 上传凭据）留在 `.env` 给脚本用。

`public/site.json`（随曲库一起分发，部署者直接改文件）：

```json
{
  "title": "Vinyl Vue",
  "subtitle": "",
  "description": "No music, no life.",
  "authorName": "",
  "authorUrl": "",
  "baseUrl": "",
  "mediaBaseUrl": "",
  "statsApiUrl": "",
  "umamiSrc": "",
  "umamiWebsiteId": "",
  "about": "",
  "playerSkin": "vinyl",
  "wheelColor": ""
}
```

启动时序：`main.ts` 先 `fetch('/site.json')`（失败用内置中性默认值）→ 注入 Pinia `siteStore` → 再挂载应用。`document.title`、页脚、about、SEO canonical、Umami 脚本注入全部读 `siteStore`，删掉所有写死默认值。

兼容：`VITE_R2_PUBLIC_URL` / `VITE_BASE_URL` / `VITE_STATS_API_URL` 仍生效，优先级低于 site.json 的对应字段（mediaBaseUrl / baseUrl / statsApiUrl），老部署不改配置也能跑。

### 3.2 行为约定

- `statsApiUrl` 为空 → 页脚不渲染统计段（不再显示一排 `-`）。
- `umamiWebsiteId` 为空 → 不注入统计脚本；`index.html` 中写死的 ventuss 脚本删除。
- `mediaBaseUrl` 为空 → 占位符替换为空串的相对路径（见 §4.2），本地 `public/records` 曲库直接可用。
- 页脚作者位读 authorName/authorUrl，为空显示站名。

## 4. 曲库与媒体（批 2）

### 4.1 曲库 JSON schema v2（向后兼容 v1）

保留 v1 全部字段（id/folder/artist/title/year/coverImage/coverSrc/tracks/songs），新增可选字段，老 JSON 不改也能加载：

- 专辑：`genre?`（流派，浏览页筛选）、`coverWebp?`（webp 封面地址，优先于 coverSrc）
- 歌曲：`duration?`（秒，生成脚本从文件头读取失败则省略，前端不依赖）

### 4.2 占位符修复

`libraryStore` 改为**无条件替换**：`src.replaceAll('${R2_PUBLIC_URL}', mediaBaseUrl)`，mediaBaseUrl 末尾斜杠归一；为空时替换为空串，得到 `/Eagles/...` 形式的站点相对路径（构建时 public/records 会原样拷贝，本地与同源部署均可出图）。同时支持 JSON 里直接写完整 URL（专版那种写法）——不含占位符时原样通过，本来就兼容。

### 4.3 通用曲库生成脚本（替代 generate-lizhi-library.js）

`node scripts/build-library.mjs <音乐根目录> [--out public/records/records-library.json] [--base ${R2_PUBLIC_URL}]`

目录约定（二选一，可混用）：

```
音乐根目录/
  艺人名/
    专辑名 (年份)/        # 年份可省略，省略则从 album.json 或留空
      01 曲名.m4a|mp3|flac
      cover.jpg|png|webp  # 或与专辑同名的图片文件
      album.json          # 可选覆盖：{ "title": "", "year": "", "artist": "", "genre": "" }
```

规则：

- 曲目按文件名前导数字排序，标题剥掉序号与扩展名；无序号按文件名排序、track 顺延。
- id 按「艺人序 + 专辑年份序」稳定生成（同一输入重复运行结果一致，diff 干净）。
- 封面缺失的专辑跳过并警告（与旧脚本行为一致）；音频为空的专辑跳过。
- 输出即 v2 JSON，路径统一写 `${R2_PUBLIC_URL}/<艺人>/<专辑>/<文件>`。
- `--webp` 选项：封面转 webp（用 sharp，列为可选 devDependency，不装则跳过并提示）。
- 旧脚本 `generate-lizhi-library.js` 删除；李志数据集用新脚本一条命令即可重建（验收用例之一）。

配套改 `scripts/upload-to-r2.js`：读取生成的 JSON 上传，只传 JSON 里引用的文件；CORS 模板 `scripts/cors-config.example.json` 的域名改为占位符，README 写明替换方法。

## 5. 路由与页面（批 3）

### 5.1 路由表

> 2026-11-28 据用户提供的专版实站截图修订：专版结构为**首页即 Cover Flow 浏览、播放器在 /playing**（其线上 bundle 路由实测：`/` = AlbumBrowse、`/playing` 与 `/album/:albumId` = 同一播放器组件）。通用版照此结构，不再是现仓的「首页即播放器」。

| 路由 | 页面 | 说明 |
|---|---|---|
| `/` | AlbumBrowse（Cover Flow） | 首页，Cover Flow 为默认视图，网格为切换项 |
| `/album/:albumId` | AlbumPlayer | 该专辑播放页，**可分享/可刷新**；id 不存在 → 回 `/` |
| `/playing` | AlbumPlayer | 当前播放专辑（无指定专辑时的播放页） |
| `/tower` | 重定向 → `/?view=grid` | 兼容现仓老链接 |
| `/about` | About | 内容读 site.json 的 about + 站名/作者 |

### 5.1a Cover Flow 视觉规格（据专版实站截图，批 3 验收基准）

- 纯黑底；当前焦点专辑封面做**大面积模糊背景**（铺满、偏右、压暗）。
- 焦点封面居中正面，两侧各 3–4 张沿弧线 rotateY 倾斜、缩放递减；焦点封面下方带**镜像倒影**（渐隐）。
- 焦点封面下方居中：专辑名（大）+「艺人 · 年份」（小、灰）。
- 左上：站名（读 site.json title）。右上：**正在播放胶囊**（旋转唱片小图标 + 当前曲名，点击跳 /playing；未播放时不显示）。
- 右下：页脚统计 + about 入口（与现 App.vue 页脚合并，统计口径见 §3.2）。
- 交互：滚轮/方向键/拖动换焦，点侧封面移焦、点焦点封面进 `/album/:id`。

### 5.1b 播放器皮肤：黑胶 / iPod 双皮肤

专版播放页实测是 **iPod Classic 造型**（其 bundle 含 iPod/ClickWheel 组件），不是黑胶转盘。据用户截图定规格，通用版做成**可切换皮肤**，site.json `playerSkin: "vinyl" | "ipod"`，默认 `vinyl`（现仓既有），批 3 先落路由与黑胶皮肤、iPod 皮肤单列批 3b：

- 机身：黑色圆角矩形、居中；上方屏幕、下方 Click Wheel（截图为黑红 U2 配色，通用版轮盘颜色走配置 `wheelColor`，默认石墨灰、不做品牌联名配色）。
- 屏幕：顶栏「Now Playing」+ 暂停/播放小图标 + 电池图标；封面居左带倒影，右侧曲名（可带版本后缀）/艺人/专辑三行；下方音量条（蓝）带 − / + 两端标记。
- Click Wheel：上 MENU（回浏览页 `/`）、左上一曲、右下一曲、下播放/暂停、中心圆确认（进/出曲目列表，列表在屏幕内滚动选曲——iPod 原生交互）；轮盘环形拖动调音量。
- 移动端整机等比缩放居中（截图即 390 宽形态），桌面端机身高度不超过视口。

实现要点：

- 删 navigationStore 的选专辑职责（保留文件但弃用，或直接删除——设计倾向直接删，避免双口径）；浏览页点击改 `router.push('/album/' + id)`。
- AlbumPlayer 现有 albumId 计算属性已兼容 props/params，只需路由补定义并把 `/` 的 props 改为不写死 'first'、改读 params→上次播放→第一张的优先级。
- 「上次播放」存 localStorage（albumId + trackIndex + currentTime），刷新/重访恢复位置但不自动出声（浏览器自动播放策略）。

### 5.2 浏览页

- 分组：先按艺人、艺人内按年份（现状只按年份，多艺人曲库会混排）。
- 视图：网格（现状）与 **Cover Flow** 双模式切换，偏好存 localStorage。
- Cover Flow 规格：中间专辑正面、两侧 3D 倾斜（rotateY ±55°、缩放递减），滚轮/方向键/拖动切换焦点，点两侧专辑移焦、点中间进专辑页；移动端触摸滑动。只渲染焦点 ±4 张（269 首/21 专辑量级无压力，千级专辑也不全量渲染）。
- 搜索框：按专辑名/艺人/曲名过滤（曲名命中时进专辑并定位曲目序号，在专辑页高亮）。

### 5.3 播放页补强（小）

- 播放模式补齐 playerStore 的 TODO：顺序 / 单曲循环 / 随机，三态切换按钮，状态持久化。
- 专辑内曲目序号锚点：`/album/:id?track=n` 直达第 n 首。

## 6. PWA 与资源（批 4）

- 用 `vite-plugin-pwa`（新增 devDependency）：manifest 的 name/short_name/theme_color 从 site.json 派生（构建时读取 public/site.json 生成），图标用通用唱片图（现有 `public/music.svg` 派生 192/512 PNG），display=standalone。
- Service Worker 只缓存应用壳与字体（CacheFirst），**音频与曲库 JSON 走 NetworkFirst/不缓存**，避免 R2 流量与旧曲库问题。
- LXGW 霞鹜文楷列为**可选字体**：site.json `fontCss` 字段填 CDN 地址才加载，不进默认包（字体文件 4MB+，不替所有部署者做主）。
- Tone Arm SVG 优化：SVGO 压缩 + 路径简化，目标 <200KB；达不到则转 webp 位图（唱臂是静态插图，位图无交互损失）。BG.svg（116KB）一并过 SVGO。

## 7. CI 与测试（贯穿，每批带）

- 新增 GitHub Actions：push/PR 跑 `npm ci && npx vue-tsc -b && npm run build`（与本地审计同口径）。
- 单测（vitest）：libraryStore 占位符替换（含空 mediaBaseUrl、完整 URL 直通）、build-library 对 fixture 目录的生成结果、siteStore 默认值合并。每批只加该批的测试，不追求覆盖率数字。

## 8. 审计问题对照

| # | 审计问题 | 设计落点 |
|---|---|---|
| 1 | 未配 R2 占位符不替换全 404 | §4.2 无条件替换 + 相对路径兜底 |
| 2 | ventuss 残留（Umami/统计/sitemap/CORS） | §3 全量配置化，index.html 写死脚本删除，sitemap 改示例文件 |
| 3 | seo 默认域名拼错 viny-vue | §3.1 canonical 读 baseUrl，为空不输出 |
| 4 | wrangler 引用不存在的 build:server | 删除 wrangler.toml 的 build 段或补真实脚本（批 1 定：统计 Worker 与前端解耦，wrangler.toml 移到 server/ 下自带说明） |
| 5 | Tone Arm SVG 1.85MB | §6 SVGO/webp，目标 <200KB |
| 6 | 无 CI/测试 | §7 |

## 9. 分批与验收

| 批 | 内容 | 验收 |
|---|---|---|
| 1 | 配置层（site.json + siteStore）、去品牌、占位符修复、wrangler/sitemap 收尾、CI | 不配任何 env 本地构建可跑、出图；改 site.json 站名刷新即变（preview 验）；tsc/build 绿 |
| 2 | build-library 脚本 + upload 脚本通用化 + schema v2 | 用现有 6 专辑目录与李志 AAC 目录各生成一次，曲目数对得上（49 / 269），重复运行 diff 为空 |
| 3 | 路由五条（首页改 Cover Flow）、浏览双视图 + 艺人分组 + 搜索、播放模式、about | /album/3 刷新不丢、链接可分享；Cover Flow 对照 §5.1a 截图验；390px 截图验 |
| 3b | iPod 皮肤（§5.1b） | 对照用户截图验机身/屏幕/Click Wheel 四区点击与环形拖动；与黑胶皮肤共用 playerStore、切 site.json 即换 |
| 4 | PWA、字体可选、SVG 优化 | Lighthouse PWA 可安装；构建产物总体积较基线降 ≥50%；离线打开应用壳成功 |

每批一个 PR、base main，构建与测试绿才交，用户合并。

## 9a. 部署：一键上 Cloudflare Pages（2026-11-28 用户追加，已先行落地为独立 PR）

静态站只走 Pages，不用 Workers：

- `wrangler.toml` 改 Pages 配置（name=vinyl-vue、pages_build_output_dir=dist），删原假 build 脚本段；统计 Worker 与前端解耦、不在此部署。
- `public/_redirects` SPA 回退（/* → /index.html 200），深链 /album/:id 可直达；`public/_headers` 安全头 + /assets、/fonts 长缓存、曲库 JSON 不缓存。
- 三条等价路径任选：①CF 控制台 Connect to Git（无密钥、推送自动部署，推荐）②本地 `npm run deploy` 一条命令 ③GitHub Actions（deploy.yml 已备，需给本仓补 CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID 两个 secret，本仓目前为空、其他仓有同名）。
- 环境变量在 Pages 项目里配 VITE_*（或按 §3 改 site.json 后逐步减少）。

## 10. 拍板记录（2026-11-28，用户「设计按推荐来」）

1. **配置走运行时 site.json** ✅（不用只靠构建期 .env；env 保留作回退）
2. **生成脚本首版只认目录约定 + album.json** ✅，不读 ID3，留二期
3. **PWA 用 vite-plugin-pwa** ✅
4. **Cover Flow 放批 3 一并做** ✅（iPod 皮肤仍单列批 3b）
