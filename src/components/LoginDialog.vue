<script setup lang="ts">
// User login (ACCOUNTS.md batch 1): a "choose how to log in" sheet in
// the reference's shape — one row per method. Batch 1 wires the email
// code method; GitHub joins in batch 2 (the methods endpoint gates
// which rows render). When logged in, the same sheet is the account
// card: rename, bound providers, log out.
import { computed, onUnmounted, ref, watch } from 'vue'
import { useUserStore } from '../store/userStore'

const userStore = useUserStore()

type Step = 'methods' | 'email' | 'code'
const step = ref<Step>('methods')
const email = ref('')
const code = ref('')
const busy = ref(false)
const errorText = ref('')
const emailAvailable = ref(false)
const resendIn = ref(0)
let resendTimer: ReturnType<typeof setInterval> | null = null

const nameDraft = ref('')

watch(
  () => userStore.loginOpen,
  async (open) => {
    if (!open) return
    step.value = 'methods'
    errorText.value = ''
    code.value = ''
    nameDraft.value = userStore.user?.displayName ?? ''
    if (!userStore.user) {
      try {
        const res = await fetch('/api/auth/methods')
        const data = (await res.json()) as { email?: boolean }
        emailAvailable.value = !!data.email
      } catch {
        emailAvailable.value = false
      }
    }
  },
)

function startResendCountdown(): void {
  resendIn.value = 60
  if (resendTimer) clearInterval(resendTimer)
  resendTimer = setInterval(() => {
    resendIn.value -= 1
    if (resendIn.value <= 0 && resendTimer) clearInterval(resendTimer)
  }, 1000)
}
onUnmounted(() => {
  if (resendTimer) clearInterval(resendTimer)
})

const ERROR_TEXT: Record<string, string> = {
  invalid_email: '邮箱格式不对',
  rate_limited: '发送太频繁，稍等一分钟再试',
  mail_not_configured: '邮箱登录尚未配置',
  mail_send_failed: '邮件发送失败，稍后再试',
  code_invalid: '验证码不对或已失效',
  code_expired: '验证码已过期，重新发送一个吧',
  too_many_attempts: '试错次数太多，重新发送一个吧',
}

async function sendCode(): Promise<void> {
  if (busy.value) return
  busy.value = true
  errorText.value = ''
  try {
    const res = await fetch('/api/auth/email/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.value.trim() }),
    })
    const data = (await res.json().catch(() => ({}))) as { error?: string }
    if (!res.ok) throw new Error(data.error || 'failed')
    step.value = 'code'
    startResendCountdown()
  } catch (e) {
    errorText.value = ERROR_TEXT[e instanceof Error ? e.message : ''] ?? '发送失败，稍后再试'
  } finally {
    busy.value = false
  }
}

async function verifyCode(): Promise<void> {
  if (busy.value) return
  busy.value = true
  errorText.value = ''
  try {
    const res = await fetch('/api/auth/email/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.value.trim(), code: code.value.trim() }),
    })
    const data = (await res.json().catch(() => ({}))) as {
      error?: string
      user?: { id: string; displayName: string; providers: string[] }
    }
    if (!res.ok || !data.user) throw new Error(data.error || 'failed')
    userStore.setUser(data.user)
    nameDraft.value = data.user.displayName
  } catch (e) {
    errorText.value = ERROR_TEXT[e instanceof Error ? e.message : ''] ?? '验证失败，稍后再试'
  } finally {
    busy.value = false
  }
}

async function saveName(): Promise<void> {
  if (busy.value || !nameDraft.value.trim()) return
  busy.value = true
  errorText.value = ''
  try {
    await userStore.rename(nameDraft.value.trim())
  } catch (e) {
    errorText.value = e instanceof Error ? e.message : '改名失败'
  } finally {
    busy.value = false
  }
}

async function doLogout(): Promise<void> {
  await userStore.logout()
  userStore.closeLogin()
}

const providerLabel = computed(
  () => (p: string) => (p === 'email' ? '邮箱' : p === 'github' ? 'GitHub' : p),
)
</script>

<template>
  <Teleport to="body">
    <div v-if="userStore.loginOpen" class="login-layer" @click.self="userStore.closeLogin()">
      <section class="login-card">
        <header class="login-head">
          <button v-if="!userStore.user && step !== 'methods'" class="login-back" @click="step = 'methods'">‹</button>
          <div class="login-titles">
            <h3>{{ userStore.user ? '我的账户' : '选择登录方式' }}</h3>
            <p>登录后，收藏与身份随账号同步</p>
          </div>
          <button class="login-close" aria-label="关闭" @click="userStore.closeLogin()">×</button>
        </header>

        <!-- logged-in account view -->
        <template v-if="userStore.user">
          <div class="login-me">
            <span class="login-avatar">{{ userStore.user.displayName.slice(0, 1) }}</span>
            <div class="login-name-row">
              <input v-model="nameDraft" maxlength="24" aria-label="昵称" />
              <button :disabled="busy || nameDraft.trim() === userStore.user.displayName" @click="saveName">保存</button>
            </div>
          </div>
          <p class="login-bound">
            已绑定：{{ userStore.user.providers.map((p) => providerLabel(p)).join('、') }}
          </p>
          <p v-if="errorText" class="login-error">{{ errorText }}</p>
          <button class="login-logout" @click="doLogout">退出登录</button>
        </template>

        <!-- method list -->
        <template v-else-if="step === 'methods'">
          <button v-if="emailAvailable" class="login-method" @click="step = 'email'">
            <span class="login-method-icon">✉</span>
            <span class="login-method-text">
              <strong>邮箱</strong>
              <small>验证码登录或注册</small>
            </span>
            <span class="login-chevron">›</span>
          </button>
          <p v-else class="login-hint">邮箱登录尚未配置（管理员需在后台「集成服务」填写 Resend）。</p>
          <p class="login-foot">已有账户？请用原方式登录，再绑定其他方式</p>
        </template>

        <!-- email step -->
        <template v-else-if="step === 'email'">
          <label class="login-field">
            <span>邮箱地址</span>
            <input v-model="email" type="email" autocomplete="email" placeholder="you@example.com" @keyup.enter="sendCode" />
          </label>
          <p v-if="errorText" class="login-error">{{ errorText }}</p>
          <button class="login-primary" :disabled="busy || !email.trim()" @click="sendCode">
            {{ busy ? '发送中…' : '发送验证码' }}
          </button>
        </template>

        <!-- code step -->
        <template v-else>
          <label class="login-field">
            <span>验证码（已发送到 {{ email.trim() }}）</span>
            <input
              v-model="code"
              inputmode="numeric"
              autocomplete="one-time-code"
              maxlength="6"
              placeholder="6 位数字"
              @keyup.enter="verifyCode"
            />
          </label>
          <p v-if="errorText" class="login-error">{{ errorText }}</p>
          <button class="login-primary" :disabled="busy || code.trim().length !== 6" @click="verifyCode">
            {{ busy ? '验证中…' : '登录' }}
          </button>
          <button class="login-resend" :disabled="resendIn > 0 || busy" @click="sendCode">
            {{ resendIn > 0 ? `${resendIn} 秒后可重发` : '重新发送' }}
          </button>
        </template>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.login-layer {
  position: fixed;
  inset: 0;
  z-index: 1300;
  background: rgba(5, 5, 8, 0.62);
  backdrop-filter: blur(6px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 18px;
}
.login-card {
  width: min(430px, 100%);
  background: linear-gradient(180deg, rgba(26, 24, 30, 0.98), rgba(16, 15, 19, 0.98));
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 20px;
  padding: 20px;
  color: #eceae5;
  text-align: left;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
}
.login-head {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding-bottom: 14px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  margin-bottom: 14px;
}
.login-titles { flex: 1; }
.login-titles h3 { margin: 0; font-size: 18px; font-weight: 650; }
.login-titles p { margin: 4px 0 0; font-size: 12.5px; color: rgba(236, 234, 229, 0.55); }
.login-back, .login-close {
  background: rgba(255, 255, 255, 0.06);
  border: none;
  color: #eceae5;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
  padding: 0;
  width: 30px;
  height: 30px;
  border-radius: 9px;
  font-size: 17px;
  cursor: pointer;
  flex: none;
}
.login-method {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.07);
  border-radius: 14px;
  padding: 13px 14px;
  color: #eceae5;
  cursor: pointer;
  text-align: left;
}
.login-method:hover { background: rgba(255, 255, 255, 0.07); }
.login-method-icon {
  width: 40px;
  height: 40px;
  border-radius: 11px;
  background: rgba(255, 255, 255, 0.07);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
  flex: none;
}
.login-method-text { flex: 1; display: flex; flex-direction: column; gap: 2px; }
.login-method-text strong { font-size: 15px; }
.login-method-text small { color: rgba(236, 234, 229, 0.55); font-size: 12px; }
.login-chevron { color: rgba(236, 234, 229, 0.4); font-size: 18px; }
.login-foot, .login-hint {
  margin: 14px 2px 0;
  font-size: 12.5px;
  color: rgba(236, 234, 229, 0.5);
}
.login-field { display: flex; flex-direction: column; gap: 7px; font-size: 13px; color: rgba(236, 234, 229, 0.75); }
.login-field input {
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 11px;
  padding: 11px 12px;
  color: #eceae5;
  font-size: 15px;
  outline: none;
}
.login-field input:focus { border-color: rgba(229, 72, 77, 0.6); }
.login-primary {
  width: 100%;
  margin-top: 14px;
  padding: 11px 0;
  border: none;
  border-radius: 999px;
  background: #e5484d;
  color: #fff;
  font-size: 14.5px;
  cursor: pointer;
}
.login-primary:disabled { opacity: 0.5; cursor: default; }
.login-resend {
  display: block;
  margin: 10px auto 0;
  background: none;
  border: none;
  color: rgba(236, 234, 229, 0.6);
  font-size: 12.5px;
  cursor: pointer;
}
.login-resend:disabled { opacity: 0.45; cursor: default; }
.login-error { margin: 10px 0 0; font-size: 12.5px; color: #ff9d94; }
.login-me { display: flex; align-items: center; gap: 12px; }
.login-avatar {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: #e5484d;
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
  flex: none;
}
.login-name-row { flex: 1; display: flex; gap: 7px; }
.login-name-row input {
  flex: 1;
  min-width: 0;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 10px;
  padding: 8px 10px;
  color: #eceae5;
  font-size: 14.5px;
  outline: none;
}
.login-name-row button, .login-logout {
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.1);
  color: #eceae5;
  border-radius: 10px;
  padding: 8px 14px;
  font-size: 13px;
  cursor: pointer;
}
.login-name-row button:disabled { opacity: 0.45; cursor: default; }
.login-bound { margin: 12px 0 0; font-size: 12.5px; color: rgba(236, 234, 229, 0.55); }
.login-logout { margin-top: 16px; width: 100%; color: #ff9d94; }
</style>
