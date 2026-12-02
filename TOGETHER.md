# 一起听（Listen Together）设计

参考 qq01-hub/openmusic 的多人房间模型，为 NeedleDrop 增加「和朋友一起
点歌、听歌、聊天」：房主开房，朋友凭链接/房码进入，房间内共用一条播放
队列，所有人实时同步播放（同一首歌、同一进度、歌词同步），并可在房间内
聊天、点歌。

本文只定设计，不含实现代码。

## 1. 结论先行

设计合理，核心判断三条：

1. **同步模型用锚点时间戳**（openmusic 已验证）：服务端不逐帧广播进度，
   只保存「锚点」——某时刻的播放位置 + 服务器时间。任何客户端用服务器
   时钟自行算出当前应播位置。广播延迟不影响同步精度，残余漂移可控在
   0.5 秒内。
2. **一个房间 = 一个 Durable Object**：NeedleDrop 是单 Worker + D1 + R2
   的部署形态，没有常驻 Node 进程，Socket.IO 那套搬不过来。DO 是
   Cloudflare 上唯一的房间级有状态原语：单实例天然串行化，正好当房间
   的权威状态机；WebSocket 用 Hibernation API，空闲不计费。
3. **歌不换源，只换编排**：队列里存的是现有的可播放引用（`netease:` /
   `tencent:` / `qishui:` / `kugou:` 前缀引用与曲库内本地文件），每位
   成员用现有的 `/api/netease/song-url`、`/api/source/song-url` 各自解析
   出自己能播的 URL。服务端永不经手音频 URL（它们带签名、因账号而异），
   只同步「播哪首、播到哪」。

## 2. 参考 openmusic：借什么，不借什么

openmusic 后台是 Node + Express + Socket.IO + roomManager 单体，房间
模型成熟，借其**协议与治理**，不借其实现形态。

借：

- 房间生命周期：`createRoom({ name, password, creatorId })`，房主
  （owner）、房间管理员、普通成员三级角色；`destroy_room`、
  `transfer_owner`。
- 同步状态字段：`current`（当前曲目）、`currentTime`、`isPlaying`、
  `startedAt`（锚点）、`playbackRate`；客户端上报 `finish_song`
  （播完切歌）、`report_track_duration`（首个加载者上报时长）。
- 队列操作全集：`add_song / add_songs / remove_song / reorder_queue /
  shuffle_queue / clear_queue`。
- 民主治理：成员切歌/跳进度先 `request_skip / request_jump`，房主
  `approve / reject`；房主与管理员可直控（`toggle_play / skip_song /
  seek`）。
- 聊天：`send_chat` 广播、点歌生成歌曲卡片进聊天流、历史消息进房补发。

不借（明确排除在本期之外，见 §12 非目标）：账号体系与设备身份风控、
AI 助手/桌宠、表情包与聊天图片、FM 模式与歌单漫游、会员等级
（memberTier）、常驻房间申请、Electron/移动客户端。

## 3. 总体架构

```
浏览器 ──WS──▶ Worker ──▶ Durable Object「Room」（一房一实例）
   │             │                │
   │             ├─ /api/together/*（开房、房间索引、后台管理）
   │             └─ 现有 /api/netease|source/song-url（各自解析播放地址）
   └── 播放/歌词：现有 AlbumPlayer 引擎，由房间状态驱动
```

- Worker 新增 WS 升级入口：`GET /api/together/rooms/:code/ws`，校验后
  转交对应 DO。协议用**原生 WebSocket + JSON 帧**，不用 Socket.IO
  （DO 不支持其长轮询降级与粘性会话；事件名对齐 openmusic 以便对照）。
- DO 类 `TogetherRoom`：房间状态机 + 成员连接表 + 聊天环形缓冲。
  用 Hibernation API（`state.acceptWebSocket`）托管连接，DO 休眠后
  连接保持、状态从其 SQLite 存储恢复。
- 房间索引（给后台列表与「我的房间」用）：D1 新表 `together_rooms`
  做粗粒度登记（房码、房名、房主、创建时间、最近活跃），成员数等实时
  数据查 DO。登记允许秒级延迟，不追求强一致。
- 站点开关：`site_config` 新增 `togetherEnabled`（默认开），后台可关；
  关闭时入口隐藏、开房接口拒绝、存量房间只读直到散场。

`wrangler.toml` 需要新增：

- `[[durable_objects.bindings]]`：`TOGETHER_ROOMS` → `TogetherRoom`
- 一条 DO migration（`new_sqlite_classes`）

## 4. 房间与身份

- **房码**：6 位，字母表去掉易混字符（0/O/1/l），如 `K7QX3M`。
  链接形式 `/together/K7QX3M`。
- **开房**：两种入口——播放页「一起听」按钮（以当前专辑/队列为初始
  队列开房），或一起听大厅页新建空房。房名默认「{昵称}的房间」，可改；
  可选密码（存哈希于 DO，不明文）。
- **身份**：NeedleDrop 没有用户账号体系，沿用访客模型——浏览器本地
  生成 UUID（`localStorage: needledrop:guest-id`）+ 自设昵称
  （首次进房时填，之后可改）。房主身份绑创建者的 UUID，重连即恢复
  房主权。
- **角色**：房主（owner）> 管理员（房主指派）> 成员。v1 只做房主与
  成员两级，管理员接口预留不实现（见 §14 决策点）。
- **生命周期**：最后一人离开后保留 10 分钟（等重连），超时由 DO 的
  alarm 自毁并注销 D1 索引；房主离开不散房，主持权自动顺延给在场
  最久的成员（openmusic 的 `transfer_owner` 语义），原房主回来不
  自动夺回（可由现房主转让）。
- **人数上限**：单房 50 人（DO 单实例足够；也是防滥用闸口）。

## 5. 实时同步协议（核心）

### 5.1 权威状态

DO 持有唯一的播放状态（`seq` 单调递增，每次变更 +1）：

```
playback = {
  itemId,          // 当前队列项 id（队列项见 §6）
  positionSec,     // 锚点位置（秒）
  anchorServerMs,  // 锚点对应的服务器时间（epoch ms）
  isPlaying,
  rate,            // v1 固定 1，字段预留
  durationSec,     // 由首个加载成功的客户端上报，未知为 null
  seq
}
```

任意时刻的应播位置：

- 暂停：`positionSec`
- 播放：`positionSec + (serverNow − anchorServerMs) / 1000 × rate`

暂停、继续、seek、切歌都归结为一次「重新锚定」：DO 按公式反算新的
`positionSec`/`anchorServerMs`，`seq +1`，广播新快照。没有周期性进度
广播——客户端靠锚点自算，这是同步精度与消息量的关键取舍。

### 5.2 时钟对齐

客户端与服务器时钟不一致是同步误差的主源。进房握手时做 3 次
`ping { t0 }` / `pong { t0, serverNow }`，取 RTT 最小的一次估偏移
`offset = serverNow − (t0 + t1) / 2`。之后所有位置计算用
`估算服务器时间 = 本地时间 + offset`。局域网/国内线路下偏移误差
通常 < 50ms。

### 5.3 客户端播放引擎（漂移校正）

客户端维护一个 `TogetherEngine`，订阅房间快照并驱动现有
`playerStore` 与 `<audio>`：

- **切歌**（快照 itemId 变了）：用引用走现有 song-url 接口解析本机
  地址，加载后 seek 到应播位置再播；歌词走现有按引用取词路径，
  歌词同步由位置同步自然带出（与 openmusic「歌词多端同步」同理）。
- **同曲漂移**（每 4 秒自检一次，用锚点重算应播位置与实际比）：
  - |漂移| ≤ 0.35s：不动（人耳无感，避免频繁 seek 的顿挫）
  - 0.35s < |漂移| ≤ 2s：临时把 `playbackRate` 调到 1 ± 0.04
    软追赶，回到 0.15s 内恢复 1
  - |漂移| > 2s：直接 seek 硬对齐
- **播放/暂停不一致**：以快照为准立即跟随。
- 本地用户在房间模式下**禁用本地进度拖动与切歌按钮的直接生效**：
  唱片拖动 seek、⏮/⏭ 改走房间协议（按 §8 治理决定是直发还是申请），
  避免本地状态与房间状态分叉。

### 5.4 切歌与结束

- 客户端播到结尾上报 `finish { itemId }`；DO 只接受「当前项 + 已有
  成员确实接近结尾」的首个上报，按播放模式推进队列：
  队列循环（默认）/ 播完停 / 单曲循环（房主设置），重新锚定并广播。
- 首个成功加载的客户端上报 `duration { itemId, durationSec }`，
  DO 写入状态——迟入房者与所有人的进度条/总时长靠它，未知时长时
  进度条只显已播。
- 队列为空且无人点歌：房间进入 idle（暂停态），有人点歌即开播。

### 5.5 消息一览（JSON 帧，事件名对齐 openmusic）

客户端 → DO：`join { guestId, name, password? }`、`ping`、
`add_song / add_songs`、`remove_song`、`reorder_queue`（房主）、
`toggle_play`、`skip_song`、`seek`、`request_skip / request_jump`、
`approve / reject`（房主）、`finish`、`duration`、`send_chat`、
`rename`、`leave`。

DO → 客户端：`welcome { self, members, playback, queue, chatHistory,
serverNow }`、`state { playback, queue, seq, serverNow }`（任一状态
变更广播全量快照，帧小、逻辑简单，不做增量 diff）、
`members { … }`、`chat { message }`、`request { … }`（待审批的切歌/
跳歌申请）、`notice { text }`（系统通知）、`error { code }`。

全量快照广播的代价：队列很长时单帧变大。队列上限设 200 首，快照
约几十 KB，50 人房偶发广播可接受；聊天不进快照（独立 `chat` 帧）。

## 6. 点歌与队列

- **队列项**：`{ id, ref, title, artist, cover, durationSec?,
  requestedBy: { guestId, name }, addedAt }`。`ref` 就是现有的可播放
  引用：在线源 `netease:123` / `tencent:…` / `qishui:…` / `kugou:…`，
  曲库内歌曲用 `library:{albumId}:{trackNo}`，由客户端映射回现有
  Song 模型（与 `songsToQueueAlbum` 的合成队列专辑同一套路）。
- **点歌入口**（房间面板内）：① 搜索点歌——复用搜索页的四源搜索
  （`/api/netease/search`、`/api/source/search`），结果一键加入队列；
  ② 曲库点歌——浏览站内专辑选曲加入；③ 播放页听到喜欢的歌时，
  曲目面板每行加「点到房间」。
- **规则**：成员可删自己点的歌；房主可删/拖序/清空/洗牌。单人连续
  点歌上限（防刷屏）：队列中同一人未播项 ≤ 10。同一首歌（同 ref）
  在队列中未播时不可重复添加。
- 点歌动作同时往聊天流发一张**歌曲卡片**（§7），让点歌在聊天里
  可见、可点（点卡片可定位到队列项）。

## 7. 聊天

- 纯文本，单条 ≤ 500 字；DO 内保留最近 100 条（内存 + 落存储，
  房间销毁即消失，不入 D1——聊天不做长期存档）。
- 消息体：`{ id, guestId, name, kind: text | song-card | system,
  text?, songRef?, at }`。系统消息覆盖进/退房、点歌、切歌、房主变更。
- 限流：同一成员 1 秒 1 条（DO 内简单令牌桶），超限丢弃并回
  `error: rate_limited`。
- 房主可清屏（`clear_chat`）与禁言某成员（v1 只做清屏，禁言见
  §14）。
- 前端复用现有右侧面板壳（曲目/歌词面板同位），不新造浮层体系。

## 8. 控制权治理

默认模型（openmusic 式）：

| 动作 | 房主 | 成员 |
| --- | --- | --- |
| 播放/暂停、seek | 直控 | 申请，房主批/拒 |
| 切歌（skip） | 直控 | 申请，房主批/拒 |
| 点歌 | ✓ | ✓（房主可关：房间设置「仅房主点歌」） |
| 删歌/排序/清空 | 全部 | 仅自己点的 |
| 改房名/设密码/清屏 | ✓ | ✗ |

房主设置开关「成员自由控制」：打开后成员的切歌/seek 变直控（熟人
小房更顺手）。申请 30 秒未处理自动过期；房主离线（无人有主持权时
按 §4 顺延）不积压。

## 9. 界面

- **入口**：页脚胶囊加「一起听」（与 音乐搜索/管理 并列）；播放页
  右下角开关簇（曲目/歌词旁）加「一起听」按钮——在房时亮起并显示
  在线人数。
- **房间面板**：复用 `.lyrics-panel` 壳，三个页签：**队列**（当前
  播放高亮、点歌人、删除/排序、顶部「点歌」按钮展开搜索）、
  **聊天**（消息流 + 输入框 + 歌曲卡片）、**成员**（昵称、房主徽标、
  在线状态）。房码与邀请链接在面板头，一键复制。
- **路由**：`/together/:code` 直接落到播放页并自动进房（未设昵称
  先弹昵称框）；房间的当前曲目驱动舞台（封面/唱片/歌词照常），
  队列映射为合成专辑（先例：`netease-queue`）。
- **皮肤**：v1 黑胶皮肤完整参与（可控、可用面板）；iPod 皮肤 v1
  只跟随收听（同步播放但无房间面板、不可控），面板功能 v2 再补。
- **移动端**：面板改为底部抽屉（沿用后台移动端的定高纪律，不随
  内容伸缩跳动）。
- 离房：面板内「离开房间」；关页即断线（DO 侧以 WS 关闭为准，
  30 秒内重连按原身份回归，不广播退房）。

## 10. 后台（管理端）

管理端新增第六个分区的同级项「一起听」（或并入 集成服务，见 §14）：

- 总开关 `togetherEnabled` + 单房人数上限、队列上限（站点设置项）。
- **房间列表**：读 D1 索引 + DO 实时成员数：房码、房名、房主、
  当前曲目、人数、创建/活跃时间；操作：**关闭房间**（DO 自毁 +
  成员收到 `notice` 后被断开）。
- 审计：开房/关房/开关变更记入现有审计日志（`together.*` 前缀）。

openmusic 后台的风控/敏感词/封禁体系不搬——NeedleDrop 是个人站，
房码分发本身就是准入控制；只保留后台关房这一把总闸。

## 11. 存储

- DO SQLite（每房）：`meta`（房名、密码哈希、房主、设置）、
  `queue`（队列 JSON）、`playback`（锚点状态）、`chat`（最近 100
  条）、`members`（成员表，含角色与最近在线）。
- D1：`together_rooms` 索引表（code 主键、name、owner_name、
  created_at、last_active_at、closed_at）；DO 在开房/散房/每小时
  活跃时回写。
- 不新增 R2 用量。

## 12. 非目标（v1 不做）

账号登录与跨设备身份、管理员角色、禁言/敏感词、聊天图片与表情、
歌曲卡片外的聊天互动（回应/贴纸）、常驻房间与公开房间大厅、
播放倍速、单曲循环外的个性化模式、iPod 面板、聊天存档与导出、
把房间队列存成歌单。

## 13. 成本与限制

- DO 与 WebSocket 在 Workers 免费版可用（SQLite 存储型 DO），
  Hibernation 让空闲房间不产生持续费用；个人站量级（几间房、
  每房数人）远在免费额度内。若日后常开多房再考虑 Paid。
- DO 单实例串行：50 人房、秒级 1 条聊天的写入量毫无压力；
  状态广播是主要消息量，全量快照策略下 200 首队列 × 50 人
  ≈ 单次广播 1–2 MB 级流量，仅发生在队列变更时，可接受。
- 风险点：歌曲 URL 解析依赖现有账号池（网易云 VIP 等），成员再多
  也共用站点账号池——与现状一致（搜索页本来就公开），但点歌高峰
  可能触发源站限流；沿用现有失败跳歌逻辑（整房一起跳，不可播的歌
  由 DO 按 finish/失败上报推进）。

## 14. 待决策（请逐项确认）

1. **管理员两级制**：v1 只做房主+成员，够不够？（建议：够，熟人
   场景；接口预留。）
2. **后台落位**：「一起听」独立分区，还是并入「集成服务」？
   （建议：独立分区，房间列表需要整页。）
3. **成员禁言**：v1 不做，只做房主清屏 + 后台关房。（建议：同意。）
4. **iPod 只跟随**：v1 iPod 皮肤进房只能听、不能点歌聊天。
   （建议：同意，v2 再补面板。）

## 15. 分批计划（每批独立 PR，测试通过才提交）

1. **批 1（后台）**：DO `TogetherRoom` 状态机 + WS 协议 + 时钟/
   锚点同步 + D1 索引 + 站点开关；ws 脚本化联调（双客户端同步
   误差实测 < 0.5s）。
2. **批 2（前台）**：`TogetherEngine` 驱动 playerStore、进房/开房
   流程、房间面板（队列/成员）、页脚与播放页入口。
3. **批 3（点歌与聊天）**：四源搜索点歌、曲库点歌、聊天与歌曲
   卡片、治理（申请/批准、房主设置）。
4. **批 4（后台管理与打磨）**：管理端房间列表/关房、移动端抽屉、
   iPod 跟随收听、审计。
