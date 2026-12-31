// 변경 화면 테스트의 도구. 앱 전체를 가짜 깃허브에 붙이고, 진짜 commitDrafts와 세션과 자동 저장을 거친다.
// import하면 테스트마다 새 가짜 깃허브(gh)와 사용자(user)를 준비하고, 끝날 때 콘솔에 아무것도 찍히지 않았는지 확인한다
import { EditorView } from '@codemirror/view'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { StrictMode } from 'react'
import type { MockInstance } from 'vitest'
import { createFakeGitHub, type FakeFiles, type FakeGitHub } from '../../dev/fakeGitHub'
import { App } from '../App'
import type { GitHub } from '../github/client'
import { putDraft, saveWorkspace, setToken, type Draft } from '../store/db'

export const BAD_TOKEN = '토큰이 맞지 않거나 만료됐어요'
export const NOT_SAVED = '폰에 저장하지 못했어요. 이 화면을 닫지 마세요'
export const CONFLICT = '그사이 브랜치가 바뀌었어요. 새 브랜치에 커밋해 주세요'
export const REJECTED = '이 브랜치에는 바로 커밋할 수 없어요. 새 브랜치에 커밋해 주세요'
export const NAME_TAKEN = '이미 있는 브랜치예요. 다른 이름을 써 주세요'
export const BAD_NAME = '쓸 수 없는 브랜치 이름이에요'
export const NAME_REFUSED = '깃허브가 이 브랜치를 받지 않았어요. 이름을 바꾸거나 레포의 규칙을 확인해 주세요'
export const UNCONFIRMED = '인터넷이 끊겨 커밋됐는지 확인하지 못했어요. 코드는 폰에 남아 있어요'
export const MAYBE_LANDED =
  '조금 전 커밋이 이미 올라갔을 수 있어요. 깃허브에서 확인하거나 새 브랜치 이름으로 커밋해 주세요'
export const PR_REFUSED =
  'PR을 만들지 못했어요. 이 브랜치의 PR이 이미 있는지, main 브랜치가 아직 있는지 확인해 주세요'

export const A = 'src/main/java/com/example/apco/A.java'
export const B = 'src/main/java/com/example/apco/B.java'
export const files: FakeFiles = {
  gradlew: { mode: '100755', content: '#!/bin/sh\n' },
  [A]: 'class A {}\n',
  [B]: 'class B {}\n',
}

const consoleMethods = ['log', 'info', 'warn', 'error', 'debug'] as const

export let gh: FakeGitHub
export let user: UserEvent
/** 가로채지 않은 진짜 request */
let sendToGitHub: GitHub['request']
export let request: MockInstance<GitHub['request']>

beforeEach(() => {
  gh = createFakeGitHub({ 'me/apco': { main: files, 'phone/x': files, dev: files }, 'me/solo': { main: files } })
  sendToGitHub = gh.request
  request = vi.spyOn(gh, 'request')
  user = userEvent.setup({ delay: null })
  for (const method of consoleMethods) vi.spyOn(console, method)
})

afterEach(() => {
  cleanup()
  const printed = consoleMethods.flatMap((method) => vi.mocked(console[method]).mock.calls)
  vi.restoreAllMocks()
  vi.useRealTimers()
  expect(printed).toEqual([])
})

export type StoredDraft = Pick<Draft, 'path' | 'baseText' | 'text'> & Partial<Draft>

type Phone = { branch?: string; base?: string; open?: string; drafts?: StoredDraft[] }

/** me/apco를 연 적이 있는 폰. open은 마지막에 열었던 파일이다 */
export async function usedPhone({ branch = 'main', base, open, drafts = [] }: Phone = {}) {
  await setToken('github_pat_good')
  await saveWorkspace({ repo: 'me/apco', branch, defaultBranch: 'main', base, tree: await gh.loadTree('me/apco', branch) })
  for (const draft of drafts) await putDraft({ repo: 'me/apco', branch, mode: '100644', ...draft })
  if (open) localStorage.setItem('phone-ide:open', JSON.stringify(['me/apco', open]))
}

const renderApp = () =>
  render(
    <StrictMode>
      <App makeGitHub={() => gh} />
    </StrictMode>,
  )

/** usedPhone에서 앱을 연다 */
export async function openApp(phone?: Phone) {
  await usedPhone(phone)
  return renderApp()
}

/** 앱을 껐다 켠다. 폰에 적어 둔 것만 남는다 */
export function restartApp() {
  cleanup()
  return renderApp()
}

export const editedA: StoredDraft = { path: A, baseText: 'class A {}\n', text: 'class A { int a; }\n' }
export const editedB: StoredDraft = { path: B, baseText: 'class B {}\n', text: 'class B { int b; }\n' }

/** 지금 누를 수 있는 버튼. Testing Library는 다른 화면에 덮여 inert인 것도 찾으므로 뺀다 */
export function button(name: string | RegExp): HTMLButtonElement | null {
  const found = screen.queryAllByRole<HTMLButtonElement>('button', { name }).filter((el) => !el.closest('[inert]'))
  expect(found.length).toBeLessThan(2)
  return found[0] ?? null
}
export const findButton = (name: string | RegExp) =>
  waitFor(() => {
    const found = button(name)
    if (!found) throw new Error(`누를 수 있는 버튼이 없다: ${name}`)
    return found
  })
export const tap = async (name: string | RegExp) => user.click(await findButton(name))
export const alerts = () => screen.queryAllByRole('alert').map((alert) => alert.textContent)
export const listIsOpen = () => screen.queryByLabelText('파일 이름이나 경로 검색') !== null

/** 화면에 있는 편집기에 이 내용이 들어올 때까지 기다린다 */
export function editorWith(text: string): Promise<EditorView> {
  return waitFor(() => {
    const view = EditorView.findFromDOM(screen.getByRole('textbox', { name: '코드 편집기' }))!
    expect(view.state.sliceDoc()).toBe(text)
    return view
  })
}

export function type(view: EditorView, text: string) {
  view.dispatch({ changes: { from: view.state.doc.length, insert: text } })
}

/** 다른 앱으로 넘어간다. 자동 저장이 기다리지 않고 저장한다 */
export const leavePage = () => window.dispatchEvent(new Event('pagehide'))

/** 앱이 하던 일을 마칠 틈을 준다 */
export const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)))

/** 폰의 이 저장소에는 쓰지 못하게 한다. mockRestore를 부르면 다시 쓸 수 있다 */
export function breakStorage(store: string) {
  const { put } = IDBObjectStore.prototype
  return vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
    if (this.name === store) throw new DOMException('가득 찼다', 'QuotaExceededError')
    return put.apply(this, args)
  })
}

/** 폰에서 초안을 읽는 바로 그때 act를 부른다 */
export function whileReading(act: () => void) {
  const { getAll } = IDBObjectStore.prototype
  vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementationOnce(function (this: IDBObjectStore, query) {
    act()
    return getAll.call(this, query)
  })
}

/** 돌려받은 함수를 부를 때까지 폰의 저장소를 붙들어, 초안을 읽고 쓰는 일이 모두 기다리게 한다 */
export async function stallDrafts(): Promise<() => void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('phone-ide')
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
  const tx = db.transaction('drafts', 'readwrite')
  tx.oncomplete = () => db.close()
  let stalled = true
  // 요청이 이어지는 동안에는 트랜잭션이 끝나지 않고, 뒤의 트랜잭션은 시작하지 못한다
  const keepBusy = () => {
    if (stalled) tx.objectStore('drafts').count().onsuccess = keepBusy
  }
  keepBusy()
  const release = () => void (stalled = false)
  onTestFinished(release)
  return release
}

export const changesScreen = () => screen.queryByRole('region', { name: /^변경/ })
export const changes = () => within(changesScreen()!)

export async function openChanges(name: string | RegExp = /^변경 \d+$/) {
  await tap(name)
  await waitFor(() => expect(changesScreen()).not.toBeNull())
}

export async function closeChanges() {
  await user.click(changes().getByRole('button', { name: '닫기' }))
  await waitFor(() => expect(changesScreen()).toBeNull())
}

const nameOf = (item: HTMLElement) => item.querySelector('.file-name')!.textContent
export const changedNames = () => changes().queryAllByRole('listitem').map(nameOf)

/** 변경 화면에서 이 파일의 칸 */
const itemOf = (name: string) => changes().getAllByRole('listitem').find((item) => nameOf(item) === name)!
export const change = (name: string) => within(itemOf(name))
export const diffOf = (name: string) => Array.from(itemOf(name).querySelectorAll('tr'), (row) => row.textContent)

/** 변경 화면에서 이 파일을 확인까지 거쳐 되돌린다 */
export async function discard(name: string) {
  await user.click(change(name).getByRole('button', { name: '되돌리기' }))
  await user.click(change(name).getByRole('button', { name: '되돌리기' }))
}

export const message = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: '커밋 메시지' })
export const newBranch = () => screen.getByRole<HTMLInputElement>('textbox', { name: '새 브랜치 이름' })
export const toNew = () => screen.getByRole<HTMLInputElement>('radio', { name: '새 브랜치' })
export const toCurrent = () => screen.getByRole<HTMLInputElement>('radio', { name: /^지금 브랜치에 바로/ })
export const commitButton = () => button('커밋하기')!

export async function fill(field: HTMLElement, text: string) {
  await user.clear(field)
  if (!text) return
  await user.click(field)
  await user.paste(text)
}

export const committedTo = (branch: string) => screen.findByText(`${branch} 브랜치에 커밋했어요`)

/** 지금까지 보낸 이 요청들. 'POST git/refs'처럼 부른다 */
export const sent = (step: string) =>
  request.mock.calls.filter(([method, path]) => `${method} ${path.replace('/repos/me/apco/', '')}` === step)

/** 이 요청만 handle이 맡는다. send를 부르면 깃허브에 전해진다 */
export function intercept(step: string, handle: (send: () => Promise<unknown>) => Promise<unknown>) {
  request.mockImplementation((async (method: string, path: string, body?: unknown) => {
    const send = () => sendToGitHub(method, path, body)
    return `${method} ${path.replace('/repos/me/apco/', '')}` === step ? handle(send) : send()
  }) as GitHub['request'])
}

export const stopIntercepting = () => request.mockImplementation(sendToGitHub)

/** 이 요청을 붙잡아, 돌려받은 함수를 부를 때까지 올리는 중으로 둔다 */
export function hold(step: string): () => void {
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  intercept(step, async (send) => {
    await released
    return send()
  })
  return release
}

/** 깃허브에서 이 브랜치의 파일 내용 */
export async function onGitHub(branch: string, path: string) {
  const { entries } = await gh.loadTree('me/apco', branch)
  return gh.readFile('me/apco', entries.find((entry) => entry.path === path)!)
}

export const text = (text: string) => ({ kind: 'text', text })

/** A.java를 연 채로 변경 화면에서 메시지까지 적는다 */
export async function readyToCommit({ branch, base, drafts = [editedA] }: Omit<Phone, 'open'> = {}) {
  await openApp({ branch, base, open: A, drafts })
  const view = await editorWith(drafts.find((draft) => draft.path === A)?.text ?? 'class A {}\n')
  await openChanges()
  await fill(message(), '고침')
  return view
}
