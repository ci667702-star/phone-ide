// 앱을 사용자처럼 다루는 테스트의 도구. import하면 테스트마다 새 가짜 깃허브(gh)와 사용자(user)를 준비하고,
// 끝날 때 콘솔에 아무것도 찍히지 않았는지 확인한다
import { EditorView } from '@codemirror/view'
import { act, cleanup, configure, render, screen, waitFor } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { StrictMode } from 'react'
import { createFakeGitHub, type FakeFiles, type FakeGitHub } from '../dev/fakeGitHub'
import { App } from './App'
import type { GitHub } from './github/client'
import { listDrafts, saveWorkspace, setToken } from './store/db'
import { openWorkspace } from './store/workspace'

export const TOKEN = 'github_pat_good'
export const BAD_TOKEN = '토큰이 맞지 않거나 만료됐어요'
export const NOT_SAVED = '폰에 저장하지 못했어요. 이 화면을 닫지 마세요'

export const A = 'src/main/java/com/example/apco/A.java'
export const B = 'src/main/java/com/example/apco/B.java'
export const files: FakeFiles = {
  'build.gradle': 'plugins {}\n',
  gradlew: { mode: '100755', content: '#!/bin/sh\n' },
  [A]: 'class A {}\n',
  [B]: 'class B {}\n',
}

const consoleMethods = ['log', 'info', 'warn', 'error', 'debug'] as const

// Node의 함수라 DOM 타입에는 없다
declare function setImmediate(run: () => void): void

// Testing Library는 누르거나 찾을 때마다 setTimeout(0)으로 한 번 쉬는데, 윈도우에서는 그때마다 15ms가 걸린다.
// IndexedDB와 React의 일은 setImmediate로 이어지므로, 시간 대신 그것을 돌려 앱이 하던 일을 마치게 한다.
// 앱은 가장 오래 걸려도 8번 만에 할 일을 마치지만, 늦게 온 결과도 드러나게 넉넉히 돌린다
configure({
  async asyncWrapper(run) {
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const before = env.IS_REACT_ACT_ENVIRONMENT
    env.IS_REACT_ACT_ENVIRONMENT = false
    try {
      const result = await run()
      for (let i = 0; i < 50; i++) await new Promise<void>((resolve) => setImmediate(resolve))
      return result
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = before
    }
  },
})

export let gh: FakeGitHub
export let user: UserEvent

beforeEach(() => {
  gh = createFakeGitHub({
    'me/apco': { dev: files, main: files, 'phone/x': files },
    'me/solo': { main: { 'README.md': '# solo\n' } },
    'me/empty': {},
  })
  user = userEvent.setup({ delay: null })
  for (const method of consoleMethods) vi.spyOn(console, method)
})

afterEach(() => {
  cleanup()
  const printed = consoleMethods.flatMap((method) => vi.mocked(console[method]).mock.calls)
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, 'storage')
  // React 경고도, 토큰도 콘솔에 남지 않아야 한다
  expect(printed).toEqual([])
})

/** main.tsx처럼 StrictMode 안에서 연다 */
export function openApp(makeGitHub: (token: string) => GitHub = () => gh) {
  return render(
    <StrictMode>
      <App makeGitHub={makeGitHub} />
    </StrictMode>,
  )
}

/** 토큰을 넣고 me/apco를 연 적이 있는 폰 */
export async function usedPhone({ branch = 'main', openFile }: { branch?: string; openFile?: string } = {}) {
  await setToken(TOKEN)
  await saveWorkspace(await openWorkspace(gh, { fullName: 'me/apco', defaultBranch: 'main' }, branch))
  if (openFile) localStorage.setItem('phone-ide:open', JSON.stringify(['me/apco', openFile]))
}

export const tap = async (name: string | RegExp) => user.click(await screen.findByRole('button', { name }))
export const tokenField = () => screen.findByLabelText<HTMLInputElement>('만든 토큰 붙여넣기')
export const search = () => screen.findByLabelText('파일 이름이나 경로 검색')
export const listIsOpen = () => screen.queryByLabelText('파일 이름이나 경로 검색') !== null
export const unsynced = () => screen.findAllByRole('img', { name: '커밋 안 됨' })
export const rows = () => screen.queryAllByRole('listitem').map((row) => row.textContent)
export const alerts = () => screen.queryAllByRole('alert').map((alert) => alert.textContent)

/** 누르고 답을 기다리는 줄 */
export const busyRows = () => [...document.querySelectorAll('[aria-busy="true"]')].map((row) => row.textContent)

export async function connect(token = TOKEN) {
  await user.click(await tokenField())
  await user.paste(token)
  await tap('연결하기')
}

/** 화면에 보이는 편집기에 이 내용이 들어올 때까지 기다린다 */
export function editorWith(text: string): Promise<EditorView> {
  return waitFor(() => {
    const view = EditorView.findFromDOM(screen.getByRole('textbox', { name: '코드 편집기' }))!
    expect(view.state.sliceDoc()).toBe(text)
    return view
  })
}

/** 목록에서 파일을 눌러 연다 */
export async function openFile(path: string, text: string) {
  if (!listIsOpen()) await tap('파일 목록')
  await tap(new RegExp(`${path.split('/').at(-1)}`))
  return editorWith(text)
}

/** 폰에 저장된 초안의 내용이 이렇게 될 때까지 기다린다 */
export function expectSaved(...texts: string[]) {
  return waitFor(async () => expect((await listDrafts('me/apco', 'main')).map((d) => d.text)).toEqual(texts))
}

/** 앱이 하던 일을 마칠 틈을 준다. 버려야 할 결과가 정말 버려지는지 볼 때 쓴다 */
export const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)))

export function type(view: EditorView, text: string) {
  view.dispatch({ changes: { from: view.state.doc.length, insert: text } })
}

/** 다른 앱으로 넘어간다. 자동 저장이 기다리지 않고 저장한다 */
export const leavePage = () => window.dispatchEvent(new Event('pagehide'))

const OUTSIDE = '앱을 열기 전의 페이지'

/** 다른 페이지에서 앱으로 온 폰. openApp보다 먼저 부른다 */
export async function comeFromAnotherPage() {
  // 앞 테스트의 화면이 거두던 히스토리 항목이 있으면 끝나기를 기다린다
  await settle()
  history.pushState(OUTSIDE, '')
  history.pushState(null, '')
}

/** 폰의 뒤로 가기를 누른다. 앱을 나갔으면 true */
export async function pressBack(): Promise<boolean> {
  // 사람은 바뀐 화면을 보고 누른다. 그때쯤이면 앱이 닫힌 화면의 히스토리 항목을 거둔 뒤다
  await settle()
  history.back()
  await settle()
  return history.state === OUTSIDE
}

/** 이 글자로 시작하는 버튼이 그려진 바로 그때, React가 effect를 실행하기도 전에 누른다 */
export function tapOnceDrawn(text: string) {
  const observer = new MutationObserver(() => {
    const button = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.startsWith(text))
    if (!button) return
    observer.disconnect()
    button.click()
  })
  observer.observe(document.body, { childList: true, subtree: true })
}

/** 폰에 아무것도 쓰지 못하게 한다. store를 주면 그 저장소에만 */
export function breakStorage(store?: string) {
  const { put } = IDBObjectStore.prototype
  return vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
    if (store && store !== this.name) return put.apply(this, args)
    throw new DOMException('가득 찼다', 'QuotaExceededError')
  })
}

export interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T): void
  reject(error: Error): void
}

/** 테스트가 정한 때에 끝나는 요청 */
export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}
