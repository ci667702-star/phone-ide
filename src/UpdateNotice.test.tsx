import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { RegisterSWOptions } from 'vite-plugin-pwa/types'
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

beforeEach(() => {
  sw.needRefresh = true
  sw.update.mockClear()
  reload.mockClear()
  vi.stubGlobal('location', { reload })
})
afterEach(() => vi.unstubAllGlobals())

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

test('다른 탭에서 바꾼 뒤 저장에 실패하면 다시 열지 않고, 버튼으로 다시 연다', async () => {
  // 누른 적 없는 탭에서도 새 버전이 넘겨받으면 여기로 온다
  const beforeReload = vi.fn(async () => {})
  beforeReload.mockRejectedValueOnce(new Error('저장 실패'))
  render(<UpdateNotice beforeReload={beforeReload} />)

  await takeOver()
  expect(screen.getByRole('alert').textContent).toBe(failureText)
  expect(reload).not.toHaveBeenCalled()

  // 새 버전은 이미 넘겨받았으므로 바로 다시 연다
  await userEvent.click(button())
  expect(reload).toHaveBeenCalledTimes(1)
  expect(sw.update).not.toHaveBeenCalled()
})
