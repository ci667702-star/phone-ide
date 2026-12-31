import { act, cleanup, renderHook } from '@testing-library/react'
import { Activity, StrictMode, type ReactNode } from 'react'
import { useOnlyTab } from './useOnlyTab'

/** 얼어 있는 앞선 탭에 전할 일. 깨어나면 온 차례대로 전한다 */
let frozen: (() => void)[] | null

const tell = (event: () => void) => void (frozen ? frozen.push(event) : setTimeout(event, 1))

type LockRequest = {
  callback: () => unknown
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
  signal?: AbortSignal
  called?: boolean
}

/** jsdom에는 navigator.locks가 없다. 앱이 쓰는 잠금 하나만 흉내 낸다 */
class FakeLocks {
  private holder: LockRequest | null = null
  private queue: LockRequest[] = []

  /** 그만두지 않고 잠금을 기다리는 요청의 수 */
  waiting = () => this.queue.filter((r) => !r.signal?.aborted).length

  request(name: string, { signal, steal }: LockOptions, callback: () => unknown) {
    expect(name).toBe('phone-ide')
    return new Promise((resolve, reject) => {
      const request: LockRequest = { callback, resolve, reject, signal }
      if (steal) {
        const robbed = this.holder
        if (robbed) tell(() => robbed.reject(new DOMException('뺏겼다', 'AbortError')))
        this.holder = null
        this.queue.unshift(request)
      } else {
        this.queue.push(request)
        const giveUp = () => {
          if (request.called) return
          request.callback = () => {}
          this.queue = this.queue.filter((r) => r !== request)
          reject(signal!.reason)
        }
        // 크롬처럼, 요청하자마자 그만둔 것은 놓치고 차례가 오면 callback을 부른다. StrictMode의 첫 effect가 그렇다
        setTimeout(() => signal?.addEventListener('abort', giveUp), 1)
      }
      this.next()
    })
  }

  private next() {
    if (this.holder || this.queue.length === 0) return
    const request = (this.holder = this.queue.shift()!)
    setTimeout(async () => {
      request.called = true
      request.resolve(await request.callback())
      if (this.holder !== request) return
      this.holder = null
      this.next()
    }, 1)
  }
}

let locks: FakeLocks
let channels: Set<FakeChannel>

/** Node의 BroadcastChannel은 가짜 시계를 따르지 않는다 */
class FakeChannel extends EventTarget {
  constructor(name: string) {
    super()
    expect(name).toBe('phone-ide')
    channels.add(this)
  }
  postMessage(data: unknown) {
    for (const other of channels) {
      if (other === this) continue
      tell(() => channels.has(other) && other.dispatchEvent(new MessageEvent('message', { data })))
    }
  }
  close() {
    channels.delete(this)
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  frozen = null
  channels = new Set()
  locks = new FakeLocks()
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks })
  vi.stubGlobal('BroadcastChannel', FakeChannel)
})

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(navigator, 'locks')
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const never = () => new Promise<never>(() => {})

type Tab = ReturnType<typeof openTab>

/** 앱을 연 탭. main.tsx처럼 StrictMode 안에서 연다 */
function openTab(beforeStop: () => Promise<unknown> = async () => {}) {
  const { result, unmount } = renderHook(() => useOnlyTab(beforeStop), { wrapper: StrictMode })
  return { state: () => result.current, close: unmount }
}

const states = (...tabs: Tab[]) => tabs.map((tab) => tab.state())

/** 잠금을 아무도 쥐고 있지 않은지 직접 잡아 본다 */
async function lockIsFree() {
  let free = false
  void locks.request('phone-ide', {}, () => void (free = true))
  await wait(50)
  return free
}

test('탭이 하나면 바로 쓰고, 스스로에게서 뺏지 않는다', async () => {
  const request = vi.spyOn(locks, 'request')
  const tab = openTab()
  expect(tab.state()).toBe('waiting')
  await wait(50)
  expect(tab.state()).toBe('active')
  await wait(5000)
  expect(tab.state()).toBe('active')
  expect(request.mock.calls.filter(([, options]) => options.steal)).toEqual([])
})

test.each([0, 300, 900])('앞선 탭의 저장이 %ims 걸리면 그 뒤에 새 탭이 쓴다', async (ms) => {
  const save = vi.fn(() => new Promise((resolve) => setTimeout(resolve, ms)))
  const old = openTab(save)
  await wait(50)
  expect(save).not.toHaveBeenCalled()
  const newer = openTab()
  await wait(ms)
  expect(states(old, newer)).toEqual(['active', 'waiting'])
  await wait(50)
  expect(states(old, newer)).toEqual(['stopped', 'active'])
  expect(save).toHaveBeenCalledTimes(1)
})

test('앞선 탭은 화면을 멈춘 다음에 잠금을 놓는다', async () => {
  const old = openTab()
  await wait(50)
  let seen: string | undefined
  void locks.request('phone-ide', {}, () => void (seen = old.state()))
  openTab()
  await wait(50)
  expect(seen).toBe('stopped')
})

test('저장이 끝나지 않으면 새 탭이 1초 뒤에 뺏는다', async () => {
  let finish = () => {}
  const old = openTab(() => new Promise<void>((resolve) => (finish = resolve)))
  await wait(50)
  const newer = openTab()
  await wait(999)
  expect(states(old, newer)).toEqual(['active', 'waiting'])
  await wait(50)
  expect(states(old, newer)).toEqual(['stopped', 'active'])
  finish()
  await wait(50)
  expect(states(old, newer)).toEqual(['stopped', 'active'])
})

test.each([
  ['거절되면', async () => Promise.reject(new Error('저장 공간이 없어요'))],
  [
    '바로 던지면',
    () => {
      throw new Error('저장 공간이 없어요')
    },
  ],
])('저장이 %s 앞선 탭은 뺏길 때까지 쓴다', async (_, save) => {
  const old = openTab(save)
  await wait(50)
  const newer = openTab()
  await wait(999)
  expect(states(old, newer)).toEqual(['active', 'waiting'])
  await wait(50)
  expect(states(old, newer)).toEqual(['stopped', 'active'])
})

test('저장에 실패했던 탭도 다음 부탁 때는 다시 저장하고 비킨다', async () => {
  let full = true
  const old = openTab(async () => {
    if (full) throw new Error('저장 공간이 없어요')
  })
  await wait(50)
  const second = openTab()
  await wait(50)
  second.close()
  full = false
  const third = openTab()
  await wait(50)
  expect(states(old, third)).toEqual(['stopped', 'active'])
})

test('저장하는 동안 부탁한 탭이 닫혔으면 이어서 쓰고, 다음 부탁은 다시 듣는다', async () => {
  let finish = () => {}
  const old = openTab(() => new Promise<void>((resolve) => (finish = resolve)))
  await wait(50)
  const closed = openTab()
  await wait(500)
  closed.close()
  // 올리던 커밋을 기다리느라 1초를 넘겼다
  await wait(1000)
  finish()
  await wait(50)
  expect(old.state()).toBe('active')

  const newer = openTab()
  await wait(50)
  finish()
  await wait(50)
  expect(states(old, newer)).toEqual(['stopped', 'active'])
})

test('저장하는 동안 effect가 다시 실행됐으면, 앞서 받은 부탁으로 멈추지 않는다', async () => {
  let finish = () => {}
  let mode: 'visible' | 'hidden' = 'visible'
  const wrapper = ({ children }: { children: ReactNode }) => <Activity mode={mode}>{children}</Activity>
  const save = () => new Promise<void>((resolve) => (finish = resolve))
  const { result, rerender } = renderHook(() => useOnlyTab(save), { wrapper })
  await wait(50)
  const closed = openTab()
  await wait(50)
  closed.close()
  for (mode of ['hidden', 'visible'] as const) {
    rerender()
    await wait(50)
  }
  finish()
  await wait(50)
  expect(result.current).toBe('active')
})

test.each([996, 997, 998, 999, 1000, 1001])('저장이 뺏기 직전인 %ims에 끝나도 새 탭만 쓴다', async (ms) => {
  const old = openTab(() => new Promise((resolve) => setTimeout(resolve, ms)))
  await wait(50)
  const newer = openTab()
  await wait(1100)
  expect(states(old, newer)).toEqual(['stopped', 'active'])
  newer.close()
  expect(await lockIsFree()).toBe(true)
})

test('잇달아 열면 기다리던 탭은 바로 물러나고 마지막 탭만 쓴다', async () => {
  const save = vi.fn(never)
  const first = openTab(save)
  await wait(50)
  const unused = vi.fn(async () => {})
  const second = openTab(unused)
  await wait(500)
  const third = openTab()
  await wait(50)
  expect(states(first, second, third)).toEqual(['active', 'stopped', 'waiting'])
  expect(locks.waiting()).toBe(1)
  expect(save).toHaveBeenCalledTimes(1)
  // 쓴 적이 없는 탭에는 저장할 것도 없다
  expect(unused).not.toHaveBeenCalled()
  await wait(1000)
  expect(states(first, second, third)).toEqual(['stopped', 'stopped', 'active'])
})

test('멈춘 탭은 또 부탁받아도 옛 내용을 저장하지 않는다', async () => {
  const save = vi.fn(async () => {})
  const old = openTab(save)
  await wait(50)
  openTab()
  await wait(50)
  expect(old.state()).toBe('stopped')
  openTab()
  await wait(50)
  expect(save).toHaveBeenCalledTimes(1)
})

test('같은 순간에 연 두 탭이 서로 비키지 않고, 끝내 하나만 쓴다', async () => {
  const tabs = [openTab(), openTab()]
  await wait(50)
  expect(states(...tabs)).toEqual(['active', 'waiting'])
  await wait(1000)
  expect(states(...tabs)).toEqual(['stopped', 'active'])
})

test('얼어 있다 깨어난 탭은 늦게 들은 부탁으로 저장하지 않고 멈춘다', async () => {
  const save = vi.fn(async () => {})
  const old = openTab(save)
  await wait(50)
  frozen = []
  const newer = openTab()
  await wait(1050)
  expect(newer.state()).toBe('active')
  const late = frozen
  frozen = null
  late.forEach(tell)
  await wait(50)
  expect(states(old, newer)).toEqual(['stopped', 'active'])
  expect(save).not.toHaveBeenCalled()
})

test('멈춘 탭은 새 탭이 닫혀도, 화면이 숨었다 나와도 다시 쓰지 않는다', async () => {
  let mode: 'visible' | 'hidden' = 'visible'
  const wrapper = ({ children }: { children: ReactNode }) => <Activity mode={mode}>{children}</Activity>
  const { result, rerender } = renderHook(() => useOnlyTab(async () => {}), { wrapper })
  await wait(50)
  const newer = openTab()
  await wait(50)
  newer.close()
  // Activity는 숨길 때 effect를 치우고, 보일 때 다시 실행한다
  for (mode of ['hidden', 'visible'] as const) {
    rerender()
    await wait(2000)
  }
  expect(result.current).toBe('stopped')
  expect(await lockIsFree()).toBe(true)
})

test('탭이 사라지면 잠금을 놓는다', async () => {
  const tab = openTab()
  await wait(50)
  expect(tab.state()).toBe('active')
  tab.close()
  expect(await lockIsFree()).toBe(true)
})

test('기다리던 탭이 사라지면 뺏지도, 줄에 남지도 않는다', async () => {
  const old = openTab(never)
  await wait(50)
  const newer = openTab()
  await wait(500)
  newer.close()
  expect(locks.waiting()).toBe(0)
  await wait(5000)
  expect(old.state()).toBe('active')
})

test('뺏는 순간 사라져도 잠금을 놓는다', async () => {
  const old = openTab(never)
  await wait(50)
  const newer = openTab()
  await wait(1000)
  expect(newer.state()).toBe('waiting')
  newer.close()
  expect(await lockIsFree()).toBe(true)
  expect(old.state()).toBe('stopped')
})

test('마지막으로 받은 beforeStop을 부른다', async () => {
  const save = { 처음: vi.fn(async () => {}), 나중: vi.fn(async () => {}) }
  const { rerender } = renderHook(({ when }) => useOnlyTab(save[when]), {
    initialProps: { when: '처음' as keyof typeof save },
  })
  await wait(50)
  rerender({ when: '나중' })
  openTab()
  await wait(50)
  expect(save.처음).not.toHaveBeenCalled()
  expect(save.나중).toHaveBeenCalledTimes(1)
})

test('BroadcastChannel이 없으면 1초 뒤에 뺏는 것으로 넘겨받는다', async () => {
  vi.stubGlobal('BroadcastChannel', undefined)
  const old = openTab()
  await wait(50)
  const newer = openTab()
  await wait(999)
  expect(states(old, newer)).toEqual(['active', 'waiting'])
  await wait(50)
  expect(states(old, newer)).toEqual(['stopped', 'active'])
})

test('navigator.locks가 없으면 처음부터 쓰고 비키지 않는다', async () => {
  Reflect.deleteProperty(navigator, 'locks')
  const old = openTab()
  expect(old.state()).toBe('active')
  await wait(50)
  const newer = openTab()
  await wait(2000)
  expect(states(old, newer)).toEqual(['active', 'active'])
})

test('브라우저가 잠금을 막아 두었으면 없을 때처럼 쓴다', async () => {
  vi.spyOn(locks, 'request').mockImplementation(() => Promise.reject(new DOMException('막혔다', 'SecurityError')))
  const old = openTab()
  await wait(50)
  const newer = openTab()
  await wait(2000)
  expect(states(old, newer)).toEqual(['active', 'active'])
})

test('기다리던 중에 브라우저가 줄에서 빼면, 잠금 없이 쓰지 않고 멈춘다', async () => {
  // 사파리는 뒤로 가기용으로 간직하는 페이지의 잠금과 기다리던 요청을 이렇게 거둔다
  vi.spyOn(locks, 'request').mockImplementation(() => Promise.reject(new DOMException('거뒀다', 'AbortError')))
  const tab = openTab()
  await wait(2000)
  expect(tab.state()).toBe('stopped')
})
