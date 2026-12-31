import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { MockInstance } from 'vitest'
import type { RegisterSWOptions } from 'vite-plugin-pwa/types'
import { createAutosave, saveEverything } from './editor/autosave'
import { UpdateNotice } from './UpdateNotice'

const sw = vi.hoisted(() => ({
  needRefresh: false,
  options: {} as RegisterSWOptions,
  update: vi.fn(async () => {}),
}))

vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: (options: RegisterSWOptions) => {
    sw.options = options
    return { needRefresh: [sw.needRefresh, () => {}], updateServiceWorker: sw.update }
  },
}))

const reload = vi.fn()

/** 서비스 워커가 이 페이지를 맡고 있는지 */
function setController(controller: object | null, waiting: object | null = null) {
  const value = { controller, getRegistration: async () => ({ waiting }) }
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value })
}

/** 새로고침이 취소됐는지 보려고 붙인 것들. 테스트가 끝날 때 떼지 않으면 다음 테스트의 뒤로 가기에 다시 새로고침한다 */
let listening: MockInstance<typeof window.addEventListener>

beforeEach(() => {
  listening = vi.spyOn(window, 'addEventListener')
  setController({})
  sw.needRefresh = true
  sw.update.mockClear()
  reload.mockClear()
  vi.stubGlobal('location', { reload })
})
afterEach(() => {
  for (const [type, listener] of listening.mock.calls) {
    if (type === 'popstate') window.removeEventListener(type, listener)
  }
  listening.mockRestore()
  vi.unstubAllGlobals()
})

const button = () => screen.getByRole('button', { name: '새로고침' })
const failureText = '폰에 저장하지 못해서 새로고침하지 않았어요'

/** 새 버전이 화면을 넘겨받았을 때 */
const takeOver = () => act(async () => sw.options.onNeedReload!())

test('새 버전이 없으면 아무것도 그리지 않는다', () => {
  sw.needRefresh = false
  const { container } = render(<UpdateNotice beforeReload={async () => {}} />)
  expect(container.innerHTML).toBe('')
})

test('새 버전이 기다리면 알리고, 저절로 바꾸지 않는다', () => {
  const beforeReload = vi.fn(async () => {})
  const { container } = render(<UpdateNotice beforeReload={beforeReload} />)

  expect(container.querySelector('.update-notice')?.textContent).toContain('새 버전이 있어요')
  expect(button()).toBeTruthy()
  expect(beforeReload).not.toHaveBeenCalled()
  expect(sw.update).not.toHaveBeenCalled()
})

test('새로고침: 저장이 끝난 뒤에야 새 버전으로 바꾸고 다시 연다', async () => {
  let saved = () => {}
  render(<UpdateNotice beforeReload={() => new Promise<void>((resolve) => (saved = resolve))} />)

  await userEvent.click(button())
  expect(sw.update).not.toHaveBeenCalled()
  await act(async () => saved())
  expect(sw.update).toHaveBeenCalledTimes(1)
  expect(reload).not.toHaveBeenCalled()

  // 다시 열기 직전에도, 그사이에 친 글을 저장한다
  await takeOver()
  expect(reload).not.toHaveBeenCalled()
  await act(async () => saved())
  expect(reload).toHaveBeenCalledTimes(1)
})

test('저장에 실패하면 바꾸지도 다시 열지도 않고 알린다. 다시 누르면 다시 해 본다', async () => {
  const beforeReload = vi.fn(async () => {})
  beforeReload.mockRejectedValueOnce(new Error('저장 실패'))
  render(<UpdateNotice beforeReload={beforeReload} />)

  await userEvent.click(button())
  expect(screen.getByRole('alert').textContent).toBe(failureText)
  expect(sw.update).not.toHaveBeenCalled()
  expect(reload).not.toHaveBeenCalled()

  await userEvent.click(button())
  expect(screen.queryByRole('alert')).toBeNull()
  expect(sw.update).toHaveBeenCalledTimes(1)
})

test('누르지 않은 탭은 새 버전이 넘겨받아도 그대로 있고, 그 탭의 버튼으로 저장하고 다시 연다', async () => {
  const beforeReload = vi.fn(async () => {})
  render(<UpdateNotice beforeReload={beforeReload} />)

  await takeOver()
  expect(beforeReload).not.toHaveBeenCalled()
  expect(reload).not.toHaveBeenCalled()
  expect(screen.getByRole('status').textContent).toBe('새 버전이 있어요')

  // 새 버전은 이미 넘겨받았으므로 바로 다시 연다
  await userEvent.click(button())
  expect(beforeReload).toHaveBeenCalledTimes(1)
  expect(reload).toHaveBeenCalledTimes(1)
  expect(sw.update).not.toHaveBeenCalled()
})

test('눌렀어도 저장에 실패한 탭은, 다른 탭에서 바꿔도 다시 열지 않는다', async () => {
  const beforeReload = vi.fn(async () => {})
  beforeReload.mockRejectedValueOnce(new Error('저장 실패'))
  render(<UpdateNotice beforeReload={beforeReload} />)

  await userEvent.click(button())
  await takeOver()
  expect(beforeReload).toHaveBeenCalledTimes(1)
  expect(reload).not.toHaveBeenCalled()
})

test('누른 탭에서 다시 열기 직전의 저장이 실패하면 알리고, 버튼으로 다시 연다', async () => {
  const beforeReload = vi.fn(async () => {})
  render(<UpdateNotice beforeReload={beforeReload} />)
  await userEvent.click(button())

  beforeReload.mockRejectedValueOnce(new Error('저장 실패'))
  await takeOver()
  expect(screen.getByRole('alert').textContent).toBe(failureText)
  expect(reload).not.toHaveBeenCalled()

  await userEvent.click(button())
  expect(reload).toHaveBeenCalledTimes(1)
})

test('서비스 워커가 맡지 않은 페이지에서는 저장하고, 새 버전이 켜진 뒤에 직접 다시 연다', async () => {
  const waiting = Object.assign(new EventTarget(), { state: 'installed' })
  const change = (state: string) =>
    act(async () => {
      waiting.state = state
      waiting.dispatchEvent(new Event('statechange'))
    })
  setController(null, waiting)
  let saved = () => {}
  render(<UpdateNotice beforeReload={() => new Promise<void>((resolve) => (saved = resolve))} />)

  await userEvent.click(button())
  expect(sw.update).not.toHaveBeenCalled()
  await act(async () => saved())
  expect(sw.update).toHaveBeenCalledTimes(1)
  // 켜지기 전에 다시 열면 옛 버전이 열린다
  await change('activating')
  expect(reload).not.toHaveBeenCalled()
  await change('activated')
  // 다시 열기 직전에 한 번 더 저장한다
  expect(reload).not.toHaveBeenCalled()
  await act(async () => saved())
  expect(reload).toHaveBeenCalledTimes(1)
})

test('서비스 워커가 맡지 않은 페이지에서도, 새 버전이 켜지는 동안 친 글까지 저장하고 다시 연다', async () => {
  const waiting = Object.assign(new EventTarget(), { state: 'installed' })
  setController(null, waiting)
  const stored: string[] = []
  const autosave = createAutosave(async (text) => void stored.push(text))
  onTestFinished(() => autosave.dispose())
  let storedAtReload: string[] = []
  reload.mockImplementationOnce(() => (storedAtReload = [...stored]))
  render(<UpdateNotice beforeReload={saveEverything} />)

  autosave.change('누르기 전')
  await userEvent.click(button())
  expect(stored).toEqual(['누르기 전'])
  autosave.change('켜지는 동안')
  await act(async () => {
    waiting.state = 'activated'
    waiting.dispatchEvent(new Event('statechange'))
  })
  expect(reload).toHaveBeenCalledTimes(1)
  expect(storedAtReload).toEqual(['누르기 전', '켜지는 동안'])
})

test('서비스 워커가 맡지 않은 페이지에서 다시 열기 직전의 저장이 실패하면 알리고, 다시 누르면 다시 연다', async () => {
  setController(null)
  const beforeReload = vi.fn(async () => {})
  beforeReload.mockResolvedValueOnce().mockRejectedValueOnce(new Error('저장 실패'))
  render(<UpdateNotice beforeReload={beforeReload} />)

  await userEvent.click(button())
  expect(screen.getByRole('alert').textContent).toBe(failureText)
  expect(reload).not.toHaveBeenCalled()
  await userEvent.click(button())
  expect(reload).toHaveBeenCalledTimes(1)
})

test('서비스 워커가 맡지 않은 페이지에서 기다리는 것이 없으면 저장한 뒤 바로 다시 연다', async () => {
  setController(null)
  render(<UpdateNotice beforeReload={async () => {}} />)

  await userEvent.click(button())
  expect(reload).toHaveBeenCalledTimes(1)
})

const WAITING_TEXT = '하던 일을 마치면 새로고침할게요'
const status = () => screen.getByRole('status').textContent
const locked = () => (button() as HTMLButtonElement).disabled

function installed() {
  const waiting = Object.assign(new EventTarget(), { state: 'installed' })
  const change = (state: string) =>
    act(async () => {
      waiting.state = state
      waiting.dispatchEvent(new Event('statechange'))
    })
  return { waiting, change }
}

test('누르면 끝날 때까지 알리고 버튼을 잠근다', async () => {
  const { waiting, change } = installed()
  setController({}, waiting)
  let saved = () => {}
  render(<UpdateNotice beforeReload={() => new Promise<void>((resolve) => (saved = resolve))} />)
  expect(locked()).toBe(false)

  await userEvent.click(button())
  expect(status()).toBe(WAITING_TEXT)
  expect(locked()).toBe(true)
  await act(async () => saved())
  // 새 버전이 켜지기를 기다리는 동안에도 잠겨 있다
  expect(locked()).toBe(true)
  await takeOver()
  await change('activated')
  expect(locked()).toBe(true)
  await act(async () => saved())
  expect(reload).toHaveBeenCalledTimes(1)
  expect(status()).toBe(WAITING_TEXT)
})

test.each(['누르자마자', '새 버전이 켜진 뒤'])('%s 저장에 실패하면 원래 안내로 돌아간다', async (when) => {
  const { waiting } = installed()
  setController({}, waiting)
  const beforeReload = vi.fn(async () => {})
  if (when === '누르자마자') beforeReload.mockRejectedValueOnce(new Error('저장 실패'))
  else beforeReload.mockResolvedValueOnce().mockRejectedValueOnce(new Error('저장 실패'))
  render(<UpdateNotice beforeReload={beforeReload} />)

  await userEvent.click(button())
  if (when !== '누르자마자') await takeOver()
  expect(status()).toBe('새 버전이 있어요')
  expect(screen.getByRole('alert').textContent).toBe(failureText)
  expect(locked()).toBe(false)
})

test('새 버전이 켜졌다는 알림이 바꾸라는 요청보다 먼저 끝나도 한 번 다시 연다', async () => {
  const { waiting, change } = installed()
  setController({}, waiting)
  let sent = () => {}
  sw.update.mockImplementationOnce(() => new Promise<void>((resolve) => (sent = resolve)))
  render(<UpdateNotice beforeReload={async () => {}} />)

  await userEvent.click(button())
  await takeOver()
  await change('activated')
  await act(async () => sent())
  expect(reload).toHaveBeenCalledTimes(1)
})

test('기다리던 새 버전이 버려지면 버튼을 풀고, 나중에 저절로 다시 열지 않는다', async () => {
  const { waiting, change } = installed()
  setController({}, waiting)
  render(<UpdateNotice beforeReload={async () => {}} />)

  await userEvent.click(button())
  await change('redundant')
  expect(status()).toBe('새 버전이 있어요')
  expect(locked()).toBe(false)
  await takeOver()
  expect(reload).not.toHaveBeenCalled()
})

test('바꿀 새 버전이 없으면 잠가 두지 않는다', async () => {
  render(<UpdateNotice beforeReload={async () => {}} />)
  await userEvent.click(button())
  expect(locked()).toBe(false)
})

test('새 버전이 켜졌는데 알림이 오지 않으면 직접 다시 연다', async () => {
  const { waiting, change } = installed()
  setController({}, waiting)
  render(<UpdateNotice beforeReload={async () => {}} />)

  await userEvent.click(button())
  await change('activated')
  expect(reload).toHaveBeenCalledTimes(1)
})

test('새 버전으로 바꾸라는 요청이 실패하면 버튼을 푼다', async () => {
  sw.update.mockRejectedValueOnce(new Error('등록 실패'))
  render(<UpdateNotice beforeReload={async () => {}} />)
  await userEvent.click(button())
  expect(locked()).toBe(false)
  expect(status()).toBe('새 버전이 있어요')
})

/** 히스토리가 움직였다. 브라우저는 그때 아직 끝나지 않은 새로고침을 그만둔다 */
const moveHistory = () => act(async () => void window.dispatchEvent(new PopStateEvent('popstate')))

test.each(['이미 넘겨받은 탭', '누른 탭이 알림을 받음', '서비스 워커가 맡지 않은 페이지'])(
  '히스토리가 움직여 새로고침이 취소되면 저장하고 다시 새로고침한다: %s',
  async (where) => {
    if (where === '서비스 워커가 맡지 않은 페이지') setController(null)
    const beforeReload = vi.fn(async () => {})
    render(<UpdateNotice beforeReload={beforeReload} />)
    if (where === '이미 넘겨받은 탭') await takeOver()
    await userEvent.click(button())
    if (where === '누른 탭이 알림을 받음') await takeOver()
    expect(reload).toHaveBeenCalledTimes(1)

    for (const times of [2, 3]) {
      const saves = beforeReload.mock.calls.length
      await moveHistory()
      expect(beforeReload).toHaveBeenCalledTimes(saves + 1)
      expect(reload).toHaveBeenCalledTimes(times)
    }
  },
)

test('취소된 새로고침을 다시 하려다 저장에 실패하면 버튼을 풀고 알린다', async () => {
  setController(null)
  const beforeReload = vi.fn(async () => {})
  render(<UpdateNotice beforeReload={beforeReload} />)
  await userEvent.click(button())

  beforeReload.mockRejectedValueOnce(new Error('저장 실패'))
  await moveHistory()
  expect(reload).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('alert').textContent).toBe(failureText)
  expect(locked()).toBe(false)
})

test('새로고침하기 전의 히스토리 이동에는 새로고침하지 않는다', async () => {
  render(<UpdateNotice beforeReload={async () => {}} />)
  await moveHistory()
  expect(reload).not.toHaveBeenCalled()
})
