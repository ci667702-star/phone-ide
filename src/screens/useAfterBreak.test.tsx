import { renderHook } from '@testing-library/react'
import { StrictMode } from 'react'
import { useAfterBreak } from './useAfterBreak'

const MINUTE = 60_000
let now = 0

beforeEach(() => {
  now = 0
  vi.spyOn(Date, 'now').mockImplementation(() => now)
})
afterEach(() => {
  Reflect.deleteProperty(document, 'visibilityState')
  vi.restoreAllMocks()
})

function turn(visibility: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: visibility })
  document.dispatchEvent(new Event('visibilitychange'))
}

/** 화면을 끄고 그만큼 지난 뒤에 돌아온다. 타이머 없이 시계만 간다 */
function away(ms: number) {
  turn('hidden')
  now += ms
  turn('visible')
}

function open() {
  const onReturn = vi.fn()
  const view = renderHook(() => useAfterBreak(onReturn), { wrapper: StrictMode })
  return { onReturn, ...view }
}

test('30분 넘게 가려졌다가 돌아오면 한 번 부른다', () => {
  const { onReturn } = open()
  away(30 * MINUTE + 1)
  expect(onReturn).toHaveBeenCalledTimes(1)
})

test('30분까지는 부르지 않고, 여러 번 나눠 가린 시간을 더하지 않는다', () => {
  const { onReturn } = open()
  away(30 * MINUTE)
  away(20 * MINUTE)
  now += 20 * MINUTE
  turn('visible')
  expect(onReturn).not.toHaveBeenCalled()
})

test('가려진 채로 열린 페이지도 그때부터 센다', () => {
  turn('hidden')
  const { onReturn } = open()
  now += 31 * MINUTE
  turn('visible')
  expect(onReturn).toHaveBeenCalledTimes(1)
})

test('화면이 사라지면 더는 부르지 않는다', () => {
  const { onReturn, unmount } = open()
  unmount()
  away(31 * MINUTE)
  expect(onReturn).not.toHaveBeenCalled()
})
