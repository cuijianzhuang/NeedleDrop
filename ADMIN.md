# NeedleDrop 后台管理设计（待批准）

> 状态：设计稿，未开工。口径延续 DESIGN.md：通用、无硬编码、配置优先。
> 本文每个开放点都给了推荐口径，批准时回「按推荐来」即可。

## 1. 要解决什么

现在改任何东西都要动文件 + 重新部署：

| 操作 | 现在的做法 |
|---|---|
| 加/改专辑曲目 | 本地跑 build-library → 改 records-library.json → 传 R2 → push 部署 |
| 改站名/媒体域名 | 改 public/site.json → push 部署 |
| 看访问统计 | 只有页脚三个数字 |

后台的目标：**在网页里完成曲库、配置的增删改与发布，保存即生效，不再为改内容重新部署前端。**

## 2. 总体架构（推荐）

```
浏览器 ── 静态站（Pages，现有）── 读 ──▶ 发布快照 records-library.json（R2 公开）
                                            ▲ 发布时写入
后台页 /admin（同一 SPA）──▶ 管理 Worker（needledrop-api）
                              ├─ D1：albums / tracks / site_config / audit_log
                              ├─ R2 binding：媒体上传、快照发布（无密钥）
                              └─ 统计：并入现有 stats 逻辑
```

要点：

- **前台永远静态**：公开站只读 R2 上的发布快照 JSON（带版本号与缓存头），
  后台挂了不影响听歌；快照缺失时回退仓内打包的那份。
- **后台写 D1 草稿，点「发布」才生成快照**：误改可回滚到上一版快照
  （R2 保留最近 10 版）。
- **管理 Worker 复用现有 server/**：把现在的 stats Worker 扩成
  needledrop-api（统计 + 公开只读接口 + 管理接口一套），少养一个服务。
- **媒体仍在 R2**：后台上传走 Worker 的 R2 binding 直传，不经 S3 密钥；
  曲库生成脚本（批 2）保留为本地批量导入通道，与后台共用同一份数据口径
  （导入 = 写 D1 草稿）。

## 3. 数据模型（D1）

```sql
albums(id TEXT PK, artist, title, year, genre, folder, cover_key,
       sort INTEGER, created_at, updated_at)
tracks(id TEXT PK, album_id FK, title, file_key, track_no INTEGER,
       duration REAL NULL)          -- duration 二期由前端探测回填
site_config(key TEXT PK, value TEXT) -- 与 site.json 同构，整表即一份配置
publish_versions(id INTEGER PK, note, created_at, snapshot_key)
audit_log(id INTEGER PK, ts, action, detail)  -- 谁在何时改了什么（单管理员也要留痕）
```

- id 沿用现曲库的顺序号生成规则（uuid 亦可，导入时映射旧 id 保持链接稳定）。
- site_config 与 public/site.json **同构**：站点启动改为「先读已发布配置
  接口/快照 config.json，失败再读打包的 site.json」，优先级不变
  （运行时配置 > 打包默认）。

## 4. 鉴权（开放点 ①，推荐 A）

单管理员（站长一人）场景：

- **A. 内置账号密码 + TOTP（推荐）**：Worker 里校验，密码哈希 + TOTP
  密钥存 D1/KV（密钥经环境 secret 注入），登录发 HttpOnly 会话 Cookie
  （7 天）。pages.dev 域名下也能用，不依赖 Zero Trust 开通状态；
  与 cloud-mail 的站长 TOTP 口径一致，运维心智统一。
- B. Cloudflare Access：零代码鉴权，但要绑自定义域名 + 开 Zero Trust，
  pages.dev 下不可用。可作 A 之上的加固层，二期再加。

管理接口一律校验会话；公开接口只读且只暴露已发布数据。登录限速
（IP + 账号，5 次/10 分钟锁定）与审计日志一期就带上。

## 5. 后台页面（/admin，SPA 内懒加载，不进公开导航）

一期三个页签：

1. **曲库**：专辑列表（封面/艺人/年份/曲数）→ 专辑编辑（字段表单 +
   曲目拖拽排序 + 逐曲改名）→ 上传（音频/封面拖放直传 R2，进度条）→
   新建/删除专辑。另有「从本地导入」说明入口（批 2 脚本）。
2. **站点配置**：site.json 全字段表单（站名、副标题、作者、域名、
   媒体基址、统计地址、Umami、皮肤/滚轮色、about 文案），保存进草稿。
3. **发布**：草稿与线上差异摘要（专辑/曲目/配置各变了几处）→ 发布按钮
   → 生成快照 + 配置快照 → 历史版本列表与一键回滚。

二期：统计页（复用 stats 数据画趋势）、批量导入向导、时长回填。

视觉沿用前台的黑胶/深色基调即可，不另起设计系统；后台默认 noindex，
robots 与 sitemap 都不收录 /admin。

## 6. 接口草案

```
公开（无鉴权，只读已发布）
  GET  /api/library            → 302 到 R2 快照（或直接代理，带缓存）
  GET  /api/config             → 已发布配置快照
  POST /api/stats/visit        → 现有统计上报（并入）

管理（需会话）
  POST /api/admin/login        { password, totp }
  POST /api/admin/logout
  GET  /api/admin/draft        草稿全量（专辑+曲目+配置）
  PUT  /api/admin/albums/:id   新建/更新专辑（含曲目数组）
  DELETE /api/admin/albums/:id
  POST /api/admin/upload       multipart，直传 R2，返回 key
  POST /api/admin/publish      { note } → 生成快照
  POST /api/admin/rollback     { versionId }
  GET  /api/admin/versions
  GET  /api/admin/audit
```

## 7. 分批（一批一 PR，测试绿才交）

| 批 | 内容 | 验收 |
|---|---|---|
| A1 | D1 schema + 导入脚本（现曲库/site.json → D1）+ Worker 公开只读接口 + 前台改读已发布快照（回退打包文件） | 线上曲库内容与现版逐字段一致；断开 Worker 时前台照常 |
| A2 | 鉴权（密码+TOTP+会话+限速+审计）+ 管理接口全套 + 发布/回滚 | 未登录访问管理接口 401；发布后快照更新；回滚恢复 |
| A3 | /admin 页面（曲库/配置/发布三页签） | 浏览器全流程：加一张专辑并发布，前台可见 |
| A4（二期） | 统计页、批量导入向导、时长回填 | 另议 |

## 8. 开放点（请拍板，均附推荐）

1. **鉴权**：A 内置密码+TOTP（推荐） vs B Cloudflare Access。
2. **曲库存储**：D1 表格（推荐，编辑/排序/审计自然） vs KV 整份 JSON
   （实现最省，但并发编辑与差异摘要难做）。
3. **前台读曲库**：发布快照放 R2（推荐，快且可回滚） vs 每次实时查
   Worker 接口（新鲜但多一跳依赖）。
4. **后台形态**：同仓 /admin 路由（推荐，一次部署） vs 独立子域名
   admin.*（隔离更强，多养一个项目）。

## 9. 不做什么

- 不做多用户/权限分级（站长单人；以后要再说）。
- 不做在线音频编辑/转码（上传什么播什么）。
- 不动前台播放与浏览体验（批 3/3b/4 的范围照旧）。
