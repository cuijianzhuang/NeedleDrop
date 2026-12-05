<script setup lang="ts">
// Admin console (ADMIN.md A3): setup / login, then a left-nav
// console — library, import, site settings, services, publish &
// versions, audit. A persistent publish status bar tracks the
// draft-vs-published diff (the frontend only serves snapshots).
// Auth is password-only (the owner dropped the TOTP second factor);
// the Worker keeps a per-IP login rate limit.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import QRCode from 'qrcode'
import {
  adminApi,
  type AuditEntry,
  type Draft,
  type DraftAlbum,
  type NeteaseAccountPublic,
  type PublishState,
  type PublishVersion,
  type TogetherRoomRow,
} from '../services/adminApi'
import AdminSelect from '../components/AdminSelect.vue'
import {
  parseSourcePlaylistId,
  SOURCE_LABELS,
  sourceApi,
  type SourceCollection,
  type SourceServer,
} from '../services/sourceService'
import { neteaseApi, parseNeteaseLink, type NeteaseCollection } from '../services/neteaseService'
import { getSiteConfig, resolveMediaUrl } from '../config/site'

type Phase = 'loading' | 'unconfigured' | 'setup' | 'login' | 'ready'
type Tab = 'library' | 'import' | 'settings' | 'services' | 'together' | 'publish' | 'audit'

const route = useRoute()
const phase = ref<Phase>('loading')
const tab = ref<Tab>('library')
const SECTION_TITLES: Record<Tab, string> = {
  library: '音乐库',
  import: '导入音乐',
  settings: '站点设置',
  services: '集成服务',
  together: '一起听',
  publish: '发布与版本',
  audit: '审计日志',
}
const sectionTitle = computed(() => SECTION_TITLES[tab.value])

const publishState = ref<PublishState | null>(null)
async function refreshPublishState() {
  const s = await adminApi.publishState().catch(() => null)
  if (s) publishState.value = s
}
const error = ref('')
const notice = ref('')

// setup / login forms
const setupToken = ref('')
const newPassword = ref('')
const password = ref('')

// draft state
const draft = ref<Draft | null>(null)
const selectedId = ref<string | null>(null)
const versions = ref<PublishVersion[]>([])
const auditEntries = ref<AuditEntry[]>([])
const publishNote = ref('')
const busy = ref(false)

const selected = computed<DraftAlbum | null>(
  () => draft.value?.albums.find((a) => a.id === selectedId.value) ?? null,
)

const CONFIG_GROUPS: { title: string; keys: string[] }[] = [
  { title: '基本信息', keys: ['title', 'subtitle', 'description', 'authorName', 'authorUrl', 'baseUrl', 'about'] },
  { title: '播放与统计', keys: ['mediaBaseUrl', 'playerSkin', 'wheelColor', 'neteaseEnabled', 'sourceAutoSync', 'statsApiUrl', 'umamiSrc', 'umamiWebsiteId'] },
]
const configGroupFields = (keys: string[]) => CONFIG_FIELDS.filter((f) => keys.includes(f.key))

// Editor comboboxes (pick from the dropdown or type a new
// value — the fields stay free text underneath).
const GENRE_PRESETS = ['摇滚', '流行', '民谣', '爵士', '蓝调', '古典', '电子', '说唱', '乡村', '金属', '朋克', 'R&B', '独立', '原声', '华语流行', '粤语流行', '台语流行']
const genreOptions = computed(() => [
  ...new Set([...GENRE_PRESETS, ...(draft.value?.albums ?? []).map((a) => a.genre).filter(Boolean)]),
])
const folderOptions = computed(() => [
  ...new Set((draft.value?.albums ?? []).map((a) => a.folder).filter(Boolean)),
])
const yearOptions = computed(() => {
  const now = new Date().getFullYear()
  return Array.from({ length: now - 1949 }, (_, i) => String(now - i))
})
function sourceChip(a: { id: string }): string {
  if (a.id.startsWith('netease-album')) return '网易云专辑'
  if (a.id.startsWith('netease-playlist')) return '网易云歌单'
  if (a.id.startsWith('netease-')) return '网易云'
  if (a.id.startsWith('tencent-')) return 'QQ歌单'
  if (a.id.startsWith('qishui-')) return '汽水歌单'
  if (a.id.startsWith('kugou-')) return '酷狗歌单'
  return ''
}
// Select fields whose key was never saved would render blank;
// fall back to their first option (the sensible default for
// every option field: vinyl / on / on).
function applyConfigDefaults() {
  if (!draft.value) return
  for (const field of CONFIG_FIELDS) {
    if (field.options && !draft.value.config[field.key]) {
      draft.value.config[field.key] = field.options[0].value
    }
  }
}

function colorValue(v: string | undefined): string {
  return /^#[0-9a-f]{6}$/i.test(v ?? '') ? (v as string) : '#000000'
}
function onColorInput(key: string, e: Event) {
  if (draft.value) draft.value.config[key] = (e.target as HTMLInputElement).value
}

const CONFIG_FIELDS: { key: string; label: string; hint?: string; options?: { value: string; label: string }[]; color?: boolean }[] = [
  { key: 'title', label: '站名' },
  { key: 'subtitle', label: '副标题' },
  { key: 'description', label: '简介' },
  { key: 'authorName', label: '作者名' },
  { key: 'authorUrl', label: '作者链接' },
  { key: 'baseUrl', label: '站点地址' },
  { key: 'mediaBaseUrl', label: '媒体基址', hint: '封面与音频的根地址，如 /records 或 R2 公开域名' },
  { key: 'playerSkin', label: '播放器皮肤', hint: '手机端始终 iPod', options: [{ value: 'vinyl', label: '黑胶唱机' }, { value: 'ipod', label: 'iPod' }] },
  { key: 'wheelColor', label: 'iPod 滚轮色', hint: '点色块选色，或直接填 #rrggbb', color: true },
  { key: 'neteaseEnabled', label: '网易云对接', hint: '搜索页与导入', options: [{ value: 'true', label: '开启' }, { value: 'false', label: '关闭' }] },
  { key: 'togetherEnabled', label: '一起听', hint: '关闭后前台入口隐藏、开房接口拒绝', options: [{ value: 'true', label: '开启' }, { value: 'false', label: '关闭' }] },
  { key: 'sourceAutoSync', label: '在线专辑自动更新', hint: '每日凌晨同步并发布', options: [{ value: 'true', label: '开启' }, { value: 'false', label: '关闭' }] },
  { key: 'statsApiUrl', label: '统计接口地址' },
  { key: 'umamiSrc', label: 'Umami 脚本地址' },
  { key: 'umamiWebsiteId', label: 'Umami 站点 ID' },
  { key: 'about', label: 'About 文案' },
]

// Stored timestamps are UTC text ('YYYY-MM-DD HH:MM:SS'); show
// them in the viewer's local time instead of raw UTC.
function fmtTime(ts: string): string {
  const date = new Date(ts.replace(' ', 'T') + 'Z')
  if (Number.isNaN(date.getTime())) return ts
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function coverPreview(album: DraftAlbum): string {
  if (!album.cover_key) return ''
  if (/^(https?:)?\/\//i.test(album.cover_key) || album.cover_key.startsWith('/')) return album.cover_key
  // Mirror the publish composition in the API (buildLibrarySnapshot):
  // ${R2_PUBLIC_URL}/<artist>/<folder>/<file>. Using the bare key alone
  // 404s whenever the key is just a filename — the preview broke while
  // the published site was fine.
  const composed = `\${R2_PUBLIC_URL}/${[album.artist, album.folder, album.cover_key].filter(Boolean).join('/')}`
  return resolveMediaUrl(composed, getSiteConfig().mediaBaseUrl)
}

async function run<T>(fn: () => Promise<T>, okMessage = ''): Promise<T | null> {
  error.value = ''
  busy.value = true
  try {
    const result = await fn()
    if (okMessage) notice.value = okMessage
    void refreshPublishState()
    return result
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    return null
  } finally {
    busy.value = false
  }
}

async function refreshStatus() {
  const status = await run(() => adminApi.status())
  if (!status) {
    phase.value = 'unconfigured'
    return
  }
  githubEnabled.value = !!status.github
  if (!status.setupDone) phase.value = 'setup'
  else if (!status.authed) {
    phase.value = 'login'
    // The callback bounces back with ?gh_error=<reason>. Read it from
    // the router target too, because a redirect may have moved the
    // query onto /admin before this component mounts.
    const ghErr =
      new URLSearchParams(location.search).get('gh_error') ||
      (typeof route.query.gh_error === 'string' ? route.query.gh_error : '')
    if (ghErr) {
      ghError.value =
        ghErr === 'not_allowed'
          ? '该 GitHub 账号不在允许名单里'
          : ghErr === 'not_configured'
            ? 'GitHub 登录尚未配置完整'
            : ghErr === 'token:incorrect_client_credentials'
              ? 'GitHub 说 Client Secret 与这个 App 不配对：到该 OAuth App 页重新复制 Secret（或重新生成一个）填回后台的 GitHub 卡'
              : ghErr === 'token:bad_verification_code'
                ? '授权码已过期或已用过：重新点一次「用 GitHub 登录」，在 GitHub 授权后不要停留'
                : ghErr === 'state'
                  ? 'OAuth 校验状态丢失或不匹配：常见于同一账号在多个标签页同时登录、或在 GitHub 授权页停留超过 10 分钟。关掉其它后台标签页后重试。'
                  : ghErr.startsWith('token:')
                    ? `GitHub 换码失败（${ghErr.slice(6)}），请重试或用密码登录`
                    : 'GitHub 登录失败，请重试或用密码登录'
      // Strip the query without a history entry, and without dropping
      // the path the rest of the page relies on.
      history.replaceState(null, '', location.pathname)
    }
  }
  else {
    phase.value = 'ready'
    await loadAll()
  }
}

// --- album sidebar search (title / artist substring) ---
const albumQuery = ref('')
const filteredAlbums = computed(() => {
  const albums = draft.value?.albums ?? []
  const q = albumQuery.value.trim().toLowerCase()
  if (!q) return albums
  return albums.filter((a) => `${a.title ?? ''} ${a.artist ?? ''}`.toLowerCase().includes(q))
})
// The import card is an occasional tool — collapsed by default so
// it stops pushing the library down; a fetched preview reopens it.

// --- album list drag reorder (writes back the sort field) ---
const dragAlbumId = ref<string | null>(null)
const dragOverAlbumId = ref<string | null>(null)

const trackDragIndex = ref<number | null>(null)
function onTrackDragStart(index: number) {
  trackDragIndex.value = index
}
function onTrackDrop(index: number) {
  const from = trackDragIndex.value
  trackDragIndex.value = null
  if (from === null || from === index || !selected.value) return
  const tracks = selected.value.tracks
  const [moved] = tracks.splice(from, 1)
  tracks.splice(index, 0, moved)
  tracks.forEach((track, i) => (track.track_no = i + 1))
}
function onTrackDragEnd() {
  trackDragIndex.value = null
}

function onAlbumDragStart(event: DragEvent, album: DraftAlbum) {
  // Reordering a filtered subset would scramble the full list's
  // sort values — drag is paused while a search is active.
  if (albumQuery.value.trim()) {
    event.preventDefault()
    return
  }
  dragAlbumId.value = album.id
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', album.id)
  }
}
function onAlbumDragOver(event: DragEvent, album: DraftAlbum) {
  if (!dragAlbumId.value || dragAlbumId.value === album.id) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  dragOverAlbumId.value = album.id
}
async function onAlbumDrop(event: DragEvent, target: DraftAlbum) {
  event.preventDefault()
  const sourceId = dragAlbumId.value
  dragAlbumId.value = null
  dragOverAlbumId.value = null
  if (!draft.value || !sourceId || sourceId === target.id) return
  const albums = draft.value.albums
  const from = albums.findIndex((a) => a.id === sourceId)
  const to = albums.findIndex((a) => a.id === target.id)
  if (from < 0 || to < 0) return
  const [moved] = albums.splice(from, 1)
  albums.splice(to, 0, moved)
  const changed: DraftAlbum[] = []
  albums.forEach((a, i) => {
    if (a.sort !== i) {
      a.sort = i
      changed.push(a)
    }
  })
  if (changed.length) {
    await run(async () => {
      for (const a of changed) await adminApi.saveAlbum(a)
    }, '排序已保存')
  }
}
function onAlbumDragEnd() {
  dragAlbumId.value = null
  dragOverAlbumId.value = null
}

async function loadAll() {
  const data = await run(() => adminApi.draft())
  if (data) {
    draft.value = data
    applyConfigDefaults()
    if (!selectedId.value && data.albums.length) selectedId.value = data.albums[0].id
  }
  const v = await run(() => adminApi.versions())
  if (v) versions.value = v.versions
  await loadAudit()
  void loadNeAccounts()
  void loadMeting()
  void loadMail()
  void loadUmami()
  void loadGithub()
}

async function doSetup() {
  const result = await run(() => adminApi.setup(setupToken.value.trim(), newPassword.value))
  if (result) {
    notice.value = '密码已设置，请登录。'
    phase.value = 'login'
  }
}

async function doLogin() {
  const result = await run(() => adminApi.login(password.value))
  if (result) {
    phase.value = 'ready'
    await loadAll()
  }
}

/** Start the GitHub OAuth flow as a deliberate navigation.
 *
 *  This used to be a plain <a href>. That let two things pre-fetch the
 *  endpoint — the browser's speculation rules and Cloudflare's Speed
 *  Brain — and starting a flow mints a fresh server-side state, so a
 *  background prefetch burned a state (and its response got cached and
 *  replayed). The real click then followed a spent redirect and the
 *  user simply bounced back to the login page. Navigating from a click
 *  handler, with a unique query so no cached copy can ever match,
 *  removes that whole class of failure. */
function startGithubLogin() {
  error.value = ''
  ghError.value = ''
  busy.value = true
  const url = new URL('/api/admin/github/login', location.origin)
  url.searchParams.set('t', String(Date.now()))
  location.assign(url.toString())
}

async function doLogout() {
  await run(() => adminApi.logout())
  phase.value = 'login'
  draft.value = null
}

function newAlbum() {
  if (!draft.value) return
  const id = String(Date.now())
  const album: DraftAlbum = {
    id, artist: '', title: '新专辑', year: '', genre: '', folder: '', cover_key: '',
    sort: draft.value.albums.length, tracks: [],
  }
  draft.value.albums.push(album)
  selectedId.value = id
}

async function saveAlbum() {
  if (!selected.value) return
  const album = selected.value
  album.tracks.forEach((t, i) => (t.track_no = i + 1))
  await run(() => adminApi.saveAlbum(album), '专辑已保存到草稿')
}

async function removeAlbum() {
  if (!selected.value) return
  if (!confirm(`删除专辑「${selected.value.title}」？（草稿删除，发布后才影响前台）`)) return
  const id = selected.value.id
  const result = await run(() => adminApi.deleteAlbum(id), '专辑已删除')
  if (result && draft.value) {
    draft.value.albums = draft.value.albums.filter((a) => a.id !== id)
    selectedId.value = draft.value.albums[0]?.id ?? null
  }
}

function addTrack() {
  if (!selected.value) return
  selected.value.tracks.push({
    id: `${selected.value.id}:${Date.now()}`,
    album_id: selected.value.id,
    title: '', file_key: '', track_no: selected.value.tracks.length + 1, duration: null,
  })
}

function moveTrack(index: number, delta: number) {
  if (!selected.value) return
  const tracks = selected.value.tracks
  const target = index + delta
  if (target < 0 || target >= tracks.length) return
  ;[tracks[index], tracks[target]] = [tracks[target], tracks[index]]
}

async function uploadInto(file: File, apply: (url: string) => void) {
  const result = await run(() => adminApi.upload(file), '上传完成')
  if (result) apply(result.url)
}

function onCoverUpload(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (file && selected.value) void uploadInto(file, (url) => (selected.value!.cover_key = url))
}

function onTrackUpload(event: Event, index: number) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (file && selected.value) {
    const track = selected.value.tracks[index]
    void uploadInto(file, (url) => {
      track.file_key = url
      if (!track.title) track.title = file.name.replace(/\.[^.]+$/, '')
    })
  }
}

async function loadAudit() {
  const a = await run(() => adminApi.audit())
  if (a) auditEntries.value = a.entries
}

const togetherRooms = ref<TogetherRoomRow[]>([])
async function loadTogetherRooms() {
  const data = await adminApi.togetherRooms().catch(() => null)
  if (data) togetherRooms.value = data.rooms
}
async function closeTogetherRoom(code: string) {
  if (!window.confirm(`关闭房间 ${code}？房间内所有人会被断开。`)) return
  await run(() => adminApi.closeTogetherRoom(code), `房间 ${code} 已关闭`)
  await loadTogetherRooms()
}
function fmtRoomTime(ms: number): string {
  return ms ? new Date(ms).toLocaleString('zh-CN', { hour12: false }) : '—'
}

async function saveConfig() {
  if (!draft.value) return
  await run(() => adminApi.saveConfig(draft.value!.config), '配置已保存到草稿')
}

async function doPublish() {
  const result = await run(() => adminApi.publish(publishNote.value), '已发布，前台将在约一分钟内更新')
  if (result) {
    publishNote.value = ''
    await loadAll()
  }
}

async function doRollback(version: PublishVersion) {
  if (!confirm(`回滚到版本 #${version.id}（${fmtTime(version.created_at)}）？`)) return
  const result = await run(() => adminApi.rollback(version.id), `已回滚到 #${version.id}`)
  if (result) await loadAll()
}

// ------------------------------------------------------------- netease
const neAccounts = ref<NeteaseAccountPublic[]>([])
const neQrImg = ref('')
const neQrHint = ref('')
let neQrTimer: ReturnType<typeof setInterval> | null = null

function stopQrPoll() {
  if (neQrTimer) clearInterval(neQrTimer)
  neQrTimer = null
}

async function loadNeAccounts() {
  const data = await adminApi.neteaseAccounts().catch(() => null)
  neAccounts.value = data?.accounts ?? []
}

async function removeNeAccount(a: NeteaseAccountPublic) {
  if (!confirm(`删除账号「${a.nickname || a.label}」？用它导入的曲目还在，但取链将不再走这个账号。`)) return
  await run(() => adminApi.neteaseRemoveAccount(a.id), '账号已删除')
  await loadNeAccounts()
}

async function makeNePrimary(a: NeteaseAccountPublic) {
  await run(() => adminApi.neteaseMakePrimary(a.id), '已设为首选账号')
  await loadNeAccounts()
}

async function startQrLogin() {
  stopQrPoll()
  neQrHint.value = '正在生成二维码…'
  const data = await run(() => adminApi.neteaseQrKey())
  if (!data) {
    neQrHint.value = '二维码生成失败，请重试；仍不行可改用下方 Cookie 登录'
    return
  }
  neQrImg.value = await QRCode.toDataURL(data.qrUrl, { width: 216, margin: 1 })
  neQrHint.value = '用网易云音乐 App 扫码登录，成功后账号会加入上方列表'
  let session = data.session
  neQrTimer = setInterval(async () => {
    const result = await adminApi.neteaseQrCheck(data.key, session).catch(() => null)
    if (!result) return
    if (result.session) session = result.session
    if (result.status === 802) {
      neQrHint.value = '已扫码，请在手机上确认登录'
    } else if (result.status === 803) {
      stopQrPoll()
      neQrImg.value = ''
      neQrHint.value = ''
      await loadNeAccounts()
      notice.value = '网易云账号已添加'
    } else if (result.status === 800) {
      stopQrPoll()
      neQrHint.value = '二维码已过期，点上方按钮重新生成'
    }
  }, 2500)
}

const neCookie = ref('')
async function doNeCookieLogin() {
  const cookie = neCookie.value.trim()
  if (!cookie) return
  const data = await run(() => adminApi.neteaseCookieLogin(cookie), '网易云账号已添加')
  if (data) {
    await loadNeAccounts()
    neCookie.value = ''
    stopQrPoll()
    neQrImg.value = ''
    neQrHint.value = ''
  }
}

const neLink = ref('')
const neKind = ref<'playlist' | 'album'>('playlist')
const neSource = ref<'netease' | SourceServer>('netease')
const nePreview = ref<NeteaseCollection | null>(null)
const neSourcePreview = ref<SourceCollection | null>(null)
const neBusy = ref(false)

// When the import box does not hold a link / ID it is treated as a
// name search instead: results land here and a click loads the
// usual preview for the chosen collection.
interface ImportPick {
  id: string
  name: string
  artist: string
  cover: string
  trackCount: number
}
const nePicks = ref<ImportPick[]>([])

async function fetchNePreview() {
  nePreview.value = null
  neSourcePreview.value = null
  nePicks.value = []
  const kw = neLink.value.trim()
  if (neSource.value !== 'netease') {
    const id = parseSourcePlaylistId(neLink.value)
    if (!id) {
      if (!kw) {
        error.value = `粘贴${SOURCE_LABELS[neSource.value]}的歌单链接或 ID，或输入歌单名搜索`
        return
      }
      neBusy.value = true
      try {
        const found = await sourceApi.searchPlaylists(neSource.value, kw)
        nePicks.value = found.playlists.map((c) => ({
          id: c.id, name: c.name, artist: c.artist, cover: c.cover, trackCount: c.trackCount,
        }))
        if (!nePicks.value.length) error.value = `没搜到${SOURCE_LABELS[neSource.value]}歌单「${kw}」`
      } catch (e) {
        error.value = e instanceof Error ? e.message : String(e)
      } finally {
        neBusy.value = false
      }
      return
    }
    neBusy.value = true
    try {
      neSourcePreview.value = await sourceApi.playlist(neSource.value, id)
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      neBusy.value = false
    }
    return
  }
  const parsed = parseNeteaseLink(neLink.value, neKind.value)
  if (!parsed) {
    if (!kw) {
      error.value = '粘贴网易云的歌单/专辑链接或 ID，或输入名称搜索'
      return
    }
    neBusy.value = true
    try {
      const items =
        neKind.value === 'album'
          ? (await neteaseApi.searchAlbums(kw)).albums
          : (await neteaseApi.searchPlaylists(kw)).playlists
      nePicks.value = (items ?? []).map((c) => ({
        id: String(c.id), name: c.name, artist: c.artist, cover: c.cover, trackCount: c.trackCount,
      }))
      if (!nePicks.value.length) {
        error.value = `没搜到网易云${neKind.value === 'album' ? '专辑' : '歌单'}「${kw}」`
      }
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      neBusy.value = false
    }
    return
  }
  neBusy.value = true
  try {
    nePreview.value =
      parsed.kind === 'album' ? await neteaseApi.album(parsed.id) : await neteaseApi.playlist(parsed.id)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    neBusy.value = false
  }
}

async function pickImport(item: ImportPick) {
  neBusy.value = true
  try {
    if (neSource.value !== 'netease') {
      neSourcePreview.value = await sourceApi.playlist(neSource.value, item.id)
    } else if (neKind.value === 'album') {
      nePreview.value = await neteaseApi.album(Number(item.id))
    } else {
      nePreview.value = await neteaseApi.playlist(Number(item.id))
    }
    nePicks.value = []
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    neBusy.value = false
  }
}

async function importNeSourcePreview() {
  const c = neSourcePreview.value
  const server = neSource.value
  if (!c || server === 'netease' || !draft.value) return
  const albumId = `${server}-playlist-${c.id}`
  if (draft.value.albums.some((a) => a.id === albumId)) {
    notice.value = '这张已经在草稿里了'
    return
  }
  const title = c.name || `${SOURCE_LABELS[server]}歌单 ${c.id}`
  const album: DraftAlbum = {
    id: albumId,
    artist: c.artist || SOURCE_LABELS[server],
    title,
    year: '',
    genre: '',
    folder: '',
    cover_key: c.cover,
    sort: draft.value.albums.length,
    tracks: c.songs.map((s) => ({
      id: `${albumId}-t${s.id}`,
      album_id: albumId,
      title: s.name,
      file_key: `${server}:${s.id}`,
      track_no: 0,
      duration: s.duration || null,
    })),
  }
  album.tracks.forEach((track, i) => (track.track_no = i + 1))
  draft.value.albums.push(album)
  selectedId.value = albumId
  neSourcePreview.value = null
  neLink.value = ''
  await run(() => adminApi.saveAlbum(album), `已导入「${title}」为草稿专辑，发布后前台可播`)
  tab.value = 'library'
}

// --- Mail (Resend) configuration: user email-code login ---
const mailFrom = ref('')
const mailApiBase = ref('')
const mailApiKey = ref('')
const mailConfigured = ref(false)

async function loadMail() {
  const s = await adminApi.mailStatus().catch(() => null)
  if (s) {
    mailFrom.value = s.from
    mailApiBase.value = s.apiBase
    mailConfigured.value = s.configured
  }
}
async function saveMail() {
  const key = mailApiKey.value.trim()
  await run(async () => {
    await adminApi.mailSave({
      from: mailFrom.value.trim(),
      apiBase: mailApiBase.value.trim(),
      ...(key ? { apiKey: key } : {}),
    })
    if (key) mailApiKey.value = ''
    await loadMail()
  }, '邮件配置已保存')
}

// --- Meting-API (multi-source) configuration ---
const metingUrl = ref('')
const metingToken = ref('')
const metingHasToken = ref(false)
const metingBusy = ref(false)
const metingResults = ref<{ server: string; ok: boolean; count?: number; code?: string }[]>([])

// --- source album sync (manual; the daily cron is separate) ---
const syncBusy = ref(false)

async function reloadDraft() {
  const data = await adminApi.draft().catch(() => null)
  if (data) {
    draft.value = data
    applyConfigDefaults()
  }
}
async function syncSelected() {
  if (!selected.value || syncBusy.value) return
  syncBusy.value = true
  try {
    const r = await adminApi.syncAlbum(selected.value.id)
    if (r.changed) {
      notice.value = `已同步：${r.before} → ${r.after} 首（草稿，发布后生效）`
      await reloadDraft()
    } else {
      notice.value = '已是最新，无变化'
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    syncBusy.value = false
  }
}
async function syncAllSources() {
  if (syncBusy.value) return
  syncBusy.value = true
  try {
    const r = await adminApi.syncSources()
    notice.value = r.checked
      ? `同步完成：检查 ${r.checked} 张，更新 ${r.changed} 张${r.failed ? `，失败 ${r.failed} 张` : ''}（草稿，发布后生效）`
      : '没有可同步的在线专辑'
    if (r.changed) await reloadDraft()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    syncBusy.value = false
  }
}

async function loadMeting() {
  const s = await adminApi.metingStatus().catch(() => null)
  if (s) {
    metingUrl.value = s.url
    metingHasToken.value = s.hasToken
  }
}
async function saveMeting() {
  const token = metingToken.value.trim()
  await run(async () => {
    await adminApi.metingSave(metingUrl.value.trim(), token || undefined)
    if (token) {
      metingHasToken.value = true
      metingToken.value = ''
    }
  }, 'Meting 配置已保存（发布一次后前台显示其他音源）')
}
async function testMeting() {
  metingBusy.value = true
  metingResults.value = []
  try {
    const r = await adminApi.metingTest()
    metingResults.value = r.servers
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    metingBusy.value = false
  }
}

const githubEnabled = ref(false)
const ghError = ref('')
const ghClientId = ref('')
const ghClientSecret = ref('')
const ghAdminLogin = ref('')
const ghHasId = ref(false)
const ghHasSecret = ref(false)
const ghConfigured = ref(false)
const ghCallbackUrl = `${location.origin}/api/admin/github/callback`
async function loadGithub() {
  const s = await adminApi.githubStatus().catch(() => null)
  if (s) {
    ghHasId.value = s.hasClientId
    ghHasSecret.value = s.hasClientSecret
    ghAdminLogin.value = s.adminLogin
    ghConfigured.value = s.configured
  }
}
async function saveGithub() {
  await run(async () => {
    await adminApi.githubSave({
      clientId: ghClientId.value.trim() || undefined,
      clientSecret: ghClientSecret.value.trim() || undefined,
      adminLogin: ghAdminLogin.value.trim() || undefined,
    })
    if (ghClientId.value.trim()) ghHasId.value = true
    if (ghClientSecret.value.trim()) ghHasSecret.value = true
    ghConfigured.value = ghHasId.value && ghHasSecret.value && !!ghAdminLogin.value.trim()
    if (ghConfigured.value) githubEnabled.value = true
    ghClientId.value = ''
    ghClientSecret.value = ''
  }, 'GitHub 登录已保存')
}

const umamiUser = ref('')
const umamiPass = ref('')
const umamiKey = ref('')
const umamiHasLogin = ref(false)
const umamiHasKey = ref(false)
const umamiBusy = ref(false)
const umamiResult = ref('')
async function loadUmami() {
  const s = await adminApi.umamiStatus().catch(() => null)
  if (s) {
    umamiHasLogin.value = s.hasLogin
    umamiHasKey.value = s.hasApiKey
  }
}
async function saveUmami() {
  await run(async () => {
    await adminApi.umamiSave({
      username: umamiUser.value.trim() || undefined,
      password: umamiPass.value.trim() || undefined,
      apiKey: umamiKey.value.trim() || undefined,
    })
    if (umamiUser.value.trim() && umamiPass.value.trim()) umamiHasLogin.value = true
    if (umamiKey.value.trim()) umamiHasKey.value = true
    umamiUser.value = ''
    umamiPass.value = ''
    umamiKey.value = ''
  }, 'Umami 凭据已保存')
}
async function testUmami() {
  umamiBusy.value = true
  umamiResult.value = ''
  try {
    const r = await adminApi.umamiTest()
    umamiResult.value = `通了：总访客 ${r.stats.totalVisitors} · 今日 ${r.stats.todayVisitors} · 在线 ${r.stats.activeUsers}`
  } catch (e) {
    umamiResult.value = e instanceof Error ? e.message : String(e)
  } finally {
    umamiBusy.value = false
  }
}

async function importNePreview() {
  const c = nePreview.value
  if (!c || !draft.value) return
  const albumId = `netease-${c.kind}-${c.id}`
  if (draft.value.albums.some((a) => a.id === albumId)) {
    notice.value = '这张已经在草稿里了'
    return
  }
  const album: DraftAlbum = {
    id: albumId,
    artist: c.artist,
    title: c.name,
    year: c.year,
    genre: '',
    folder: '',
    cover_key: c.cover,
    sort: draft.value.albums.length,
    tracks: c.songs.map((s) => ({
      id: `${albumId}-t${s.id}`,
      album_id: albumId,
      title: s.name,
      file_key: `netease:${s.id}`,
      track_no: 0,
      duration: s.duration || null,
    })),
  }
  album.tracks.forEach((track, i) => (track.track_no = i + 1))
  draft.value.albums.push(album)
  selectedId.value = albumId
  nePreview.value = null
  neLink.value = ''
  await run(() => adminApi.saveAlbum(album), `已导入「${c.name}」为草稿专辑，发布后前台可播`)
  tab.value = 'library'
}

onBeforeUnmount(stopQrPoll)

onMounted(() => {
  document.title = '后台 · NeedleDrop'
  const meta = document.createElement('meta')
  meta.name = 'robots'
  meta.content = 'noindex, nofollow'
  document.head.appendChild(meta)
  void refreshStatus()
})
</script>

<template>
  <div class="admin">
    <!-- Auth screens: centered brand card -->
    <div v-if="phase === 'setup' || phase === 'login' || phase === 'loading' || phase === 'unconfigured'" class="auth-wrap">
      <div class="auth-brand">
        <div class="auth-disc" aria-hidden="true"><span></span></div>
        <h1>NeedleDrop</h1>
        <p>后台管理</p>
      </div>

      <p v-if="error" class="banner error">{{ error }}</p>
      <p v-if="notice" class="banner notice">{{ notice }}</p>

      <div v-if="phase === 'loading'" class="auth-card auth-loading">加载中…</div>

      <div v-else-if="phase === 'unconfigured'" class="auth-card">
        <p class="auth-text">后台接口不可达，请稍后再试；如果持续出现，检查 Worker 部署是否包含 /api。</p>
      </div>

      <form v-else-if="phase === 'setup'" class="auth-card" @submit.prevent="doSetup">
        <h3>首次初始化</h3>
        <p class="auth-text">设置管理员密码后即可登录后台。</p>
        <label>初始化令牌<input v-model="setupToken" autocomplete="off" required placeholder="部署时设置的 ADMIN_SETUP_TOKEN" /></label>
        <label>管理员密码<input v-model="newPassword" type="password" autocomplete="new-password" required minlength="10" placeholder="至少 10 位" /></label>
        <button type="submit" class="primary auth-submit" :disabled="busy">设置密码</button>
      </form>

      <form v-else-if="phase === 'login'" class="auth-card" @submit.prevent="doLogin">
        <h3>管理员登录</h3>
        <p v-if="ghError" class="banner error">{{ ghError }}</p>
        <label>密码<input v-model="password" type="password" autocomplete="current-password" required placeholder="管理员密码" /></label>
        <button type="submit" class="primary auth-submit" :disabled="busy">登录</button>
        <template v-if="githubEnabled">
          <p class="auth-or">或</p>
          <button type="button" class="gh-login" :disabled="busy" @click="startGithubLogin">用 GitHub 登录</button>
        </template>
      </form>
    </div>

    <!-- Console -->
    <template v-else-if="phase === 'ready' && draft">
    <div class="admin-shell">
      <aside class="admin-nav">
        <div class="brand">
          <div class="brand-disc" aria-hidden="true"><span></span></div>
          <h2>NeedleDrop <span>后台</span></h2>
        </div>
        <nav class="nav-list">
          <button :class="{ active: tab === 'library' }" @click="tab = 'library'">音乐库</button>
          <button :class="{ active: tab === 'import' }" @click="tab = 'import'">导入音乐</button>
          <button :class="{ active: tab === 'settings' }" @click="tab = 'settings'">站点设置</button>
          <button :class="{ active: tab === 'services' }" @click="tab = 'services'">集成服务</button>
          <button :class="{ active: tab === 'together' }" @click="tab = 'together'; loadTogetherRooms()">一起听</button>
          <button :class="{ active: tab === 'publish' }" @click="tab = 'publish'">发布与版本</button>
          <button :class="{ active: tab === 'audit' }" @click="tab = 'audit'; loadAudit()">审计日志</button>
        </nav>
        <router-link to="/" class="ghost nav-front">查看前台</router-link>
        <button class="ghost nav-logout" @click="doLogout">退出登录</button>
      </aside>
      <div class="admin-main">
      <header class="admin-topbar">
        <h3 class="section-title">{{ sectionTitle }}</h3>
        <span class="spacer"></span>
        <span v-if="publishState && publishState.totalChanges > 0" class="pub-chip dirty">{{ publishState.totalChanges }} 处未发布修改</span>
        <span v-else-if="publishState" class="pub-chip clean">已是最新发布</span>
        <button class="primary" :disabled="busy || !publishState || publishState.totalChanges === 0" @click="doPublish">发布上线</button>
      </header>

      <p v-if="error" class="banner error">{{ error }}</p>
      <p v-if="notice" class="banner notice">{{ notice }}</p>

      <!-- Library section: sidebar and editor scroll independently. -->
      <div v-if="tab === 'library'" class="library-tab">
      <div class="admin-library">
        <aside class="admin-albums card">
          <div class="albums-head"><span>专辑</span><span class="hint">{{ albumQuery.trim() ? `${filteredAlbums.length} / ${draft.albums.length} 张` : `${draft.albums.length} 张 · 拖动排序` }}</span></div>
          <div class="row albums-tools">
            <input v-model="albumQuery" class="grow" placeholder="搜索标题 / 艺人" />
            <button class="primary" @click="newAlbum">+ 新建</button>
          </div>
          <button class="block sync-all" :disabled="syncBusy" @click="syncAllSources">同步全部在线专辑</button>
          <button
            v-for="album in filteredAlbums"
            :key="album.id"
            class="admin-album-item"
            :class="{ active: album.id === selectedId, dragging: dragAlbumId === album.id, 'drag-over': dragOverAlbumId === album.id }"
            :draggable="!albumQuery.trim()"
            @click="selectedId = album.id"
            @dragstart="onAlbumDragStart($event, album)"
            @dragover="onAlbumDragOver($event, album)"
            @drop="onAlbumDrop($event, album)"
            @dragend="onAlbumDragEnd"
          >
            <span class="drag-grip" title="拖动排序">⠿</span>
            <img v-if="coverPreview(album)" :src="coverPreview(album)" alt="" draggable="false" />
            <span class="album-meta">
              <span class="album-line1">{{ album.title || '未命名专辑' }}</span>
              <span class="album-line2">{{ album.artist }}<span v-if="album.year"> · {{ album.year }}</span><span v-if="album.genre"> · {{ album.genre }}</span></span>
              <small>{{ album.tracks.length }} 首<span v-if="sourceChip(album)" class="mini-chip">{{ sourceChip(album) }}</span></small>
            </span>
          </button>
          <p v-if="!draft.albums.length" class="hint pad">暂无专辑，点上面新建。</p>
          <p v-else-if="!filteredAlbums.length" class="hint pad">没有匹配「{{ albumQuery.trim() }}」的专辑。</p>
        </aside>

        <section v-if="selected" class="admin-editor card">
          <div class="editor-head">
            <img v-if="coverPreview(selected)" :src="coverPreview(selected)" alt="" class="editor-cover" />
            <div>
              <h3>{{ selected.title || '未命名专辑' }}</h3>
              <p class="hint">{{ selected.artist }}<span v-if="selected.year"> · {{ selected.year }}</span> · {{ selected.tracks.length }} 首</p>
              <p class="chip-row">
                <span v-if="selected.folder" class="chip">{{ selected.folder }}</span>
                <span v-if="selected.id.startsWith('netease-album')" class="chip">网易云专辑</span>
                <span v-else-if="selected.id.startsWith('netease-playlist')" class="chip">网易云歌单</span>
                <span v-else-if="selected.id.startsWith('tencent-')" class="chip">QQ歌单</span>
                <span v-else-if="selected.id.startsWith('qishui-')" class="chip">汽水歌单</span>
                <span v-else-if="selected.id.startsWith('kugou-')" class="chip">酷狗歌单</span>
                <span v-else-if="selected.id.startsWith('netease-')" class="chip">网易云</span>
                <button v-if="sourceChip(selected)" class="ghost chip-btn" :disabled="syncBusy" @click="syncSelected">立即同步</button>
              </p>
            </div>
            <div class="editor-actions">
              <button class="danger-outline" @click="removeAlbum">删除专辑</button>
              <button class="primary" :disabled="busy" @click="saveAlbum">保存专辑</button>
            </div>
          </div>
          <h4 class="editor-h4">基本信息</h4>
          <div class="admin-fields">
            <label>艺人<input v-model="selected.artist" /></label>
            <label>标题<input v-model="selected.title" /></label>
            <label>年份<input v-model="selected.year" list="nd-years" /></label>
            <label>流派<input v-model="selected.genre" list="nd-genres" /></label>
            <label>文件夹<input v-model="selected.folder" list="nd-folders" /></label>
            <label>排序<input v-model.number="selected.sort" type="number" /></label>
            <label class="wide">封面（相对媒体路径或 URL）
              <span class="row">
                <input v-model="selected.cover_key" />
                <label class="upload">上传<input type="file" accept="image/*" hidden @change="onCoverUpload" /></label>
              </span>
            </label>
          </div>

          <datalist id="nd-years"><option v-for="y in yearOptions" :key="y" :value="y" /></datalist>
          <datalist id="nd-genres"><option v-for="g in genreOptions" :key="g" :value="g" /></datalist>
          <datalist id="nd-folders"><option v-for="f in folderOptions" :key="f" :value="f" /></datalist>

          <h4>曲目</h4>
          <table class="admin-tracks">
            <thead><tr><th class="num">#</th><th>标题</th><th>文件（相对路径或 URL）</th><th></th></tr></thead>
            <tbody>
              <tr
                v-for="(track, index) in selected.tracks"
                :key="track.id"
                draggable="true"
                :class="{ dragging: trackDragIndex === index }"
                @dragstart="onTrackDragStart(index)"
                @dragover.prevent
                @drop="onTrackDrop(index)"
                @dragend="onTrackDragEnd"
              >
                <td class="num"><span class="drag-grip" title="拖动排序">⠿</span>{{ index + 1 }}</td>
                <td><input v-model="track.title" /></td>
                <td>
                  <span class="row">
                    <input v-model="track.file_key" />
                    <label class="upload">上传<input type="file" accept="audio/*" hidden @change="(e) => onTrackUpload(e, index)" /></label>
                  </span>
                </td>
                <td class="track-actions">
                  <button class="ghost" title="上移" @click="moveTrack(index, -1)">↑</button>
                  <button class="ghost" title="下移" @click="moveTrack(index, 1)">↓</button>
                  <button class="ghost danger" title="删除" @click="selected.tracks.splice(index, 1)">✕</button>
                </td>
              </tr>
              <tr v-if="!selected.tracks.length"><td colspan="4" class="hint">暂无曲目，点下面「+ 加曲目」。</td></tr>
            </tbody>
          </table>
          <div class="admin-actions">
            <button @click="addTrack">+ 加曲目</button>
            <span class="spacer"></span>
            <span class="hint">保存只写草稿；到「发布」页签发布后前台才更新。</span>
          </div>
        </section>
      </div>
      </div>

      <!-- Import section -->
      <div v-else-if="tab === 'import'" class="section-narrow">
      <div class="card ne-import">
        <div class="row ne-head">
          <h3 class="ne-title">在线导入</h3>
          <span class="spacer"></span>
          <span class="hint">导入为草稿，发布后才上线</span>
        </div>
        <div class="row">
          <input v-model="neLink" class="grow" placeholder="粘贴歌单 / 专辑链接或 ID，或输入名称搜索" @keyup.enter="fetchNePreview" />
          <AdminSelect
            :model-value="neSource"
            :options="[
              { value: 'netease', label: '网易云' },
              { value: 'tencent', label: 'QQ音乐' },
              { value: 'qishui', label: '汽水音乐' },
              { value: 'kugou', label: '酷狗音乐' },
            ]"
            @update:model-value="(v) => (neSource = v as 'netease' | SourceServer)"
          />
          <AdminSelect
            v-if="neSource === 'netease'"
            :model-value="neKind"
            :options="[{ value: 'playlist', label: '歌单' }, { value: 'album', label: '专辑' }]"
            @update:model-value="(v) => (neKind = v as 'playlist' | 'album')"
          />
          <span v-else class="hint">歌单</span>
          <button :disabled="neBusy" @click="fetchNePreview">获取</button>
        </div>
        <ul v-if="nePicks.length" class="ne-picks">
          <li v-for="item in nePicks" :key="item.id">
            <button class="ne-pick" :disabled="neBusy" @click="pickImport(item)">
              <img v-if="item.cover" :src="item.cover" alt="" loading="lazy" />
              <span class="ne-pick-meta">
                <strong>{{ item.name }}</strong>
                <span>{{ item.artist }}<span v-if="item.trackCount"> · {{ item.trackCount }} 首</span></span>
              </span>
              <span class="ne-pick-go">选这个</span>
            </button>
          </li>
        </ul>
        <div v-if="nePreview" class="ne-preview">
          <img v-if="nePreview.cover" :src="nePreview.cover" alt="" />
          <div class="ne-preview-meta">
            <strong>{{ nePreview.name }}</strong>
            <span>{{ nePreview.artist }} · {{ nePreview.songs.length }} 首</span>
            <span class="hint">曲目将以网易云在线源存入草稿，发布后前台直接播放（VIP 曲目需到站点配置页扫码登录）。</span>
          </div>
          <button class="primary" @click="importNePreview">导入为草稿专辑</button>
        </div>
        <div v-if="neSourcePreview" class="ne-preview">
          <img v-if="neSourcePreview.cover" :src="neSourcePreview.cover" alt="" />
          <div class="ne-preview-meta">
            <strong>{{ neSourcePreview.name || `${SOURCE_LABELS[neSource]}歌单` }}</strong>
            <span>{{ neSourcePreview.songs.length }} 首</span>
            <span class="hint">曲目将以{{ SOURCE_LABELS[neSource] }}在线源（经 Meting-API）存入草稿，发布后前台直接播放；导入后可在音乐库里改标题。</span>
          </div>
          <button class="primary" @click="importNeSourcePreview">导入为草稿专辑</button>
        </div>
      </div>

      </div>

      <!-- Settings section -->
      <div v-else-if="tab === 'settings'" class="section-narrow">
      <div class="card">
        <template v-for="group in CONFIG_GROUPS" :key="group.title">
          <h4 class="group-title">{{ group.title }}</h4>
          <div class="admin-fields">
            <label v-for="field in configGroupFields(group.keys)" :key="field.key" :class="{ wide: field.key === 'about' }">
              {{ field.label }}<span v-if="field.hint" class="hint">（{{ field.hint }}）</span>
              <AdminSelect v-if="field.options" v-model="draft.config[field.key]" :options="field.options" block />
              <span v-else-if="field.color" class="row">
                <input v-model="draft.config[field.key]" />
                <input type="color" class="color-swatch" :value="colorValue(draft.config[field.key])" @input="onColorInput(field.key, $event)" />
              </span>
              <textarea v-else-if="field.key === 'about'" v-model="draft.config[field.key]" rows="5"></textarea>
              <input v-else v-model="draft.config[field.key]" />
            </label>
          </div>
        </template>
        <div class="admin-actions">
          <span class="spacer"></span>
          <button class="primary" :disabled="busy" @click="saveConfig">保存配置</button>
        </div>
      </div>
      </div>

      <!-- Services section -->
      <div v-else-if="tab === 'services'" class="services-grid">
      <!-- NetEase account (QR login for VIP playback) -->
      <div class="card ne-account">
        <h3 class="ne-title"><span class="dot" :class="{ on: neAccounts.length }"></span>网易云账号（音源）<span class="hint">{{ neAccounts.length }} 个</span></h3>
        <p class="hint">可添加多个账号：播放取链按列表顺序逐个尝试，某个账号播不了的曲目（VIP 等级、风控）自动换下一个；会话只存服务器，不下发浏览器。</p>
        <div v-for="(a, i) in neAccounts" :key="a.id" class="row ne-account-row">
          <img v-if="a.avatar" :src="a.avatar" alt="" class="ne-avatar" />
          <span>{{ a.nickname || a.label }}<span v-if="a.vipType" class="ne-vip">VIP</span><span v-if="!a.valid" class="chip">已失效</span></span>
          <span v-if="i === 0" class="chip">首选</span>
          <span class="spacer"></span>
          <button v-if="i !== 0" class="ghost" @click="makeNePrimary(a)">设为首选</button>
          <button class="ghost danger" @click="removeNeAccount(a)">删除</button>
        </div>
        <p v-if="!neAccounts.length" class="hint">尚未添加账号：VIP 曲目无法播放。用下方扫码或 Cookie 添加第一个账号。</p>
        <div class="row">
          <span class="hint">添加账号：</span>
          <span class="spacer"></span>
          <button class="primary" @click="startQrLogin">扫码添加</button>
        </div>
        <div v-if="neQrImg" class="ne-qr">
          <img :src="neQrImg" alt="网易云登录二维码" />
        </div>
        <p v-if="neQrHint" class="hint">{{ neQrHint }}</p>
        <div class="ne-cookie">
          <p class="hint">Cookie 添加（扫码不可用时的备用）：浏览器登录 music.163.com 后，开发者工具 → 应用/存储 → Cookie，复制 MUSIC_U 那条的完整 Cookie，或整段 Cookie 粘贴到这里。</p>
          <div class="row">
            <input v-model="neCookie" type="password" class="grow" placeholder="粘贴 Cookie（需含 MUSIC_U）" autocomplete="off" />
            <button class="primary" :disabled="!neCookie.trim()" @click="doNeCookieLogin">Cookie 添加</button>
          </div>
        </div>
      </div>

        <!-- Meting-API multi-source -->
        <div class="card ne-account">
          <h3 class="ne-title"><span class="dot" :class="{ on: metingUrl && metingHasToken }"></span>Meting-API（多音源）</h3>
          <p class="hint">对接你部署的 OpenMusic-Meting-API：QQ 音乐 / 汽水音乐 / 酷狗音乐的搜索、导入、歌词与播放都走它，各平台账号由它自己管理。Token 只存服务器、绝不下发浏览器；保存地址后需**发布一次**，前台搜索页才显示其他音源。</p>
          <div class="row">
            <input v-model="metingUrl" class="grow" placeholder="服务地址，如 https://meting.example.com" />
          </div>
          <div class="row">
            <input v-model="metingToken" class="grow" type="password" autocomplete="off" :placeholder="metingHasToken ? 'API Token 已保存（留空不改）' : 'API Token（在 Meting 后台创建）'" />
            <button class="primary" @click="saveMeting">保存</button>
            <button :disabled="metingBusy" @click="testMeting">测试连接</button>
          </div>
          <ul v-if="metingResults.length" class="meting-results">
            <li v-for="r in metingResults" :key="r.server">{{ SOURCE_LABELS[r.server] ?? r.server }}：{{ r.ok ? `可用（搜索到 ${r.count} 首）` : `失败${r.code ? `（${r.code}）` : ''}` }}</li>
          </ul>
        </div>

        <!-- Mail (Resend) for user email-code login -->
        <div class="card ne-account">
          <h3 class="ne-title"><span class="dot" :class="{ on: mailConfigured }"></span>邮件（Resend）</h3>
          <p class="hint">用户邮箱验证码登录的发送通道（ACCOUNTS.md 批 1）。API Key 只存服务器、绝不下发；未配置时前台登录弹层不显示邮箱入口。</p>
          <div class="row">
            <input v-model="mailFrom" class="grow" placeholder="发件地址，如 NeedleDrop <noreply@example.com>" />
          </div>
          <div class="row">
            <input v-model="mailApiKey" class="grow" type="password" autocomplete="off" :placeholder="mailConfigured ? 'API Key 已保存（留空不改）' : 'Resend API Key'" />
          </div>
          <div class="row">
            <input v-model="mailApiBase" class="grow" placeholder="API 地址（可选，默认 https://api.resend.com）" />
            <button class="primary" @click="saveMail">保存</button>
          </div>
        </div>

        <!-- Umami footer-stats adapter -->
        <div class="card ne-account">
          <h3 class="ne-title"><span class="dot" :class="{ on: umamiHasLogin || umamiHasKey }"></span>页脚统计（Umami 适配）</h3>
          <p class="hint">页脚的「总访客 / 今日 / 在线」从你的 Umami 读：先把上方字段里的 <b>Umami 脚本地址</b>与<b>站点 ID</b> 填好，再在这里存 Umami 的登录凭据（自建版用账号密码，Umami Cloud 用 API Key），最后把<b>统计接口地址</b>填 <code>/api/stats</code> 并发布一次。凭据只存服务器、绝不下发浏览器。</p>
          <div class="row">
            <input v-model="umamiUser" class="grow" autocomplete="off" :placeholder="umamiHasLogin ? 'Umami 账号已保存（留空不改）' : 'Umami 登录账号（自建版）'" />
          </div>
          <div class="row">
            <input v-model="umamiPass" class="grow" type="password" autocomplete="off" placeholder="Umami 登录密码" />
          </div>
          <div class="row">
            <input v-model="umamiKey" class="grow" type="password" autocomplete="off" :placeholder="umamiHasKey ? 'API Key 已保存（留空不改）' : 'API Key（Umami Cloud，可选）'" />
            <button class="primary" @click="saveUmami">保存</button>
            <button :disabled="umamiBusy" @click="testUmami">测试连接</button>
          </div>
          <p v-if="umamiResult" class="hint">{{ umamiResult }}</p>
        </div>

        <!-- GitHub OAuth login (single allowed account) -->
        <div class="card ne-account">
          <h3 class="ne-title"><span class="dot" :class="{ on: ghConfigured }"></span>GitHub 登录</h3>
          <p class="hint">除密码外，可用 GitHub 账号登录后台，只允许下面填的这一个账号。先去 GitHub → Settings → Developer settings → OAuth Apps 新建一个应用，回调地址填 <code>{{ ghCallbackUrl }}</code>，拿到 Client ID 与 Client Secret 后填到这里保存。密钥只存服务器。</p>
          <div class="row">
            <input v-model="ghClientId" class="grow" autocomplete="off" :placeholder="ghHasId ? 'Client ID 已保存（留空不改）' : 'OAuth App 的 Client ID'" />
          </div>
          <div class="row">
            <input v-model="ghClientSecret" class="grow" type="password" autocomplete="off" :placeholder="ghHasSecret ? 'Client Secret 已保存（留空不改）' : 'OAuth App 的 Client Secret'" />
          </div>
          <div class="row">
            <input v-model="ghAdminLogin" class="grow" autocomplete="off" placeholder="允许登录的 GitHub 用户名（如 cuijianzhuang）" />
            <button class="primary" @click="saveGithub">保存</button>
          </div>
        </div>
      </div>

      <!-- Publish tab -->
      <div v-else-if="tab === 'publish'" class="section-narrow">
      <div class="card">
        <div class="row">
          <input v-model="publishNote" placeholder="本次发布备注（可选）" class="grow" />
          <button class="primary" :disabled="busy" @click="doPublish">发布草稿</button>
        </div>
        <h4>历史版本</h4>
        <table class="admin-tracks versions-table">
          <thead><tr><th>版本</th><th>时间</th><th>备注</th><th></th></tr></thead>
          <tbody>
            <tr v-for="version in versions" :key="version.id">
              <td class="num">#{{ version.id }}</td>
              <td class="nowrap">{{ fmtTime(version.created_at) }}</td>
              <td>{{ version.note || '—' }}</td>
              <td class="row-end"><button class="ghost" @click="doRollback(version)">回滚到此版</button></td>
            </tr>
            <tr v-if="!versions.length"><td class="hint">暂无发布记录</td></tr>
          </tbody>
        </table>
      </div>
      </div>

      <!-- Together section: feature toggle + live room management. -->
      <div v-else-if="tab === 'together'" class="section-wide">
        <div class="card">
          <h4 style="margin-top: 0">一起听开关</h4>
          <p class="hint">关闭后前台页脚入口隐藏、开房接口拒绝新房间（已开的房间不受影响）。保存后还需发布才对前台生效。</p>
          <div class="cfg-field" style="max-width: 320px">
            <label>一起听</label>
            <AdminSelect v-model="draft.config['togetherEnabled']" :options="[{ value: 'true', label: '开启' }, { value: 'false', label: '关闭' }]" block />
          </div>
          <button class="primary" :disabled="busy" @click="saveConfig">保存配置</button>
        </div>
        <div class="card">
          <h4 style="margin-top: 0">当前房间 <button class="ghost" :disabled="busy" @click="loadTogetherRooms">刷新</button></h4>
          <div class="audit-scroll">
            <table class="admin-tracks audit-table">
              <thead><tr><th>房码</th><th>房名</th><th>房主</th><th>人数</th><th>正在播放</th><th>最近活跃</th><th></th></tr></thead>
              <tbody>
                <tr v-for="room in togetherRooms" :key="room.code">
                  <td style="font-family: ui-monospace, monospace">{{ room.code }}</td>
                  <td>{{ room.name }}</td>
                  <td>{{ room.ownerName }}</td>
                  <td>{{ room.memberCount }}</td>
                  <td>{{ room.currentTitle || '—' }}</td>
                  <td>{{ fmtRoomTime(room.lastActiveAt) }}</td>
                  <td><button class="ghost danger" :disabled="busy" @click="closeTogetherRoom(room.code)">关闭房间</button></td>
                </tr>
                <tr v-if="!togetherRooms.length"><td colspan="7" class="hint">现在没有进行中的房间</td></tr>
              </tbody>
            </table>
          </div>
          <p class="hint">关闭房间会断开房内所有连接并解散房间，操作记入审计日志。</p>
        </div>
      </div>

      <!-- Audit section -->
      <div v-else-if="tab === 'audit'" class="section-wide">
      <div class="card">
        <h4 style="margin-top: 0">审计日志</h4>
        <div class="audit-scroll">
          <table class="admin-tracks audit-table audit-log-table">
              <thead><tr><th>时间</th><th>动作</th><th>详情</th></tr></thead>
            <tbody>
              <tr v-for="entry in auditEntries.slice(0, 50)" :key="entry.id">
                <td class="nowrap">{{ fmtTime(entry.ts) }}</td>
                <td class="nowrap">{{ entry.action }}</td>
                <td class="detail">{{ entry.detail }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      </div>
      </div>
    </div>
    </template>
  </div>
</template>

<style scoped>
/* The admin keeps the site's default wood-grain backdrop (body
   BG.svg) — the shell only lays a translucent wash over it so the
   panels stay readable. */
.admin {
  position: fixed;
  inset: 0;
  overflow-y: auto;
  background: #100f0e;
  color: #ececf0;
  padding: 0;
  font-size: 14px;
  z-index: 30;
  text-align: left;
}

/* ---------- shared ---------- */
.card {
  background: #1a1712;
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 16px;
  padding: 22px;
  box-shadow: 0 18px 40px rgba(0, 0, 0, 0.4);
}
.card h4 { font-size: 13px; font-weight: 700; letter-spacing: 0.04em; color: #c9c9d1; margin: 22px 0 10px; text-transform: uppercase; }
label { display: block; margin-bottom: 13px; color: #a7a7b1; font-size: 13px; }
select {
  display: block;
  width: auto;
  max-width: 100%;
  margin-top: 6px;
  background: rgba(255, 255, 255, 0.045);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 10px;
  color: #f4f4f6;
  padding: 9px 12px;
  font: inherit;
  box-sizing: border-box;
}
input, textarea {
  display: block;
  width: 100%;
  margin-top: 6px;
  background: rgba(255, 255, 255, 0.045);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 10px;
  color: #f4f4f6;
  padding: 9px 12px;
  font: inherit;
  box-sizing: border-box;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.row input, .row select { margin-top: 0; }
.row button { white-space: nowrap; flex: none; }
.row select { flex: none; }
input:focus, textarea:focus, select:focus {
  outline: none;
  border-color: rgba(229, 45, 39, 0.65);
  box-shadow: 0 0 0 3px rgba(229, 45, 39, 0.18);
}
button {
  background: #26221f;
  color: #ececf0;
  border: 1px solid rgba(255, 255, 255, 0.13);
  border-radius: 10px;
  padding: 8px 15px;
  cursor: pointer;
  font: inherit;
  transition: background 0.15s ease, border-color 0.15s ease, transform 0.05s ease;
}
button:hover { background: #332d29; }
button:active { transform: translateY(1px); }
button.primary { background: #d42a24; border-color: #d42a24; color: #fff; font-weight: 600; box-shadow: 0 6px 16px rgba(212, 42, 36, 0.22); }
input::placeholder, textarea::placeholder { color: #6f6a63; }
button:focus-visible { outline: 2px solid rgba(229, 45, 39, 0.65); outline-offset: 1px; }
button.primary:hover { background: #e52d27; }
button.ghost { background: transparent; border-color: transparent; color: #9a9aa5; }
button.ghost:hover { background: rgba(255, 255, 255, 0.06); color: #ececf0; }
button.danger { color: #f87171; }
button.danger-outline { color: #f87171; border-color: rgba(248, 113, 113, 0.35); background: transparent; }
button:disabled { opacity: 0.5; cursor: default; }
button.block { width: 100%; }
.hint { color: #8f8a84; font-size: 12px; }
.hint.pad { padding: 6px 2px; }
.row { display: flex; gap: 8px; align-items: center; }
.row .grow, .grow { flex: 1; }
.row-end { text-align: right; }
.spacer { flex: 1; }
.banner {
  max-width: 1440px;
  margin: 14px auto 0;
  padding: 10px 14px;
  border-radius: 10px;
  font-size: 13px;
}
.banner.error { background: rgba(90, 20, 18, 0.85); border: 1px solid rgba(248, 113, 113, 0.4); color: #fca5a5; }
.banner.notice { background: rgba(18, 60, 32, 0.85); border: 1px solid rgba(74, 222, 128, 0.35); color: #86efac; }

/* ---------- auth ---------- */
.auth-wrap { max-width: 400px; margin: 8vh auto 0; padding: 0 14px 40px; }
.auth-brand { text-align: center; margin-bottom: 26px; }
.auth-brand h1 {
  font-family: 'Noto Serif SC', Georgia, serif;
  font-size: 30px;
  font-weight: 700;
  letter-spacing: 0.06em;
  margin-top: 16px;
  text-shadow: 0 2px 14px rgba(0, 0, 0, 0.6);
}
.auth-brand p { color: #cfc8c0; margin-top: 5px; font-size: 13px; letter-spacing: 0.3em; }
.auth-disc {
  width: 74px; height: 74px; margin: 0 auto;
  border-radius: 50%;
  background: repeating-radial-gradient(circle, #17171a 0 2px, #1f1f23 2px 4px);
  box-shadow: 0 14px 30px rgba(0, 0, 0, 0.55), inset 0 0 0 1px rgba(255, 255, 255, 0.08);
  display: flex; align-items: center; justify-content: center;
  animation: auth-spin 7s linear infinite;
}
.auth-disc span { width: 26px; height: 26px; border-radius: 50%; background: #e52d27; box-shadow: inset 0 0 0 3px rgba(0, 0, 0, 0.25); }
@keyframes auth-spin { to { transform: rotate(360deg); } }
.auth-card {
  background: rgba(18, 16, 15, 0.94);
  backdrop-filter: blur(10px);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 18px;
  padding: 26px 26px 22px;
  box-shadow: 0 24px 50px rgba(0, 0, 0, 0.5);
}
.auth-card h3 { font-size: 17px; font-weight: 700; margin-bottom: 6px; }
.auth-text { color: #9a9aa5; font-size: 13px; margin-bottom: 16px; line-height: 1.6; }
.auth-card label { margin-bottom: 15px; }
.auth-or { text-align: center; color: #8f8a84; font-size: 12px; margin: 14px 0 8px; }
.gh-login {
  display: block; width: 100%; text-align: center; text-decoration: none;
  background: #26221f; color: #ececf0; border: 1px solid rgba(255, 255, 255, 0.13);
  border-radius: 10px; padding: 9px 15px;
  font: inherit; font-weight: 600; cursor: pointer;
}
.gh-login:hover { background: #332d29; }
.gh-login:disabled { opacity: 0.6; cursor: default; }
.auth-submit { width: 100%; padding: 11px; font-size: 15px; border-radius: 12px; margin-top: 2px; }
.auth-loading { text-align: center; color: #9a9aa5; padding: 30px; }
.auth-wrap .banner { margin-bottom: 12px; }

/* ---------- console shell ---------- */
.brand { display: flex; align-items: center; gap: 11px; }
.brand-disc {
  width: 34px; height: 34px; border-radius: 50%; flex: none;
  background: repeating-radial-gradient(circle, #17171a 0 2px, #222228 2px 3px);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1);
  display: flex; align-items: center; justify-content: center;
}
.brand-disc span { width: 12px; height: 12px; border-radius: 50%; background: #e52d27; }
.admin-nav h2 { font-family: 'Noto Serif SC', Georgia, serif; font-size: 19px; font-weight: 700; letter-spacing: 0.04em; }
.admin-nav h2 span { font-family: inherit; font-size: 12px; color: #b8b2aa; letter-spacing: 0.2em; margin-left: 4px; }
@media (max-width: 700px) {
  /* Fixed chrome proportions on phones: the topbar never wraps or
     grows when the publish chip appears or its count changes, and
     section titles ellipsize instead of pushing the row taller. */
  .admin-topbar { flex-wrap: nowrap; height: 52px; padding: 0; margin-bottom: 14px; }
  .admin-topbar .section-title { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .admin-topbar .pub-chip, .admin-topbar .primary { flex: none; }

  /* Cards breathe less: 22px padding wastes a phone's width, and
     the editor head's bleed must follow the card padding. */
  .card { padding: 16px; }
  .editor-head {
    margin: -16px -16px 14px; padding: 14px 16px 10px; top: -16px;
    flex-wrap: wrap; row-gap: 10px;
  }
  .editor-head h3 { font-size: 16px; }
  /* Save / Delete become a full-width row of their own instead of
     being squeezed past the right edge next to the cover. */
  .editor-actions { margin-left: 0; width: 100%; }
  .editor-actions button { flex: 1; padding: 9px 0; }

  /* Track rows: the 4-column table cannot fit a phone, so each row
     becomes a small grid — number and actions on the sides, title
     over file path. (Scoped to the editor: the publish tab's
     tables keep their own layout below.) */
  .admin-editor .admin-tracks thead { display: none; }
  .admin-editor .admin-tracks tbody tr {
    display: grid;
    grid-template-columns: 22px minmax(0, 1fr) auto;
    grid-template-areas: 'num title actions' 'num file actions';
    column-gap: 8px; row-gap: 5px;
    padding: 8px 0;
    border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  }
  .admin-editor .admin-tracks td { padding: 0; border-bottom: none; }
  .admin-editor .admin-tracks td.num { grid-area: num; padding-top: 8px; }
  .admin-editor .admin-tracks td:nth-child(2) { grid-area: title; }
  .admin-editor .admin-tracks td:nth-child(3) { grid-area: file; }
  .admin-editor .admin-tracks td.track-actions { grid-area: actions; width: auto; align-self: center; }
  .track-actions .ghost { padding: 6px 8px; }

  /* Audit log on phones: the old fixed 102px/94px columns were
     narrower than the strings they held ("2026-12-03 10:42:16",
     "together.room_create"), so cell text overflowed and printed
     over the next column. Stack each entry instead: muted time,
     semibold action, detail below — nothing can collide. */
  .audit-log-table { font-size: 12.5px; }
  .audit-log-table thead { display: none; }
  .audit-log-table, .audit-log-table tbody, .audit-log-table tr, .audit-log-table td { display: block; width: auto; }
  .audit-log-table tr { padding: 7px 2px; border-bottom: 1px solid rgba(255, 255, 255, 0.06); }
  .audit-log-table td { padding: 1px 4px; border-bottom: none; overflow-wrap: anywhere; }
  .audit-log-table td:nth-child(1) { color: #8b8b95; font-size: 11px; }
  .audit-log-table td:nth-child(2) { font-weight: 600; }
  /* The together-rooms table keeps its columns and scrolls sideways. */
  .audit-scroll .audit-table:not(.audit-log-table) { min-width: 620px; }
  .audit-table td, .audit-table th { padding: 5px 4px; }

  /* Versions table: fixed layout with a protected action column, so
     the rollback button keeps its full label instead of being
     squeezed into a vertical strip. */
  .versions-table { table-layout: fixed; }
  .versions-table th:nth-child(1), .versions-table td:nth-child(1) { width: 42px; }
  .versions-table th:nth-child(2), .versions-table td:nth-child(2) { width: 33%; }
  .versions-table th:nth-child(4), .versions-table td:nth-child(4) { width: 100px; }
  .versions-table td { overflow-wrap: anywhere; }
  .versions-table td.nowrap { white-space: normal; }
  .versions-table .row-end .ghost { white-space: nowrap; padding: 6px 9px; }

  /* Track inputs stretch to the column instead of sitting at
     their intrinsic ~170px. */
  .admin-editor .admin-tracks td:nth-child(2) input { width: 100%; box-sizing: border-box; }
  .admin-editor .admin-tracks td .row input { flex: 1; min-width: 0; }
}

/* ---------- console shell: left nav + main column ---------- */
.admin-shell { display: grid; grid-template-columns: 214px minmax(0, 1fr); height: 100%; }
.admin-nav {
  background: #14110d;
  border-right: 1px solid rgba(255, 255, 255, 0.07);
  padding: 20px 14px;
  display: flex; flex-direction: column; gap: 18px;
}
.nav-list { display: flex; flex-direction: column; gap: 4px; }
.nav-list button {
  text-align: left; border: none; background: transparent; cursor: pointer;
  color: #b6b0a8; padding: 9px 12px; border-radius: 10px; font-size: 13.5px;
}
.nav-list button:hover { background: rgba(255, 255, 255, 0.05); color: #ece7df; }
.nav-list button.active { background: rgba(229, 45, 39, 0.13); color: #fff; font-weight: 600; box-shadow: inset 2px 0 0 #e52d27; }
.nav-front { margin-top: auto; align-self: flex-start; text-decoration: none; }
.nav-logout { align-self: flex-start; }
.admin-main { min-width: 0; overflow-y: auto; padding: 0 26px 34px; display: flex; flex-direction: column; }
.admin-topbar {
  position: sticky; top: 0; z-index: 6;
  display: flex; align-items: center; gap: 12px;
  padding: 14px 0 12px; margin-bottom: 18px;
  background: #100f0e; border-bottom: 1px solid rgba(255, 255, 255, 0.07);
}
.section-title { font-size: 17px; font-weight: 700; }
.pub-chip { font-size: 12px; border-radius: 999px; padding: 4px 11px; border: 1px solid rgba(255, 255, 255, 0.12); color: #b6b0a8; white-space: nowrap; }
.pub-chip.dirty { color: #ffb454; border-color: rgba(255, 180, 84, 0.45); background: rgba(255, 180, 84, 0.08); }
.pub-chip.clean { color: #7bc47f; border-color: rgba(123, 196, 127, 0.35); background: rgba(123, 196, 127, 0.07); }
.section-narrow { max-width: 880px; width: 100%; margin: 0 auto; }
.section-wide { max-width: 1100px; width: 100%; margin: 0 auto; }
.services-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; align-items: start; max-width: 1100px; margin: 0 auto; width: 100%; }
.editor-h4 { font-size: 13px; font-weight: 700; letter-spacing: 0.04em; color: #c9c9d1; margin: 2px 0 10px; text-transform: uppercase; }
.admin-tracks tbody tr.dragging { opacity: 0.4; }
.admin > .card { max-width: 1440px; margin: 0 auto; box-sizing: border-box; }

/* ---------- library ---------- */
/* The library tab owns the viewport below the header: the tab is
   a fixed-height column, the import card collapses into it, and
   the sidebar / editor scroll independently instead of dragging
   the whole console page along. */
.library-tab {
  flex: 1;
  min-height: 0;
  width: 100%;
  display: flex;
  flex-direction: column;
}
.admin-library { flex: 1; min-height: 0; display: grid; grid-template-columns: 300px minmax(0, 1fr); gap: 16px; align-items: stretch; }
.admin-albums {
  overflow-y: auto;
  display: flex; flex-direction: column; gap: 7px; padding: 14px;
  min-height: 0;
}
.albums-tools input { margin-top: 0; }
.sync-all { padding: 6px 10px; font-size: 13px; }
.import-toggle { padding: 4px 10px; font-size: 13px; }
@media (max-width: 860px) {
  .admin-shell { grid-template-columns: minmax(0, 1fr); height: auto; }
  .admin-nav { flex-direction: row; flex-wrap: wrap; align-items: center; padding: 12px 14px; gap: 10px; border-right: none; border-bottom: 1px solid rgba(255, 255, 255, 0.07); min-width: 0; }
  .nav-list { flex-direction: row; overflow-x: auto; order: 3; width: 100%; min-width: 0; padding-bottom: 2px; }
  .nav-list button { white-space: nowrap; height: 36px; display: inline-flex; align-items: center; }
  .nav-front { margin: 0 0 0 auto; }
  .nav-logout { margin: 0; }
  .admin-main { overflow: visible; padding: 0 14px 26px; min-width: 0; }
  .library-tab { height: auto; flex: none; }
  .admin-library { grid-template-columns: 1fr; }
  .admin-albums { max-height: 46svh; }
  .admin-editor { overflow: visible; }
}
.admin-album-item {
  display: flex; gap: 11px; align-items: center; text-align: left;
  background: transparent; border: 1px solid transparent; padding: 8px; border-radius: 12px;
}
.admin-album-item:hover { background: rgba(255, 255, 255, 0.045); }
.admin-album-item.active { border-color: rgba(229, 45, 39, 0.5); background: rgba(229, 45, 39, 0.09); }
.admin-album-item.dragging { opacity: 0.35; }
.admin-album-item.drag-over { box-shadow: inset 0 2px 0 #e52d27; }
.drag-grip { cursor: grab; color: #6f6a61; font-size: 13px; flex: none; padding: 0 1px; }
.drag-grip:active { cursor: grabbing; }
.admin-album-item img { width: 42px; height: 42px; object-fit: cover; border-radius: 8px; flex: none; box-shadow: 0 4px 10px rgba(0, 0, 0, 0.4); }
.album-meta { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.admin-album-item small { display: block; color: #8f8a84; margin-top: 2px; }
.admin-editor { min-width: 0; min-height: 0; overflow-y: auto; }
/* The editor head doubles as the action toolbar: it bleeds to the
   card edges and sticks while the form / tracks scroll under it,
   so 保存 / 删除 are always one click away. */
.editor-head {
  position: sticky;
  top: -22px;
  z-index: 3;
  display: flex; gap: 14px; align-items: center;
  margin: -22px -22px 18px;
  padding: 16px 22px 12px;
  background: rgba(18, 16, 15, 0.97);
  border-bottom: 1px solid rgba(255, 255, 255, 0.07);
  border-radius: 16px 16px 0 0;
}
.editor-actions { margin-left: auto; display: flex; gap: 8px; flex: none; align-items: center; }
.editor-cover { width: 56px; height: 56px; object-fit: cover; border-radius: 10px; box-shadow: 0 8px 18px rgba(0, 0, 0, 0.45); }
.editor-head h3 { font-size: 17px; font-weight: 700; }
.admin-fields { display: grid; grid-template-columns: 1fr 1fr; gap: 0 16px; }
.admin-fields .wide { grid-column: 1 / -1; }
label.upload {
  flex: none; margin: 6px 0 0; background: #26221f; border: 1px solid rgba(255, 255, 255, 0.13);
  border-radius: 10px; padding: 9px 13px; cursor: pointer; color: #ececf0; font-size: 13px;
}
label.upload:hover { background: #332d29; }
/* The file input lives inside its label button; the generic input rule
   above would otherwise un-hide it and render the native control. */
.admin input[type='file'] { display: none; }
.admin-tracks { width: 100%; border-collapse: collapse; }
.admin-tracks td, .admin-tracks th { padding: 6px; border-bottom: 1px solid rgba(255, 255, 255, 0.06); text-align: left; vertical-align: middle; }
.admin-tracks th { color: #8b8b95; font-size: 12px; font-weight: 600; }
.admin-tracks tbody tr:hover { background: rgba(255, 255, 255, 0.03); }
.admin-tracks input { margin-top: 0; }
.admin-tracks .num { color: #8f8a84; width: 34px; }
.track-actions { white-space: nowrap; width: 118px; text-align: right; }
.admin-actions { display: flex; gap: 8px; margin-top: 18px; align-items: center; }

/* ---------- netease ---------- */
.ne-import { max-width: 1440px; margin: 0 auto 16px; box-sizing: border-box; }
.ne-picks { list-style: none; margin: 12px 0 0; padding: 0; display: flex; flex-direction: column; gap: 6px; max-height: 342px; overflow-y: auto; }
.ne-pick {
  display: flex; align-items: center; gap: 12px; width: 100%; text-align: left;
  background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.07);
  border-radius: 12px; padding: 8px 12px 8px 8px; cursor: pointer; color: inherit;
}
.ne-pick:hover { background: rgba(255, 255, 255, 0.07); }
.ne-pick img { width: 44px; height: 44px; border-radius: 8px; object-fit: cover; flex: none; }
.ne-pick-meta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.ne-pick-meta strong { font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ne-pick-meta span { color: #8f8a84; font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ne-pick-go { color: #e52d27; font-size: 13px; font-weight: 600; flex: none; }
.ne-title { margin: 0 0 10px; font-size: 15px; }
.ne-preview { display: flex; gap: 12px; align-items: center; margin-top: 12px; }
.ne-preview img { width: 56px; height: 56px; border-radius: 8px; object-fit: cover; }
.ne-preview-meta { flex: 1; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.ne-account { margin-top: 0; }
.ne-avatar { width: 34px; height: 34px; border-radius: 50%; }
.meting-results { margin: 8px 0 0; padding-left: 18px; color: #b8b2a7; font-size: 13px; line-height: 1.7; }
.ne-vip { margin-left: 8px; background: #e52d27; color: #fff; font-size: 11px; font-weight: 700; border-radius: 4px; padding: 1px 6px; }
.ne-qr { margin-top: 12px; }
.ne-qr img { width: 216px; height: 216px; border-radius: 12px; }
.ne-cookie { margin-top: 14px; border-top: 1px solid rgba(255, 255, 255, 0.07); padding-top: 12px; }
.ne-cookie .row { margin-top: 8px; }
.ne-cookie input { margin-top: 0; }

/* ---------- publish tab tables ---------- */
.nowrap { white-space: nowrap; }
.audit-scroll { max-height: 560px; overflow-y: auto; overflow-x: auto; }
.audit-table { table-layout: fixed; }
.audit-table th:nth-child(1), .audit-table td:nth-child(1) { width: 150px; }
.audit-table th:nth-child(2), .audit-table td:nth-child(2) { width: 132px; }
.audit-table td.detail { word-break: break-all; color: #b8b2aa; }
.audit-table thead th {
  position: sticky; top: 0; z-index: 1;
  background: rgba(18, 16, 15, 0.97); text-align: left;
}

/* ---------- polish ---------- */
.group-title {
  font-size: 13px; font-weight: 700; letter-spacing: 0.08em; color: #e8e2d9;
  margin: 20px 0 12px; padding-left: 9px; border-left: 3px solid #d42a24;
}
.group-title:first-child { margin-top: 0; }
.albums-head {
  display: flex; justify-content: space-between; align-items: baseline;
  font-size: 13px; font-weight: 700; letter-spacing: 0.08em; color: #e8e2d9;
  padding: 0 2px 2px;
}
.chip-row { display: flex; gap: 6px; margin-top: 7px; }
.chip {
  font-size: 11px; color: #b8b2aa; background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.09); border-radius: 999px; padding: 2px 9px;
  max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.dot {
  display: inline-block; width: 8px; height: 8px; border-radius: 50%;
  background: #6f6a63; margin-right: 8px; vertical-align: 1px;
}
.dot.on { background: #4ade80; box-shadow: 0 0 8px rgba(74, 222, 128, 0.7); }
.ne-head { margin-bottom: 12px; }
.ne-head .ne-title { margin: 0; }
.ne-qr img { background: #fff; padding: 10px; box-sizing: border-box; }
.editor-cover { width: 72px; height: 72px; }
.admin-album-item img { width: 46px; height: 46px; }
.admin-tracks td, .admin-tracks th { padding-top: 5px; padding-bottom: 5px; }
.auth-card { border-top: 2px solid rgba(229, 45, 39, 0.55); }
.admin::-webkit-scrollbar, .admin-albums::-webkit-scrollbar { width: 10px; }
.admin::-webkit-scrollbar-thumb, .admin-albums::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.14); border-radius: 8px; border: 2px solid transparent; background-clip: content-box;
}
.admin::-webkit-scrollbar-track, .admin-albums::-webkit-scrollbar-track { background: transparent; }

@media (max-width: 980px) {
  .services-grid { grid-template-columns: 1fr; }
}
@media (max-width: 760px) {
  .admin-library { grid-template-columns: 1fr; }
  .admin-albums { position: static; max-height: 44svh; width: 100%; box-sizing: border-box; }
  .admin-fields { grid-template-columns: 1fr; }
  .admin-head { justify-content: center; }
}
.album-meta { white-space: normal; }
.album-line1 { display: block; font-weight: 600; color: #ece7df; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.album-line2 { display: block; color: #b6b0a8; font-size: 12.5px; margin-top: 1px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chip-btn { margin-left: 8px; padding: 1px 10px; font-size: 12px; }
.mini-chip { display: inline-block; margin-left: 7px; padding: 0 6px; border: 1px solid rgba(255, 255, 255, 0.16); border-radius: 999px; font-size: 10.5px; line-height: 16px; color: #cfc9c0; vertical-align: 1px; }
.color-swatch { flex: none; width: 42px; height: 38px; padding: 2px; margin-top: 6px; background: #26221f; border: 1px solid rgba(255, 255, 255, 0.13); border-radius: 10px; cursor: pointer; }
</style>
