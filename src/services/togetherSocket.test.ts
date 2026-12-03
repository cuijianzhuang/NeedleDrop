import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RoomSocket } from './togetherService'

class FakeWebSocket {
  static OPEN = 1
  static instances: FakeWebSocket[] = []
  readyState = 0
  sent: string[] = []
  private listeners = new Map<string, ((ev: unknown) => void)[]>()

  constructor(public url: string) {
    FakeWebSocket.instances.push(this)
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
  }

  emit(type: string, ev: unknown = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn(ev)
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN
    this.emit('open')
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    this.readyState = 3
    this.emit('close')
  }
}

beforeEach(() => {
  FakeWebSocket.instances = []
  vi.stubGlobal('window', { location: { protocol: 'http:', host: 'test.local' } })
  vi.stubGlobal('WebSocket', FakeWebSocket)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function makeSocket() {
  const statuses: string[] = []
  const socket = new RoomSocket('ABC123', () => {}, (s) => statuses.push(s))
  socket.connect()
  return { socket, statuses, ws: FakeWebSocket.instances[0] }
}

describe('RoomSocket', () => {
  it('send reports whether the frame actually went out', () => {
    const { socket, ws } = makeSocket()
    expect(socket.send({ type: 'ping', t0: 1 })).toBe(false) // still connecting
    ws.open()
    expect(socket.send({ type: 'ping', t0: 2 })).toBe(true)
    expect(ws.sent).toHaveLength(1)
  })

  it('forceReconnect replaces the socket immediately and ignores the stale one', () => {
    vi.useFakeTimers()
    const { socket, statuses } = makeSocket()
    const first = FakeWebSocket.instances[0]
    first.open()
    socket.forceReconnect()
    expect(FakeWebSocket.instances).toHaveLength(2)
    const second = FakeWebSocket.instances[1]
    second.open()
    expect(statuses.filter((s) => s === 'open')).toHaveLength(2)
    // The stale socket closing late must not schedule another reconnect.
    first.emit('close')
    vi.advanceTimersByTime(30_000)
    expect(FakeWebSocket.instances).toHaveLength(2)
    expect(statuses.filter((s) => s === 'closed')).toHaveLength(0)
  })

  it('forceReconnect is a no-op after an intentional close', () => {
    const { socket } = makeSocket()
    FakeWebSocket.instances[0].open()
    socket.close()
    socket.forceReconnect()
    expect(FakeWebSocket.instances).toHaveLength(1)
  })
})
