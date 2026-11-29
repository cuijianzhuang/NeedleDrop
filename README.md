# NeedleDrop — 在线复古黑胶唱片播放器

一个在网页里模拟黑胶聆听体验的音乐播放器——而且是**通用版**：站名、媒体存储、
统计与曲库全部走配置，任何人都可以指向自己的收藏。不硬编码任何艺人、作者或域名。

> 源自 ventuss 的 [Vinyl-Vue](https://github.com/ventuss/vinyl-vue)；
> 通用版设计见 [DESIGN.md](./DESIGN.md)，后台设计见 [ADMIN.md](./ADMIN.md)。

## 站点配置

所有与部署相关的设置都在 **`public/site.json`**，运行时读取，改完刷新即可、无需重新构建：

```json
{
  "title": "NeedleDrop",
  "mediaBaseUrl": "/records",
  "baseUrl": "",
  "statsApiUrl": "",
  "umamiSrc": "",
  "umamiWebsiteId": ""
}
```

- `mediaBaseUrl` — 音频与封面的存放地址（R2 公开域名、CDN，或站内相对路径如 `/records`，指向内置演示曲库）。
  曲库 JSON 里的 `${R2_PUBLIC_URL}` 占位符会在运行时被替换成它。
- `statsApiUrl` / `umami*` — 可选；配了才显示页脚统计与分析。
- `.env.example` 里的 `VITE_*` 变量仍可作构建期兜底（对应字段留空时生效）。

## 功能

*   **复古拟物界面**：黑胶唱机造型，唱片旋转、唱臂随播放进度真实摆动。
*   **双皮肤**：黑胶皮肤（桌面）与 iPod Classic 皮肤（移动端默认、桌面可切换），
    iPod 带点唱轮菜单、内嵌 Cover Flow、滴答声与震动反馈。
*   **Cover Flow 首页**：3D 封面流浏览专辑（对照 iPod 参考实现），另有网格视图。
*   **搓盘**：可以拖动唱片搓碟，播放速度跟随手速。
*   **点阵屏显示**：曲目信息以老式 CD 机风格的点阵字体呈现。
*   **管理后台**（`/admin`，单密码登录）：专辑/曲目草稿编辑、站点配置、发布与回滚
    （D1 存草稿、R2 存发布快照）。
*   **网易云对接**：前台搜索/播放/同步歌词，后台可导入歌单与专辑；
    后台扫码登录站长自己的网易云账号后，全站可播 VIP 曲目（见下）。

## 部署（Cloudflare Workers）

本站是**单个 Worker** 部署：根目录 `wrangler.toml` 配置的 `needledrop` Worker
同时托管前端静态资源（SPA 回退）与 `/api/*` 后端（D1 + R2）。

**GitHub Actions（推送 `main` 即部署，当前方式）**

`.github/workflows/deploy.yml` 已就绪。在仓库 Settings → Secrets and variables →
Actions 里加两个 secret（与其它 Cloudflare 项目相同的一对）：

- `CLOUDFLARE_API_TOKEN`（需 Workers Scripts: Edit 权限）
- `CLOUDFLARE_ACCOUNT_ID`

深链接（如 `/album/3`）的 SPA 回退由 `wrangler.toml` 的
`not_found_handling = "single-page-application"` 提供，
`public/_headers` 设置安全与缓存头。

## 网易云扫码登录（可选）

网易云会风控来自 Cloudflare 机房 IP 的扫码会话（手机确认时报「设备环境异常」），
因此扫码出码可改走自己 VPS 上的零依赖小中继（与 OpenMusic-Meting-API 同款流程），
部署方法见 [relay/README.md](./relay/README.md)。配好 `QR_RELAY_URL` /
`QR_RELAY_SECRET` 两个 Worker secret 后，后台扫码自动走中继；不配则用内置流程。
后台也提供 Cookie 登录作为备用。

## 本地运行

**1. 环境要求**
*   [Node.js](https://nodejs.org/)（推荐 v18 以上）
*   [pnpm](https://pnpm.io/)（或 npm / yarn）

**2. 克隆仓库**
```bash
git clone https://github.com/cuijianzhuang/NeedleDrop.git
cd NeedleDrop
```

**3. 安装依赖**
```bash
pnpm install
```

**4. 环境变量**
```bash
cp .env.example .env
```
按需填写 R2（或其它 S3 兼容存储）凭据与站点地址。

**5. 准备曲库与存储**

*   **a) 上传文件**：把音频（`.m4a`、`.mp3` 等）与封面图传到对象存储；
    `scripts/upload-to-r2.js` 是现成的上传工具（在 `.env` 里配好 R2 凭据后运行）。
*   **b) 更新曲库 JSON**：编辑 `public/records/records-library.json` 描述专辑与曲目结构；
    `coverSrc` 与 `src` 使用 `${R2_PUBLIC_URL}` 占位符，运行时由 `site.json` 的
    `mediaBaseUrl` 替换（见上文「站点配置」）。
*   **c) 配置 CORS**：让网页能跨域读取存储桶里的资源。
    1.  把 `scripts/cors-config.example.json` 复制为 `scripts/cors-config.json`；
    2.  把其中的 `https://*.your-domain.com` 换成你的实际域名；
    3.  用 `wrangler` 或 Cloudflare 控制台把规则应用到 R2 桶。

**6. 启动开发服务器**
```bash
pnpm run dev
```
默认运行在 `http://localhost:5173`。

## 技术栈

*   **框架**：Vue 3（`<script setup>`）
*   **语言**：TypeScript
*   **构建**：Vite
*   **状态管理**：Pinia
*   **路由**：Vue Router
*   **样式**：Tailwind CSS
*   **音频**：HTML5 `<audio>`
*   **存储**：Cloudflare R2（或任意对象存储）
*   **后端**：Cloudflare Workers + D1 + R2（同仓 `api/`）

## 项目结构
```
.
├── public/             # 静态资源（曲库 JSON、favicon 等）
├── src/                # 前端源码
│   ├── assets/         # Vite 处理的资源（图片、字体等）
│   ├── components/     # 组件（CoverFlow、IpodPlayer 等）
│   ├── router/         # 路由配置（index.ts）
│   ├── services/       # 业务逻辑与接口调用（musicService、neteaseService 等）
│   ├── store/          # Pinia 状态（libraryStore、playerStore）
│   ├── utils/          # 工具（歌词解析、封面流运动等）
│   ├── views/          # 页面（AlbumBrowse、AlbumPlayer、Admin、NeteaseSearch）
│   ├── App.vue         # 根组件
│   └── main.ts         # 入口
├── api/                # Worker 后端（handler、netease 适配、schema.sql）
├── relay/              # 可选的网易云扫码中继（部署在自己的 VPS）
├── index.html          # 主 HTML
├── package.json        # 依赖与脚本
└── vite.config.ts      # Vite 配置
```

## 致谢

*   本项目保留了 **[codrops/RecordPlayer](https://github.com/codrops/RecordPlayer)** 的一处小遗产：播放/暂停时那声轻柔的唱针刮擦音。
*   iPod 皮肤参考 [tvillarete/ipod-classic-js](https://github.com/tvillarete/ipod-classic-js)；
    网易云通道与扫码流程参考 [qq01-hub/OpenMusic-Meting-API](https://github.com/qq01-hub/OpenMusic-Meting-API)。
*   设计灵感来自 Figma Community 上 Joseph 的
    [Record Deck Illustration](https://www.figma.com/community/file/1205465845271811637)。
*   本项目在 AI 工具（Cursor、Claude、Gemini）的协助下完成，约 90% 的代码由 AI 贡献。感谢 AI。
