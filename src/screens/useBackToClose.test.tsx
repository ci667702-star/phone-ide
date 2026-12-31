// jsdom의 히스토리도 back()이 늦게 끝난다. 다만 앱을 나가도 페이지가 남고, pushState가 진행 중인 이동을 취소한다
import { act, cleanup, renderHook } from '@testing-library/react'
import { StrictMode, useState } from 'react'
import { flushSync } from 'react-dom'
import { useBackToClose } from './useBackToClose'

const BEFORE = '앱을 열기 전의 페이지'
const APP = '앱'

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
/** 히스토리 이동이 모두 끝날 때까지 기다린다 */
const settled = () => wait(50)

async function pressBack(steps = 1) {
  history.go(-steps)
  await settled()
}

/** 화면이 열려 있는 동안에는 앱의 항목 위에 하나가 더 있다 */
async function expectEntryAdded() {
  await settled()
  expect(history.state).not.toBe(APP)
}

beforeEach(() => {
  // jsdom의 히스토리도 이 시계로 움직인다
  vi.useFakeTimers()
  history.pushState(BEFORE, '')
  history.pushState(APP, '')
})

afterEach(async () => {
  cleanup()
  await settled()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** 편집기를 덮는 화면 둘. main.tsx처럼 StrictMode 안에서 연다 */
function openApp() {
  const closed: string[] = []
  const { result, unmount } = renderHook(
    () => {
      const [shown, setShown] = useState<string[]>([])
      const hide = (name: string) => {
        closed.push(name)
        setShown((names) => names.filter((n) => n !== name))
      }
      return {
        shown,
        setShown,
        closeButton: {
          목록: useBackToClose(shown.includes('목록'), () => hide('목록')),
          변경: useBackToClose(shown.includes('변경'), () => hide('변경')),
          연결: useBackToClose(shown.includes('연결'), () => hide('연결')),
        },
      }
    },
    { wrapper: StrictMode },
  )
  return {
    unmount,
    closed,
    shown: () => result.current.shown,
    show: (...names: string[]) => act(() => flushSync(() => result.current.setShown(names))),
    pressClose: (name: '목록' | '변경' | '연결') => act(() => result.current.closeButton[name]()),
  }
}

type App = ReturnType<typeof openApp>

/** 뒤로 가기 한 번에 화면이 하나씩 닫히고, 화면이 없으면 한 번에 앱을 나가는지 본다 */
async function expectEachPressToCount(app: App, screens: string[]) {
  await settled()
  for (let left = screens.length; left > 0; left--) {
    expect(app.shown()).toEqual(screens.slice(0, left))
    await pressBack()
  }
  expect(app.shown()).toEqual([])
  expect(history.state).toBe(APP)
  await pressBack()
  expect(history.state).toBe(BEFORE)
}

test('뒤로 가기는 앱을 나가지 않고 화면을 닫는다', async () => {
  const app = openApp()
  app.show('목록')
  await expectEachPressToCount(app, ['목록'])
  expect(app.closed).toEqual(['목록'])
})

test('뒤로 가기로 닫히는 화면 때문에 항목을 다시 쌓지 않는다', async () => {
  const app = openApp()
  app.show('목록')
  const push = vi.spyOn(history, 'pushState')
  await pressBack()
  expect(app.shown()).toEqual([])
  expect(push).not.toHaveBeenCalled()
})

test('닫기 버튼으로 닫으면 항목도 거둔다', async () => {
  const app = openApp()
  app.show('목록')
  await expectEntryAdded()
  app.pressClose('목록')
  await expectEachPressToCount(app, [])
})

test('파일을 골라서 닫혀도 항목을 거둔다', async () => {
  const app = openApp()
  app.show('목록')
  await expectEntryAdded()
  app.show()
  await expectEachPressToCount(app, [])
})

test('화면이 열린 채 사라져도 항목을 거둔다', async () => {
  const app = openApp()
  app.show('목록')
  await expectEntryAdded()
  app.unmount()
  await settled()
  expect(history.state).toBe(APP)
})

test('겹친 화면은 나중에 연 것부터 닫는다', async () => {
  const app = openApp()
  app.show('변경')
  await settled()
  app.show('변경', '목록')
  await expectEachPressToCount(app, ['변경', '목록'])
})

test('아래 화면이 먼저 닫혀도 위 화면은 뒤로 가기로 닫힌다', async () => {
  const app = openApp()
  app.show('목록')
  await settled()
  app.show('목록', '변경')
  await settled()
  app.show('변경')
  await expectEachPressToCount(app, ['변경'])
})

test('한 번에 두 항목을 뒤로 가면 두 화면을 위에서부터 닫는다', async () => {
  const app = openApp()
  app.show('목록')
  app.show('목록', '변경')
  await settled()
  await pressBack(2)
  expect(app.closed).toEqual(['변경', '목록'])
  await expectEachPressToCount(app, [])
})

// 항목은 30ms 뒤에 거두고, jsdom에서는 popstate가 오기까지 2~3ms가 더 걸린다. 29~33ms는 거두는 중이다
describe.each([0, 1, 2, 3, 4, 29, 30, 31, 32, 33, 50])('빨리 누르기: %ims마다', (ms) => {
  const pause = () => wait(ms)

  test('열고 닫기를 열 번 되풀이해도 한 번에 나간다', async () => {
    const app = openApp()
    for (let i = 0; i < 10; i++) {
      app.show('목록')
      await pause()
      app.pressClose('목록')
      await pause()
    }
    await expectEachPressToCount(app, [])
  })

  test('닫자마자 다시 연 화면은 열려 있고, 뒤로 가기 한 번에 닫힌다', async () => {
    const app = openApp()
    for (let i = 0; i < 10; i++) {
      app.show('목록')
      await pause()
      app.pressClose('목록')
      await pause()
    }
    app.show('목록')
    await expectEachPressToCount(app, ['목록'])
  })

  test('닫자마자 다른 화면을 열어도 그 화면만 남는다', async () => {
    const app = openApp()
    app.show('목록')
    await settled()
    app.show()
    await pause()
    app.show('변경')
    await pause()
    app.show()
    await pause()
    app.show('목록')
    await expectEachPressToCount(app, ['목록'])
  })

  test('항목을 거두는 사이에 또 열고 닫아도 항목을 더 거두지 않는다', async () => {
    const app = openApp()
    app.show('목록')
    await settled()
    app.show()
    await pause()
    app.show('변경')
    app.show()
    await expectEachPressToCount(app, [])
  })

  test('닫자마자 화면 둘이 열려도 하나씩 닫힌다', async () => {
    const app = openApp()
    app.show('목록')
    await settled()
    app.show()
    await pause()
    app.show('목록', '변경')
    await expectEachPressToCount(app, ['목록', '변경'])
  })
})

// 파일을 고르고 기다리다 뒤로 가기를 눌렀는데, 바로 그때 파일이 와서 목록이 닫히는 경우다
test('화면이 닫히는 순간 누른 뒤로 가기가 앱을 나가지 않는다', async () => {
  const app = openApp()
  app.show('목록')
  await settled()
  history.back()
  // 브라우저는 이미 뒤로 가고 있지만 popstate는 아직 오지 않았다
  setTimeout(() => app.show())
  await expectEachPressToCount(app, [])
})

/**
 * 크롬의 순서로 뒤로 가기를 누른다. 누른 것의 popstate는 ms 뒤에 오고,
 * 그 전에 앱이 부른 go()는 누른 곳에서 이어 세므로 popstate가 따로 한 번 더 온다
 */
function pressBackArrivingIn(ms: number) {
  const go = history.go.bind(history)
  const depth = () => (history.state as { screens?: number } | null)?.screens ?? 0
  const from = depth()
  let asked = 0
  const early = vi.spyOn(history, 'go').mockImplementation((delta) => void (asked += delta!))
  setTimeout(() => {
    early.mockRestore()
    const arriveLater = () => {
      if (asked) setTimeout(() => go(from - 1 + asked - depth()))
    }
    window.addEventListener('popstate', arriveLater, { once: true })
    go(-1)
  }, ms)
}

describe.each([1, 5, 15])('누른 뒤로 가기가 %ims 뒤에 닿는다', (arrival) => {
  test.each([0, 1, 3, 8, 20])('그사이 위 화면이 닫히고 %ims 뒤에 다른 화면이 열려도 아래 화면은 그대로다', async (later) => {
    const app = openApp()
    app.show('목록')
    app.show('목록', '변경')
    await settled()
    pressBackArrivingIn(arrival)
    app.show('목록')
    await wait(later)
    app.show('목록', '연결')
    await settled()
    expect(app.shown()).toContain('목록')
    // 남은 화면은 뒤로 가기 한 번에 하나씩 닫힌다
    await expectEachPressToCount(app, app.shown())
  })
})

/** 느린 폰. 앱이 부른 go()가 ms 뒤에야 움직여, 그사이에 화면이 더 바뀐다 */
function slowDownGo(ms: number) {
  const go = history.go.bind(history)
  return vi.spyOn(history, 'go').mockImplementation((delta) => void setTimeout(() => go(delta), ms))
}

test('항목을 거두는 이동이 끝나기 전에 열린 화면은, 끝난 뒤에 쌓는다', async () => {
  const app = openApp()
  app.show('목록')
  await settled()
  const slow = slowDownGo(100)
  app.show()
  await wait(50)
  app.show('목록', '변경')
  await wait(100)
  // 여기부터의 뒤로 가기는 늦추지 않는다
  slow.mockRestore()
  await expectEachPressToCount(app, ['목록', '변경'])
})

test('항목을 거두는 이동이 끝나기 전에는 또 거두지 않는다', async () => {
  const app = openApp()
  app.show('목록')
  app.show('목록', '변경')
  await settled()
  const slow = slowDownGo(100)
  app.show('목록')
  await wait(50)
  app.show()
  await wait(200)
  slow.mockRestore()
  await expectEachPressToCount(app, [])
})

test('한 화면을 닫는 순간 다른 화면을 열면 항목을 이어받는다', async () => {
  const app = openApp()
  app.show('목록')
  await settled()
  const entries = history.length
  app.show('변경')
  await settled()
  expect(history.length).toBe(entries)
  await expectEachPressToCount(app, ['변경'])
})

test('항목을 거두는 사이에 누른 뒤로 가기도 센다', async () => {
  const app = openApp()
  app.show('목록', '변경')
  await settled()
  // 브라우저는 겹친 두 이동을 하나로 합칠 수 있다
  const go = history.go.bind(history)
  vi.spyOn(history, 'go').mockImplementationOnce((delta) => go(delta! - 1))
  app.pressClose('변경')
  await expectEachPressToCount(app, [])
})

// 크롬은 누르지 않고 쌓은 항목을 건너뛰어, 다음 뒤로 가기에 앱을 나간다. jsdom에는 그런 규칙이 없다
test('뒤로 가기에 닫히지 않은 화면의 항목을 다시 쌓는다', async () => {
  const onClose = vi.fn()
  renderHook(() => useBackToClose(true, onClose), { wrapper: StrictMode })
  await pressBack()
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(history.state).not.toBe(APP)
})

test('마지막으로 받은 onClose를 부른다', async () => {
  const onClose = { 처음: vi.fn(), 나중: vi.fn() }
  const { rerender } = renderHook(({ when }) => useBackToClose(true, onClose[when]), {
    initialProps: { when: '처음' as keyof typeof onClose },
  })
  rerender({ when: '나중' })
  await pressBack()
  expect(onClose.처음).not.toHaveBeenCalled()
  expect(onClose.나중).toHaveBeenCalledTimes(1)
})

test('닫은 화면으로 앞으로 가기를 해도 아무것도 열리지 않고 항목도 남지 않는다', async () => {
  const app = openApp()
  app.show('목록')
  await settled()
  app.pressClose('목록')
  await settled()
  history.forward()
  await expectEachPressToCount(app, [])
})

/** 화면을 연 채 새로고침한 페이지. 화면은 사라졌지만 히스토리 항목은 남아 있다 */
async function openReloadedApp(count: number) {
  const app = openApp()
  const left: unknown[] = []
  for (const name of ['목록', '변경'].slice(0, count)) {
    app.show(...app.shown(), name)
    left.push(history.state)
  }
  app.unmount()
  await settled()
  for (const state of left) history.pushState(state, '')
  return openApp()
}

test.each([1, 2])('화면 %i개를 연 채 새로고침해도 한 번에 나간다', async (count) => {
  const app = await openReloadedApp(count)
  await expectEachPressToCount(app, [])
})

test.each([0, 1, 2, 3, 4])('새로고침하고 %ims 만에 열린 화면도 뒤로 가기 한 번에 닫힌다', async (ms) => {
  const app = await openReloadedApp(1)
  await wait(ms)
  app.show('변경')
  await expectEachPressToCount(app, ['변경'])
})
