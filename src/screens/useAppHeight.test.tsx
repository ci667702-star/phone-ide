import { renderHook } from '@testing-library/react'
import { StrictMode } from 'react'
import { useAppHeight } from './useAppHeight'

const root = document.documentElement

/** jsdom에는 visualViewport가 없다 */
class Phone extends EventTarget {
  width = 360
  height = 740
  offsetTop = 0
  scale = 1
}
let phone: Phone

/** 브라우저가 값을 바꾸고 이벤트를 보낸다 */
function change(values: Partial<Phone>, event: 'resize' | 'scroll' = 'resize') {
  Object.assign(phone, values)
  phone.dispatchEvent(new Event(event))
}

/** 앱에 전해진 값 */
const app = () => ({
  height: root.style.getPropertyValue('--app-height'),
  top: root.style.getPropertyValue('--app-top'),
  keyboard: root.getAttribute('data-keyboard'),
})

const start = () => renderHook(() => useAppHeight(), { wrapper: StrictMode })

beforeEach(() => {
  phone = new Phone()
  vi.stubGlobal('visualViewport', phone)
})

afterEach(() => {
  vi.unstubAllGlobals()
  root.removeAttribute('style')
  root.removeAttribute('data-keyboard')
})

test('시작하자마자 보이는 높이와 위치를 적는다', () => {
  Object.assign(phone, { height: 659.5, offsetTop: 12 })
  start()
  expect(app()).toEqual({ height: '659.5px', top: '12px', keyboard: null })
})

test('크기가 바뀌거나 화면이 밀리면 따라간다', () => {
  start()
  change({ height: 700 }, 'resize')
  expect(app()).toMatchObject({ height: '700px', top: '0px' })
  change({ offsetTop: 30 }, 'scroll')
  expect(app()).toMatchObject({ height: '700px', top: '30px' })
})

test('키보드가 열리고 닫히는 것을 표시한다', () => {
  start()
  change({ height: 420 })
  expect(app()).toEqual({ height: '420px', top: '0px', keyboard: 'open' })
  change({ height: 740 })
  expect(app()).toEqual({ height: '740px', top: '0px', keyboard: null })
})

test('가장 높았던 때보다 120px 넘게 낮아야 키보드로 본다', () => {
  Object.assign(phone, { height: 684 })
  start()
  // 주소창이 접혔다
  change({ height: 740 })
  change({ height: 620 })
  expect(app().keyboard).toBe(null)
  change({ height: 619 })
  expect(app().keyboard).toBe('open')
})

test('폰을 돌리면 그 폭에서 가장 높았던 때와 견준다', () => {
  start()
  change({ width: 740, height: 360 })
  expect(app()).toEqual({ height: '360px', top: '0px', keyboard: null })
  change({ height: 200 })
  expect(app().keyboard).toBe('open')
  // 키보드를 연 채 되돌렸다
  change({ width: 360, height: 420 })
  expect(app().keyboard).toBe('open')
  change({ height: 740 })
  expect(app().keyboard).toBe(null)
})

test('확대해서 보는 동안은 마지막 값을 지킨다', () => {
  start()
  change({ width: 180, height: 370, offsetTop: 100, scale: 2 })
  change({ offsetTop: 250 }, 'scroll')
  expect(app()).toEqual({ height: '740px', top: '0px', keyboard: null })
  change({ width: 360, height: 740, offsetTop: 0, scale: 1 })
  expect(app()).toEqual({ height: '740px', top: '0px', keyboard: null })
})

test('키보드를 연 채 확대해도 마지막 값을 지키고, 돌아오면 다시 따라간다', () => {
  start()
  change({ height: 420 })
  change({ width: 240, height: 280, offsetTop: 90, scale: 1.5 })
  expect(app()).toEqual({ height: '420px', top: '0px', keyboard: 'open' })
  change({ width: 360, height: 740, offsetTop: 0, scale: 1 })
  expect(app()).toEqual({ height: '740px', top: '0px', keyboard: null })
})

test('배율이 1에서 아주 조금 어긋난 것은 확대가 아니다', () => {
  start()
  change({ width: 359.99994, height: 420, scale: 1.0000002 })
  expect(app()).toEqual({ height: '420px', top: '0px', keyboard: 'open' })
})

test('사라지면 더 따라가지 않는다', () => {
  const { unmount } = start()
  unmount()
  const before = app()
  change({ height: 420, offsetTop: 30 })
  change({ height: 400, offsetTop: 40 }, 'scroll')
  expect(app()).toEqual(before)
})

test('visualViewport가 없으면 아무것도 적지 않는다', () => {
  vi.stubGlobal('visualViewport', undefined)
  start()
  expect(app()).toEqual({ height: '', top: '', keyboard: null })
})
