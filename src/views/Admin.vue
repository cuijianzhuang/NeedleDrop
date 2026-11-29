<script setup lang="ts">
// Admin console (ADMIN.md A3): setup / login, then three tabs —
// library (albums + tracks in D1), site config, publish & rollback.
// Everything talks to the needledrop-api Worker; the public site never
// depends on any of this.
import { computed, onMounted, ref } from 'vue'
import { adminApi, type AuditEntry, type Draft, type DraftAlbum, type PublishVersion } from '../services/adminApi'
import { getSiteConfig, resolveMediaUrl } from '../config/site'

type Phase = 'loading' | 'unconfigured' | 'setup' | 'login' | 'ready'
type Tab = 'library' | 'config' | 'publish'

const phase = ref<Phase>('loading')
const tab = ref<Tab>('library')
const error = ref('')
const notice = ref('')

// setup / login forms
const setupToken = ref('')
const newPassword = ref('')
const totpSecret = ref('')
const otpauthUrl = ref('')
const password = ref('')
const totp = ref('')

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

const CONFIG_FIELDS: { key: string; label: string; hint?: string }[] = [
  { key: 'title', label: '站名' },
  { key: 'subtitle', label: '副标题' },
  { key: 'description', label: '简介' },
  { key: 'authorName', label: '作者名' },
  { key: 'authorUrl', label: '作者链接' },
  { key: 'baseUrl', label: '站点地址' },
  { key: 'mediaBaseUrl', label: '媒体基址', hint: '封面与音频的根地址，如 /records 或 R2 公开域名' },
  { key: 'playerSkin', label: '播放器皮肤', hint: 'vinyl 或 ipod' },
  { key: 'wheelColor', label: 'iPod 滚轮色', hint: '如 #e52d27，留空为石墨灰' },
  { key: 'statsApiUrl', label: '统计接口地址' },
  { key: 'umamiSrc', label: 'Umami 脚本地址' },
  { key: 'umamiWebsiteId', label: 'Umami 站点 ID' },
  { key: 'about', label: 'About 文案' },
]

function coverPreview(album: DraftAlbum): string {
  if (!album.cover_key) return ''
  if (/^(https?:)?\/\//i.test(album.cover_key) || album.cover_key.startsWith('/')) return album.cover_key
  return resolveMediaUrl(`\${R2_PUBLIC_URL}/${album.folder}/${album.cover_key}`, getSiteConfig().mediaBaseUrl)
}

async function run<T>(fn: () => Promise<T>, okMessage = ''): Promise<T | null> {
  error.value = ''
  busy.value = true
  try {
    const result = await fn()
    if (okMessage) notice.value = okMessage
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
  if (!status.setupDone) phase.value = 'setup'
  else if (!status.authed) phase.value = 'login'
  else {
    phase.value = 'ready'
    await loadAll()
  }
}

async function loadAll() {
  const data = await run(() => adminApi.draft())
  if (data) {
    draft.value = data
    if (!selectedId.value && data.albums.length) selectedId.value = data.albums[0].id
  }
  const v = await run(() => adminApi.versions())
  if (v) versions.value = v.versions
  const a = await run(() => adminApi.audit())
  if (a) auditEntries.value = a.entries
}

async function doSetup() {
  const result = await run(() => adminApi.setup(setupToken.value.trim(), newPassword.value))
  if (result) {
    totpSecret.value = result.totpSecret
    otpauthUrl.value = result.otpauthUrl
    notice.value = '密码已设置。先把下面的 TOTP 密钥存入验证器 App，再去登录。'
    phase.value = 'login'
  }
}

async function doLogin() {
  const result = await run(() => adminApi.login(password.value, totp.value.trim()))
  if (result) {
    phase.value = 'ready'
    await loadAll()
  }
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
  if (!confirm(`回滚到版本 #${version.id}（${version.created_at}）？`)) return
  const result = await run(() => adminApi.rollback(version.id), `已回滚到 #${version.id}`)
  if (result) await loadAll()
}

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
    <header class="admin-head">
      <h2>NeedleDrop 后台</h2>
      <button v-if="phase === 'ready'" class="ghost" @click="doLogout">退出登录</button>
    </header>

    <p v-if="error" class="admin-error">{{ error }}</p>
    <p v-if="notice" class="admin-notice">{{ notice }}</p>

    <div v-if="phase === 'loading'" class="admin-card">加载中…</div>

    <div v-else-if="phase === 'unconfigured'" class="admin-card">
      <p>后台接口不可达：本站部署可能未包含 functions/（Pages Functions），或接口暂时异常。</p>
    </div>

    <form v-else-if="phase === 'setup'" class="admin-card" @submit.prevent="doSetup">
      <h3>首次初始化</h3>
      <label>初始化令牌<input v-model="setupToken" autocomplete="off" required /></label>
      <label>管理员密码（至少 10 位）<input v-model="newPassword" type="password" autocomplete="new-password" required minlength="10" /></label>
      <button type="submit" :disabled="busy">设置密码并生成 TOTP</button>
    </form>

    <form v-else-if="phase === 'login'" class="admin-card" @submit.prevent="doLogin">
      <h3>管理员登录</h3>
      <div v-if="totpSecret" class="admin-totp">
        <p>TOTP 密钥（只显示这一次，存入验证器 App）：</p>
        <code>{{ totpSecret }}</code>
        <p class="hint">{{ otpauthUrl }}</p>
      </div>
      <label>密码<input v-model="password" type="password" autocomplete="current-password" required /></label>
      <label>验证码（TOTP 6 位）<input v-model="totp" inputmode="numeric" autocomplete="one-time-code" required pattern="[0-9]{6}" /></label>
      <button type="submit" :disabled="busy">登录</button>
    </form>

    <template v-else-if="phase === 'ready' && draft">
      <nav class="admin-tabs">
        <button :class="{ active: tab === 'library' }" @click="tab = 'library'">音乐列表</button>
        <button :class="{ active: tab === 'config' }" @click="tab = 'config'">站点配置</button>
        <button :class="{ active: tab === 'publish' }" @click="tab = 'publish'">发布</button>
      </nav>

      <!-- Library tab -->
      <div v-if="tab === 'library'" class="admin-library">
        <aside class="admin-albums">
          <button class="primary" @click="newAlbum">+ 新建专辑</button>
          <button
            v-for="album in draft.albums"
            :key="album.id"
            class="admin-album-item"
            :class="{ active: album.id === selectedId }"
            @click="selectedId = album.id"
          >
            <img v-if="coverPreview(album)" :src="coverPreview(album)" alt="" />
            <span>{{ album.artist }} · {{ album.title }}<small>{{ album.tracks.length }} 首</small></span>
          </button>
        </aside>

        <section v-if="selected" class="admin-editor">
          <div class="admin-fields">
            <label>艺人<input v-model="selected.artist" /></label>
            <label>标题<input v-model="selected.title" /></label>
            <label>年份<input v-model="selected.year" /></label>
            <label>流派<input v-model="selected.genre" /></label>
            <label>文件夹<input v-model="selected.folder" /></label>
            <label>排序<input v-model.number="selected.sort" type="number" /></label>
            <label class="wide">封面（文件名或 URL）
              <span class="row">
                <input v-model="selected.cover_key" />
                <label class="upload">上传<input type="file" accept="image/*" hidden @change="onCoverUpload" /></label>
              </span>
            </label>
          </div>

          <h4>曲目</h4>
          <table class="admin-tracks">
            <thead><tr><th>#</th><th>标题</th><th>文件（名或 URL）</th><th></th></tr></thead>
            <tbody>
              <tr v-for="(track, index) in selected.tracks" :key="track.id">
                <td>{{ index + 1 }}</td>
                <td><input v-model="track.title" /></td>
                <td>
                  <span class="row">
                    <input v-model="track.file_key" />
                    <label class="upload">上传<input type="file" accept="audio/*" hidden @change="(e) => onTrackUpload(e, index)" /></label>
                  </span>
                </td>
                <td class="track-actions">
                  <button class="ghost" @click="moveTrack(index, -1)">↑</button>
                  <button class="ghost" @click="moveTrack(index, 1)">↓</button>
                  <button class="ghost danger" @click="selected.tracks.splice(index, 1)">删</button>
                </td>
              </tr>
            </tbody>
          </table>
          <div class="admin-actions">
            <button @click="addTrack">+ 加曲目</button>
            <button class="primary" :disabled="busy" @click="saveAlbum">保存专辑</button>
            <button class="danger-outline" @click="removeAlbum">删除专辑</button>
          </div>
          <p class="hint">保存只写草稿；到「发布」页签发布后前台才更新。</p>
        </section>
      </div>

      <!-- Config tab -->
      <div v-else-if="tab === 'config'" class="admin-card">
        <div class="admin-fields">
          <label v-for="field in CONFIG_FIELDS" :key="field.key" class="wide">
            {{ field.label }}<span v-if="field.hint" class="hint">（{{ field.hint }}）</span>
            <textarea v-if="field.key === 'about'" v-model="draft.config[field.key]" rows="5"></textarea>
            <input v-else v-model="draft.config[field.key]" />
          </label>
        </div>
        <div class="admin-actions">
          <button class="primary" :disabled="busy" @click="saveConfig">保存配置</button>
        </div>
      </div>

      <!-- Publish tab -->
      <div v-else-if="tab === 'publish'" class="admin-card">
        <div class="row">
          <input v-model="publishNote" placeholder="本次发布备注（可选）" class="grow" />
          <button class="primary" :disabled="busy" @click="doPublish">发布草稿</button>
        </div>
        <h4>历史版本</h4>
        <table class="admin-tracks">
          <tbody>
            <tr v-for="version in versions" :key="version.id">
              <td>#{{ version.id }}</td>
              <td>{{ version.created_at }}</td>
              <td>{{ version.note }}</td>
              <td><button class="ghost" @click="doRollback(version)">回滚到此版</button></td>
            </tr>
            <tr v-if="!versions.length"><td>暂无发布记录</td></tr>
          </tbody>
        </table>
        <h4>审计日志（最近）</h4>
        <table class="admin-tracks">
          <tbody>
            <tr v-for="entry in auditEntries.slice(0, 20)" :key="entry.id">
              <td>{{ entry.ts }}</td>
              <td>{{ entry.action }}</td>
              <td>{{ entry.detail }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>

<style scoped>
.admin {
  position: fixed;
  inset: 0;
  overflow-y: auto;
  background: #0b0b0d;
  color: #e8e8ea;
  padding: 20px clamp(14px, 4vw, 44px) 60px;
  font-size: 14px;
  z-index: 30;
}
.admin-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  max-width: 1100px;
  margin: 0 auto 14px;
}
.admin-head h2 { font-size: 20px; font-weight: 700; }
.admin-card {
  max-width: 1100px;
  margin: 0 auto;
  background: #16161a;
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 12px;
  padding: 20px;
}
form.admin-card { max-width: 430px; margin-top: 8vh; }
.admin-card h3 { font-size: 16px; font-weight: 700; margin-bottom: 14px; }
.admin-card h4 { font-size: 14px; font-weight: 700; margin: 20px 0 8px; }
label { display: block; margin-bottom: 12px; color: #b9b9c0; }
input, textarea {
  display: block;
  width: 100%;
  margin-top: 5px;
  background: #0e0e11;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 8px;
  color: #f2f2f4;
  padding: 8px 10px;
  font: inherit;
}
button {
  background: #26262c;
  color: #e8e8ea;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  padding: 8px 14px;
  cursor: pointer;
  font: inherit;
}
button.primary { background: #0e7490; border-color: #0e7490; color: #fff; }
button.ghost { background: transparent; border-color: transparent; color: #9a9aa2; }
button.danger { color: #f87171; }
button.danger-outline { color: #f87171; border-color: rgba(248, 113, 113, 0.4); }
button:disabled { opacity: 0.5; cursor: default; }
.admin-error { max-width: 1100px; margin: 0 auto 10px; color: #f87171; }
.admin-notice { max-width: 1100px; margin: 0 auto 10px; color: #4ade80; }
.admin-totp { background: #0e0e11; border-radius: 8px; padding: 12px; margin-bottom: 14px; word-break: break-all; }
.admin-totp code { font-size: 16px; color: #fbbf24; }
.hint { color: #77777f; font-size: 12px; }
.admin-tabs { max-width: 1100px; margin: 0 auto 14px; display: flex; gap: 8px; }
.admin-tabs button.active { background: #0e7490; border-color: #0e7490; color: #fff; }
.admin-library { max-width: 1100px; margin: 0 auto; display: flex; gap: 16px; align-items: flex-start; }
.admin-albums { width: 250px; flex: none; display: flex; flex-direction: column; gap: 6px; }
.admin-album-item {
  display: flex; gap: 10px; align-items: center; text-align: left;
  background: #16161a; padding: 8px;
}
.admin-album-item.active { border-color: #0e7490; background: #1b2a30; }
.admin-album-item img { width: 38px; height: 38px; object-fit: cover; border-radius: 5px; flex: none; }
.admin-album-item small { display: block; color: #77777f; }
.admin-editor { flex: 1; background: #16161a; border: 1px solid rgba(255, 255, 255, 0.09); border-radius: 12px; padding: 20px; min-width: 0; }
.admin-fields { display: grid; grid-template-columns: 1fr 1fr; gap: 0 16px; }
.admin-fields .wide { grid-column: 1 / -1; }
.row { display: flex; gap: 8px; align-items: center; }
.row .grow, .grow { flex: 1; }
label.upload {
  flex: none; margin: 5px 0 0; background: #26262c; border: 1px solid rgba(255,255,255,0.12);
  border-radius: 8px; padding: 8px 12px; cursor: pointer; color: #e8e8ea;
}
/* The file input lives inside its label button; the generic input rule
   above would otherwise un-hide it and render the native control. */
.admin input[type='file'] { display: none; }
.admin-tracks { width: 100%; border-collapse: collapse; }
.admin-tracks td, .admin-tracks th { padding: 5px 6px; border-bottom: 1px solid rgba(255,255,255,0.06); text-align: left; vertical-align: middle; }
.admin-tracks input { margin-top: 0; }
.track-actions { white-space: nowrap; width: 130px; }
.admin-actions { display: flex; gap: 8px; margin-top: 16px; }
@media (max-width: 760px) {
  .admin-library { flex-direction: column; }
  .admin-albums { width: 100%; }
  .admin-fields { grid-template-columns: 1fr; }
}
</style>
