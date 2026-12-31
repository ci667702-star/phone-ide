// 변경 화면, 커밋, PR. 앱 전체를 가짜 깃허브에 붙이고, 진짜 commitDrafts와 세션과 자동 저장을 거친다
import { undo } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { StrictMode } from 'react'
import type { MockInstance } from 'vitest'
import { createFakeGitHub, type FakeFiles, type FakeGitHub } from '../../dev/fakeGitHub'
import { App } from '../App'
import { ApiError, AuthError, NetworkError, type GitHub } from '../github/client'
import { getLastWorkspace, listDrafts, putDraft, saveWorkspace, setToken, type Draft } from '../store/db'
import { isBranchName } from './useCommit'

const BAD_TOKEN = '토큰이 맞지 않거나 만료됐어요'
const NOT_SAVED = '폰에 저장하지 못했어요. 이 화면을 닫지 마세요'
const CONFLICT = '그사이 브랜치가 바뀌었어요. 새 브랜치에 커밋해 주세요'
const REJECTED = '이 브랜치에는 바로 커밋할 수 없어요. 새 브랜치에 커밋해 주세요'
const NAME_TAKEN = '이미 있는 브랜치예요. 다른 이름을 써 주세요'
const BAD_NAME = '쓸 수 없는 브랜치 이름이에요'
const NAME_REFUSED = '깃허브가 이 브랜치 이름을 받지 않았어요. 다른 이름을 써 주세요'
const UNCONFIRMED = '인터넷이 끊겨 커밋됐는지 확인하지 못했어요. 코드는 폰에 남아 있어요'
const MAYBE_LANDED =
  '조금 전 커밋이 이미 올라갔을 수 있어요. 깃허브에서 확인하거나 새 브랜치 이름으로 커밋해 주세요'
const PR_REFUSED = 'PR을 만들지 못했어요. 이 브랜치의 PR이 이미 있는지 확인해 주세요'

const A = 'src/main/java/com/example/apco/A.java'
const B = 'src/main/java/com/example/apco/B.java'
const files: FakeFiles = {
  gradlew: { mode: '100755', content: '#!/bin/sh\n' },
  [A]: 'class A {}\n',
  [B]: 'class B {}\n',
}

const consoleMethods = ['log', 'info', 'warn', 'error', 'debug'] as const

let gh: FakeGitHub
let user: UserEvent
/** 가로채지 않은 진짜 request */
let sendToGitHub: GitHub['request']
let request: MockInstance<GitHub['request']>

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

type StoredDraft = Pick<Draft, 'path' | 'baseText' | 'text'> & Partial<Draft>

/** me/apco를 연 적이 있는 폰에서 앱을 연다. open은 마지막에 열었던 파일이다 */
async function openApp({ branch = 'main', open, drafts = [] }: { branch?: string; open?: string; drafts?: StoredDraft[] } = {}) {
  await setToken('github_pat_good')
  await saveWorkspace({ repo: 'me/apco', branch, defaultBranch: 'main', tree: await gh.loadTree('me/apco', branch) })
  for (const draft of drafts) await putDraft({ repo: 'me/apco', branch, mode: '100644', ...draft })
  if (open) localStorage.setItem('phone-ide:open', JSON.stringify(['me/apco', open]))
  return render(
    <StrictMode>
      <App makeGitHub={() => gh} />
    </StrictMode>,
  )
}

const editedA: StoredDraft = { path: A, baseText: 'class A {}\n', text: 'class A { int a; }\n' }
const editedB: StoredDraft = { path: B, baseText: 'class B {}\n', text: 'class B { int b; }\n' }

/** 지금 누를 수 있는 버튼. Testing Library는 다른 화면에 덮여 inert인 것도 찾으므로 뺀다 */
function button(name: string | RegExp): HTMLButtonElement | null {
  const found = screen.queryAllByRole<HTMLButtonElement>('button', { name }).filter((el) => !el.closest('[inert]'))
  expect(found.length).toBeLessThan(2)
  return found[0] ?? null
}
const findButton = (name: string | RegExp) =>
  waitFor(() => {
    const found = button(name)
    if (!found) throw new Error(`누를 수 있는 버튼이 없다: ${name}`)
    return found
  })
const tap = async (name: string | RegExp) => user.click(await findButton(name))
const alerts = () => screen.queryAllByRole('alert').map((alert) => alert.textContent)
const listIsOpen = () => screen.queryByLabelText('파일 이름이나 경로 검색') !== null

/** 화면에 있는 편집기에 이 내용이 들어올 때까지 기다린다 */
function editorWith(text: string): Promise<EditorView> {
  return waitFor(() => {
    const view = EditorView.findFromDOM(screen.getByRole('textbox', { name: '코드 편집기' }))!
    expect(view.state.sliceDoc()).toBe(text)
    return view
  })
}

function type(view: EditorView, text: string) {
  view.dispatch({ changes: { from: view.state.doc.length, insert: text } })
}

/** 다른 앱으로 넘어간다. 자동 저장이 기다리지 않고 저장한다 */
const leavePage = () => window.dispatchEvent(new Event('pagehide'))

/** 앱이 하던 일을 마칠 틈을 준다 */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)))

/** 폰에서 초안을 읽는 바로 그때 act를 부른다 */
function whileReading(act: () => void) {
  const { getAll } = IDBObjectStore.prototype
  vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementationOnce(function (this: IDBObjectStore, query) {
    act()
    return getAll.call(this, query)
  })
}

/** 돌려받은 함수를 부를 때까지 폰의 저장소를 붙들어, 초안을 읽고 쓰는 일이 모두 기다리게 한다 */
async function stallDrafts(): Promise<() => void> {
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

const changesScreen = () => screen.queryByRole('region', { name: /^변경/ })
const changes = () => within(changesScreen()!)

async function openChanges(name: string | RegExp = /^변경 \d+$/) {
  await tap(name)
  await waitFor(() => expect(changesScreen()).not.toBeNull())
}

async function closeChanges() {
  await user.click(changes().getByRole('button', { name: '닫기' }))
  await waitFor(() => expect(changesScreen()).toBeNull())
}

const nameOf = (item: HTMLElement) => item.querySelector('.file-name')!.textContent
const changedNames = () => changes().queryAllByRole('listitem').map(nameOf)

/** 변경 화면에서 이 파일의 칸 */
const itemOf = (name: string) => changes().getAllByRole('listitem').find((item) => nameOf(item) === name)!
const change = (name: string) => within(itemOf(name))
const diffOf = (name: string) => Array.from(itemOf(name).querySelectorAll('tr'), (row) => row.textContent)

/** 변경 화면에서 이 파일을 확인까지 거쳐 되돌린다 */
async function discard(name: string) {
  await user.click(change(name).getByRole('button', { name: '되돌리기' }))
  await user.click(change(name).getByRole('button', { name: '되돌리기' }))
}

const message = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: '커밋 메시지' })
const newBranch = () => screen.getByRole<HTMLInputElement>('textbox', { name: '새 브랜치 이름' })
const toNew = () => screen.getByRole<HTMLInputElement>('radio', { name: '새 브랜치' })
const toCurrent = () => screen.getByRole<HTMLInputElement>('radio', { name: /^지금 브랜치에 바로/ })
const commitButton = () => button('커밋하기')!

async function fill(field: HTMLElement, text: string) {
  await user.clear(field)
  if (!text) return
  await user.click(field)
  await user.paste(text)
}

const committedTo = (branch: string) => screen.findByText(`${branch} 브랜치에 커밋했어요`)

/** 지금까지 보낸 이 요청들. 'POST git/refs'처럼 부른다 */
const sent = (step: string) =>
  request.mock.calls.filter(([method, path]) => `${method} ${path.replace('/repos/me/apco/', '')}` === step)

/** 이 요청만 handle이 맡는다. send를 부르면 깃허브에 전해진다 */
function intercept(step: string, handle: (send: () => Promise<unknown>) => Promise<unknown>) {
  request.mockImplementation((async (method: string, path: string, body?: unknown) => {
    const send = () => sendToGitHub(method, path, body)
    return `${method} ${path.replace('/repos/me/apco/', '')}` === step ? handle(send) : send()
  }) as GitHub['request'])
}

const stopIntercepting = () => request.mockImplementation(sendToGitHub)

/** 이 요청을 붙잡아, 돌려받은 함수를 부를 때까지 올리는 중으로 둔다 */
function hold(step: string): () => void {
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  intercept(step, async (send) => {
    await released
    return send()
  })
  return release
}

/** 깃허브에서 이 브랜치의 파일 내용 */
async function onGitHub(branch: string, path: string) {
  const { entries } = await gh.loadTree('me/apco', branch)
  return gh.readFile('me/apco', entries.find((entry) => entry.path === path)!)
}

const text = (text: string) => ({ kind: 'text', text })

describe('변경 화면 열기', () => {
  test('고친 파일 수가 위쪽 줄에 보이고, 고친 것이 없으면 버튼이 없다', async () => {
    await openApp({ open: A, drafts: [editedB] })
    const view = await editorWith('class A {}\n')
    await findButton('변경 1')
    type(view, '// 고침')
    leavePage()
    await findButton('변경 2')
    await openChanges('변경 2')
    expect(changes().getByRole('heading', { name: '변경 2' })).toBeTruthy()
    await discard('A.java')
    await waitFor(() => expect(changedNames()).toEqual(['B.java']))
    await discard('B.java')
    await screen.findByText('고친 파일이 없어요')
    await closeChanges()
    expect(button(/^변경/)).toBeNull()
  })

  test('쓰자마자 열어도 마지막 글자까지 보인다', async () => {
    await openApp({ open: A, drafts: [editedA] })
    type(await editorWith(editedA.text), '// 마지막 글자')
    await openChanges('변경 1')
    expect(diffOf('A.java')).toContain('2+// 마지막 글자')
  })

  test('파일을 연 적이 없어도 목록에서 열고, 닫으면 목록으로 돌아온다', async () => {
    await openApp({ drafts: [editedA] })
    await openChanges('변경 1')
    expect(changedNames()).toEqual(['A.java'])
    // 가려진 목록은 누를 수 없다
    expect(screen.getByLabelText('파일 이름이나 경로 검색').closest('[inert]')).not.toBeNull()
    await closeChanges()
    expect(listIsOpen()).toBe(true)
    expect(screen.getByLabelText('파일 이름이나 경로 검색').closest('[inert]')).toBeNull()
  })

  test('닫으면 하던 편집기로 돌아온다', async () => {
    await openApp({ open: A, drafts: [editedA] })
    const view = await editorWith(editedA.text)
    await openChanges()
    // 가려진 편집기에는 글자를 칠 수 없지만, 없애지는 않는다
    expect(view.dom.closest('[inert]')).not.toBeNull()
    await closeChanges()
    expect(view.dom.closest('[inert]')).toBeNull()
    expect(await editorWith(editedA.text)).toBe(view)
  })

  test.each([
    ['편집기에서', false],
    ['목록에서', true],
  ])('저장하지 못하면 %s 열지 않고 파일에 남는다', async (_, fromList) => {
    await openApp({ open: A, drafts: [editedB] })
    const view = await editorWith('class A {}\n')
    await findButton('변경 1')
    if (fromList) await tap('파일 목록')
    const broken = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('가득 찼다', 'QuotaExceededError')
    })
    type(view, '// 여기에만 있다')
    await tap('변경 1')
    await screen.findByText(NOT_SAVED)
    await settle()
    expect(changesScreen()).toBeNull()
    expect(listIsOpen()).toBe(false)
    expect(await editorWith('class A {}\n// 여기에만 있다')).toBe(view)

    broken.mockRestore()
    await openChanges('변경 1')
    expect(changedNames()).toEqual(['A.java', 'B.java'])
  })

  test('폰의 저장소를 읽지 못하면 목록에서 알리고, 다시 누르면 연다', async () => {
    await openApp({ open: A, drafts: [editedA] })
    await editorWith(editedA.text)
    await findButton('변경 1')
    const broken = vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(() => {
      throw new DOMException('실패', 'UnknownError')
    })
    await tap('변경 1')
    await screen.findByText('문제가 생겼어요')
    expect(changesScreen()).toBeNull()
    broken.mockRestore()
    await tap('변경 1')
    await waitFor(() => expect(changedNames()).toEqual(['A.java']))
  })

  test('변경 화면을 열면 여는 중이던 파일은 열지 않는다', async () => {
    await openApp({ open: A, drafts: [editedA] })
    const view = await editorWith(editedA.text)
    let arrive!: () => void
    vi.spyOn(gh, 'readFile').mockReturnValueOnce(
      new Promise((resolve) => (arrive = () => resolve({ kind: 'text', text: 'class B {}\n' }))),
    )
    await tap('파일 목록')
    await tap(/B\.java/)
    await tap('변경 1')
    await waitFor(() => expect(changesScreen()).not.toBeNull())
    arrive()
    await settle()
    expect(changesScreen()).not.toBeNull()
    expect(await editorWith(editedA.text)).toBe(view)
  })
})

test('변경 화면이 뜨기 전에 다른 것을 누르면 나중에 누른 쪽만 열린다', async () => {
  await openApp({ open: A, drafts: [editedA] })
  await editorWith(editedA.text)
  await findButton('변경 1')
  whileReading(() => button('파일 목록')!.click())
  await tap('변경 1')
  await settle()
  expect(listIsOpen()).toBe(true)
  expect(changesScreen()).toBeNull()
})

test('첫 파일을 여는 중에 변경 화면을 열었다 닫으면, 빈 화면이 아니라 목록이 보인다', async () => {
  vi.spyOn(gh, 'readFile').mockReturnValue(new Promise(() => {}))
  await openApp({ open: A, drafts: [editedB] })
  await openChanges('변경 1')
  await closeChanges()
  expect(listIsOpen()).toBe(true)
  expect(button(/B\.java/)).not.toBeNull()
})

describe('바뀐 줄', () => {
  test('추가는 +, 삭제는 -를 붙여 색 없이도 구분된다', async () => {
    const baseText = 'class A {\n  int id;\n  String title;\n}\n'
    await openApp({ drafts: [{ path: A, baseText, text: baseText.replace('title', 'name') }] })
    await openChanges()
    expect(diffOf('A.java')).toEqual(['1 class A {', '2   int id;', '3-  String title;', '3+  String name;', '4 }'])
  })

  test('경로순으로 이름, 마지막 두 폴더, 바뀐 줄 수를 보여준다', async () => {
    const added: StoredDraft = { path: 'Z.md', baseText: null, text: 'z\n' }
    await openApp({ drafts: [added, { ...editedB, text: 'class B {}\n// 1\n// 2\n' }, editedA] })
    await openChanges('변경 3')
    // 대문자가 소문자보다 앞이다
    expect(changedNames()).toEqual(['Z.md', 'A.java', 'B.java'])
    expect(change('A.java').getByText('+1 -1')).toBeTruthy()
    expect(change('A.java').getByText('…/example/apco')).toBeTruthy()
    expect(change('B.java').getByText('+2 -0')).toBeTruthy()
    expect(change('Z.md').getByText('새 파일')).toBeTruthy()
  })

  test('새 파일은 모든 줄이 +이고, 빈 파일도 나온다', async () => {
    await openApp({
      drafts: [
        { path: 'New.java', baseText: null, text: 'class New {\n}' },
        { path: 'empty.txt', baseText: null, text: '' },
      ],
    })
    await openChanges('변경 2')
    expect(diffOf('New.java')).toEqual(['1+class New {', '2+}', '파일 끝에 줄바꿈이 없어요'])
    expect(change('empty.txt').getByText('새 파일')).toBeTruthy()
    expect(change('empty.txt').getByText('빈 파일이에요')).toBeTruthy()
  })

  const newFile = (path: string, lines: number): StoredDraft => ({ path, baseText: null, text: 'x\n'.repeat(lines) })

  test('모두 200줄까지는 펼쳐 두고, 이름을 누르면 접고 편다', async () => {
    await openApp({ drafts: [newFile('a.txt', 150), newFile('b.txt', 50)] })
    await openChanges()
    expect(diffOf('a.txt')).toHaveLength(150)
    expect(diffOf('b.txt')).toHaveLength(50)
    expect(button('b.txt')!.getAttribute('aria-expanded')).toBe('true')
    await tap('b.txt')
    expect(diffOf('b.txt')).toEqual([])
    expect(button('b.txt')!.getAttribute('aria-expanded')).toBe('false')
    expect(diffOf('a.txt')).toHaveLength(150)
    await tap('b.txt')
    expect(diffOf('b.txt')).toHaveLength(50)
  })

  test('200줄이 넘으면 모두 접어 두고, 하나를 되돌려도 저절로 펼치지 않는다', async () => {
    await openApp({ drafts: [newFile('a.txt', 150), newFile('b.txt', 51), newFile('c.txt', 1)] })
    await openChanges()
    expect(['a.txt', 'b.txt', 'c.txt'].map((name) => diffOf(name).length)).toEqual([0, 0, 0])
    await tap('c.txt')
    await discard('a.txt')
    await waitFor(() => expect(changedNames()).toEqual(['b.txt', 'c.txt']))
    expect(['b.txt', 'c.txt'].map((name) => diffOf(name).length)).toEqual([0, 1])
  })

  test('한 파일에 1000줄까지만 그리고 몇 줄이 더 있는지 알려준다', async () => {
    await openApp({ drafts: [newFile('a.txt', 1000), newFile('b.txt', 1005)] })
    await openChanges()
    await tap('a.txt')
    expect(diffOf('a.txt')).toHaveLength(1000)
    expect(screen.queryByText(/줄 더 있어요/)).toBeNull()
    await tap('b.txt')
    expect(diffOf('b.txt')).toHaveLength(1000)
    expect(change('b.txt').getByText('5줄 더 있어요')).toBeTruthy()
  })

  test('비교에 오래 걸리면 보여주지 않지만 커밋은 할 수 있다', async () => {
    await openApp({ drafts: [{ ...editedA, baseText: 'a\nb\nc\n', text: 'c\nb\na\n' }] })
    await findButton('변경 1')
    let now = 0
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += 1001))
    await openChanges()
    expect(change('A.java').getByText('바뀐 곳이 너무 많아 보여줄 수 없어요. 커밋은 할 수 있어요')).toBeTruthy()
    expect(diffOf('A.java')).toEqual([])
    clock.mockRestore()
    await fill(message(), '고침')
    expect(commitButton().disabled).toBe(false)
  })
})

describe('되돌리기', () => {
  /** 폰에서 초안을 지우는 바로 그때 act를 부른다 */
  function whileDeleting(act: () => void) {
    const { delete: original } = IDBObjectStore.prototype
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementationOnce(function (this: IDBObjectStore, key) {
      act()
      return original.call(this, key)
    })
  }

  test('확인을 거친 뒤 그 파일의 초안만 지운다', async () => {
    await openApp({ drafts: [editedA, editedB] })
    await openChanges()
    await user.click(change('A.java').getByRole('button', { name: '되돌리기' }))
    expect(change('A.java').getByText('고친 내용이 사라져요')).toBeTruthy()
    await user.click(change('A.java').getByRole('button', { name: '취소' }))
    expect(screen.queryByText('고친 내용이 사라져요')).toBeNull()
    expect(await listDrafts('me/apco', 'main')).toHaveLength(2)

    await discard('A.java')
    await waitFor(() => expect(changedNames()).toEqual(['B.java']))
    expect((await listDrafts('me/apco', 'main')).map((draft) => draft.path)).toEqual([B])
    expect(changes().getByRole('heading', { name: '변경 1' })).toBeTruthy()
    // 목록의 ●도 함께 사라진다
    await closeChanges()
    expect(screen.getAllByRole('img', { name: '커밋 안 됨' })).toHaveLength(1)
  })

  test('빠르게 두 번 누른 것은 확인이 아니다', async () => {
    await openApp({ drafts: [editedA] })
    await openChanges()
    await user.dblClick(change('A.java').getByRole('button', { name: '되돌리기' }))
    await settle()
    expect(change('A.java').getByText('고친 내용이 사라져요')).toBeTruthy()
    expect(await listDrafts('me/apco', 'main')).toHaveLength(1)
  })

  test('열려 있는 파일이면 편집기도 요청 없이 원래 내용으로 바뀌고, 이어서 고칠 수 있다', async () => {
    const baseText = 'a\r\nb\r\n'
    gh.moveBranch('me/apco', 'main', { ...files, 'a.bat': baseText })
    await openApp({ open: 'a.bat', drafts: [{ path: 'a.bat', baseText, text: '전부 지우고 새로 씀' }] })
    const old = await editorWith('전부 지우고 새로 씀')
    const readFile = vi.spyOn(gh, 'readFile')
    await openChanges()
    // 화면이 덮인 뒤에 늦게 들어온 글자
    type(old, ' 늦은 글자')
    await discard('a.bat')
    const view = await editorWith(baseText)
    leavePage()
    await settle()
    expect(await listDrafts('me/apco', 'main')).toEqual([])
    expect(readFile).not.toHaveBeenCalled()

    await closeChanges()
    expect(button(/^변경/)).toBeNull()
    type(view, 'c\r\n')
    leavePage()
    await findButton('변경 1')
    expect(await listDrafts('me/apco', 'main')).toEqual([
      { repo: 'me/apco', branch: 'main', path: 'a.bat', mode: '100644', baseText, text: 'a\r\nb\r\nc\r\n' },
    ])

    // 같은 파일을 또 되돌려도 편집기가 따라온다
    await openChanges('변경 1')
    await discard('a.bat')
    expect(await editorWith(baseText)).not.toBe(view)
  })

  test('지우는 바로 그 사이에 온 저장도 버린 글을 되살리지 않는다', async () => {
    await openApp({ open: A, drafts: [editedA] })
    const old = await editorWith(editedA.text)
    await openChanges()
    whileDeleting(() => {
      type(old, '// 늦은 글자')
      leavePage()
    })
    await discard('A.java')
    await editorWith('class A {}\n')
    await settle()
    expect(await listDrafts('me/apco', 'main')).toEqual([])
    expect(alerts()).toEqual([])
  })

  test('지우지 못하면 알리고, 그사이 친 글자까지 그대로 둔다', async () => {
    await openApp({ open: A, drafts: [editedA] })
    const view = await editorWith(editedA.text)
    await openChanges()
    whileDeleting(() => {
      type(view, '// 그사이')
      leavePage()
      throw new DOMException('실패', 'UnknownError')
    })
    await discard('A.java')
    await waitFor(() => expect(change('A.java').getByRole('alert').textContent).toBe('문제가 생겼어요'))
    const kept = `${editedA.text}// 그사이`
    expect(await editorWith(kept)).toBe(view)
    await waitFor(async () => expect((await listDrafts('me/apco', 'main')).map((d) => d.text)).toEqual([kept]))

    await user.click(change('A.java').getByRole('button', { name: '되돌리기' }))
    await editorWith('class A {}\n')
    expect(await listDrafts('me/apco', 'main')).toEqual([])
  })

  test('폰에 저장하지 못한 글까지 되돌리면 저장하지 못했다는 알림도 사라진다', async () => {
    await openApp({ open: A, drafts: [editedA] })
    const old = await editorWith(editedA.text)
    await openChanges()
    await fill(message(), '고침')
    const broken = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('가득 찼다', 'QuotaExceededError')
    })
    type(old, '// 저장 못 한 글')
    await user.click(commitButton())
    await screen.findByText(NOT_SAVED)
    await discard('A.java')
    await editorWith('class A {}\n')
    await waitFor(() => expect(alerts()).toEqual([]))
    broken.mockRestore()
    leavePage()
    await settle()
    expect(await listDrafts('me/apco', 'main')).toEqual([])
  })

  test('열려 있는 새 파일을 되돌리면 파일이 닫히고 목록에서도 사라진다', async () => {
    await openApp({ open: 'New.java', drafts: [{ path: 'New.java', baseText: null, text: 'class New {}' }, editedA] })
    const old = await editorWith('class New {}')
    await openChanges()
    await user.click(change('New.java').getByRole('button', { name: '되돌리기' }))
    expect(change('New.java').getByText('파일이 사라져요')).toBeTruthy()
    type(old, '// 늦은 글자')
    await user.click(change('New.java').getByRole('button', { name: '되돌리기' }))
    await waitFor(() => expect(changedNames()).toEqual(['A.java']))
    await closeChanges()
    expect(listIsOpen()).toBe(true)
    // 열린 파일이 없으니 목록은 닫을 수 없다
    expect(button('닫기')).toBeNull()
    expect(screen.queryByRole('textbox', { name: '코드 편집기' })).toBeNull()
    expect(button(/New\.java/)).toBeNull()
    leavePage()
    await settle()
    expect((await listDrafts('me/apco', 'main')).map((draft) => draft.path)).toEqual([A])
    expect(alerts()).toEqual([])
  })

  test('되돌리는 동안에는 화면을 닫아도 편집기를 쓸 수 없다. 거기에 더 친 글자는 함께 버려진다', async () => {
    await openApp({ open: A, drafts: [editedA, editedB] })
    const old = await editorWith(editedA.text)
    await openChanges()
    const release = await stallDrafts()
    await discard('A.java')
    // 이미 시작한 일이라 취소할 수 없다
    expect(change('A.java').getByRole<HTMLButtonElement>('button', { name: '취소' }).disabled).toBe(true)
    // 그동안에도 폰의 뒤로 가기는 화면을 닫는다
    history.back()
    await waitFor(() => expect(changesScreen()).toBeNull())
    expect(old.dom.closest('[inert]')).not.toBeNull()
    expect(button('파일 목록')).toBeNull()
    // 깃허브에 올리는 중은 아니다
    expect(screen.queryByRole('button', { name: '올리는 중' })).toBeNull()

    release()
    await findButton('변경 1')
    const view = await editorWith('class A {}\n')
    expect(view.dom.closest('[inert]')).toBeNull()
  })

  test('되돌리는 동안에는 화면을 닫아도 목록을 쓸 수 없다. 버린 글이 다시 열리면 안 된다', async () => {
    await openApp({ open: 'New.java', drafts: [{ path: 'New.java', baseText: null, text: 'class New {}' }, editedA] })
    await editorWith('class New {}')
    await tap('파일 목록')
    await openChanges()
    const release = await stallDrafts()
    await discard('New.java')
    await closeChanges()
    expect(listIsOpen()).toBe(true)
    expect(button(/New\.java/)).toBeNull()
    expect(button(/A\.java/)).toBeNull()

    release()
    await tap(/A\.java/)
    await editorWith(editedA.text)
    expect(listIsOpen()).toBe(false)
    expect((await listDrafts('me/apco', 'main')).map((draft) => draft.path)).toEqual([A])
  })

  test('화면을 닫은 뒤에 되돌리지 못했으면, 쓰던 글을 이어서 쓸 수 있다', async () => {
    await openApp({ open: A, drafts: [editedA] })
    const view = await editorWith(editedA.text)
    await openChanges()
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementationOnce(() => {
      throw new DOMException('실패', 'UnknownError')
    })
    const release = await stallDrafts()
    await discard('A.java')
    await closeChanges()
    expect(button('변경 1')).toBeNull()
    release()
    await findButton('변경 1')
    expect(await editorWith(editedA.text)).toBe(view)
    type(view, '// 이어서')
    leavePage()
    await waitFor(async () =>
      expect((await listDrafts('me/apco', 'main')).map((draft) => draft.text)).toEqual([`${editedA.text}// 이어서`]),
    )
  })

  test('열지 않은 파일을 되돌리면 열려 있는 편집기는 그대로다', async () => {
    await openApp({ open: A, drafts: [editedA, { path: 'empty.txt', baseText: null, text: '' }] })
    const view = await editorWith(editedA.text)
    await openChanges()
    await discard('empty.txt')
    await waitFor(() => expect(changedNames()).toEqual(['A.java']))
    await closeChanges()
    expect(await editorWith(editedA.text)).toBe(view)
    expect(listIsOpen()).toBe(false)
  })
})

describe('커밋', () => {
  /** A.java를 연 채로 변경 화면에서 메시지까지 적는다 */
  async function readyToCommit({ branch = 'main', drafts = [editedA] }: { branch?: string; drafts?: StoredDraft[] } = {}) {
    await openApp({ branch, open: A, drafts })
    const view = await editorWith(drafts.find((draft) => draft.path === A)?.text ?? 'class A {}\n')
    await openChanges()
    await fill(message(), '고침')
    return view
  }

  test('기본은 새 브랜치다. 지금 시각으로 지은 이름이 채워져 있다', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 30, 14, 5) })
    await readyToCommit()
    expect(screen.getByRole('radiogroup', { name: '커밋할 브랜치' })).toBeTruthy()
    expect(toNew().checked).toBe(true)
    expect(newBranch().value).toBe('phone/20261230-1405')
    expect(screen.getByRole<HTMLInputElement>('radio', { name: '지금 브랜치에 바로 (main)' }).checked).toBe(false)

    await user.click(commitButton())
    await committedTo('phone/20261230-1405')
    expect(await onGitHub('phone/20261230-1405', A)).toEqual(text(editedA.text))
    expect(await onGitHub('main', A)).toEqual(text('class A {}\n'))
    expect(sent('POST git/commits').map(([, , body]) => (body as { message: string }).message)).toEqual(['고침'])
  })

  test('커밋이 끝나면 칸을 비우고, 다음 커밋은 같은 브랜치로 잡아 둔다', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 30, 14, 5) })
    const view = await readyToCommit()
    await user.click(commitButton())
    await committedTo('phone/20261230-1405')
    await screen.findByText('고친 파일이 없어요')
    expect(message().value).toBe('')
    expect(commitButton().disabled).toBe(true)
    // 같은 분에 또 커밋해도 이름이 겹치지 않는다
    expect(newBranch().value).toBe('phone/20261230-1405-2')
    expect(screen.getByRole<HTMLInputElement>('radio', { name: '지금 브랜치에 바로 (phone/20261230-1405)' }).checked).toBe(true)

    // 커밋한 파일의 ●는 사라지고 목록은 새 브랜치를 보여준다
    await closeChanges()
    expect(button(/^변경/)).toBeNull()
    expect(screen.queryByRole('img', { name: '커밋 안 됨' })).toBeNull()
    await tap('파일 목록')
    expect(screen.getByText('phone/20261230-1405')).toBeTruthy()
    expect((await getLastWorkspace())?.branch).toBe('phone/20261230-1405')
    await tap('닫기')

    // 이어서 고치면 같은 브랜치에 쌓인다
    type(view, '// 하나 더\n')
    leavePage()
    await openChanges('변경 1')
    await fill(message(), '하나 더')
    vi.setSystemTime(new Date(2026, 11, 30, 14, 9))
    await user.click(commitButton())
    await waitFor(() => expect(sent('PATCH git/refs/heads/phone/20261230-1405')).toHaveLength(1))
    await screen.findByText('고친 파일이 없어요')
    expect(await onGitHub('phone/20261230-1405', A)).toEqual(text(`${editedA.text}// 하나 더\n`))
    expect(newBranch().value).toBe('phone/20261230-1409')
  })

  test('화면을 열 때마다 이름을 지금 시각으로 다시 짓지만, 직접 고친 이름은 그대로 둔다', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 30, 14, 5) })
    await openApp({ drafts: [editedA] })
    await openChanges()
    await closeChanges()
    vi.setSystemTime(new Date(2026, 11, 30, 15, 0))
    await openChanges()
    expect(newBranch().value).toBe('phone/20261230-1500')
    await fill(newBranch(), 'feat/할인')
    await closeChanges()
    vi.setSystemTime(new Date(2026, 11, 30, 16, 0))
    await openChanges()
    expect(newBranch().value).toBe('feat/할인')
  })

  test('지금 브랜치에 커밋하려면 직접 골라야 한다', async () => {
    await readyToCommit()
    await user.click(toCurrent())
    await user.click(commitButton())
    await committedTo('main')
    expect(await onGitHub('main', A)).toEqual(text(editedA.text))
    expect(sent('POST git/refs')).toEqual([])
    // 기본 브랜치에 바로 커밋했으면 PR을 만들 것이 없다
    expect(button('PR 만들기')).toBeNull()
  })

  test('phone/ 브랜치에서는 지금 브랜치가 골라져 있다', async () => {
    await readyToCommit({ branch: 'phone/x' })
    expect(toCurrent().checked).toBe(true)
    await user.click(commitButton())
    await committedTo('phone/x')
    expect(await onGitHub('phone/x', A)).toEqual(text(editedA.text))
  })

  test('새 브랜치 이름을 고치면 새 브랜치가 골라진다', async () => {
    await readyToCommit({ branch: 'phone/x' })
    await fill(newBranch(), 'feat/a')
    expect(toNew().checked).toBe(true)
    await user.click(commitButton())
    await committedTo('feat/a')
    expect(await onGitHub('phone/x', A)).toEqual(text('class A {}\n'))
  })

  test('메시지가 비었거나 변경이 없으면 커밋 버튼이 꺼진다', async () => {
    await openApp({ drafts: [editedA] })
    await openChanges()
    expect(commitButton().disabled).toBe(true)
    await fill(message(), ' \n ')
    expect(commitButton().disabled).toBe(true)
    await fill(message(), '고침')
    expect(commitButton().disabled).toBe(false)
    await discard('A.java')
    await screen.findByText('고친 파일이 없어요')
    expect(commitButton().disabled).toBe(true)
  })

  test('메시지의 앞뒤 공백은 지운다', async () => {
    await readyToCommit()
    await fill(message(), '\n 제목\n\n본문 \n')
    await user.click(commitButton())
    await waitFor(() => expect(sent('POST git/commits')).toHaveLength(1))
    expect(sent('POST git/commits')[0][2]).toMatchObject({ message: '제목\n\n본문' })
    await screen.findByText('고친 파일이 없어요')
  })

  test('변경 화면을 연 뒤에 들어온 글자까지 커밋한다', async () => {
    const view = await readyToCommit()
    await fill(newBranch(), 'feat/a')
    type(view, '// 마지막 글자')
    await user.click(commitButton())
    await committedTo('feat/a')
    expect(await onGitHub('feat/a', A)).toEqual(text(`${editedA.text}// 마지막 글자`))
    expect(await listDrafts('me/apco', 'feat/a')).toEqual([])
  })

  test('저장하지 못하면 보내지 않는다. 그대로 보내면 마지막 글자가 빠진다', async () => {
    const view = await readyToCommit()
    const broken = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('가득 찼다', 'QuotaExceededError')
    })
    type(view, '// 여기에만 있다')
    await user.click(commitButton())
    await screen.findByText(NOT_SAVED)
    await waitFor(() => expect(commitButton().disabled).toBe(false))
    expect(request).not.toHaveBeenCalled()
    expect(message().value).toBe('고침')

    broken.mockRestore()
    await user.click(commitButton())
    await screen.findByText('고친 파일이 없어요')
    expect(alerts()).toEqual([])
    expect(sent('POST git/commits')).toHaveLength(1)
  })

  test('보내기 직전에 원래 내용으로 돌아왔으면 빈 커밋을 보내지 않는다', async () => {
    const view = await readyToCommit()
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'class A {}\n' } })
    await user.click(commitButton())
    await screen.findByText('고친 파일이 없어요')
    await settle()
    expect(request).not.toHaveBeenCalled()
    expect(alerts()).toEqual([])
    expect(message().value).toBe('고침')
  })

  test('되돌리기를 누르고 바로 커밋해도 버린 내용은 올라가지 않는다', async () => {
    await readyToCommit({ drafts: [editedA, editedB] })
    await fill(newBranch(), 'feat/a')
    // 폰이 느려 아직 지우지 못했다
    const release = await stallDrafts()
    await discard('B.java')
    expect(commitButton().disabled).toBe(true)
    commitButton().click()
    release()
    await waitFor(() => expect(changedNames()).toEqual(['A.java']))
    await settle()
    expect(request).not.toHaveBeenCalled()

    await user.click(commitButton())
    await committedTo('feat/a')
    expect(await onGitHub('feat/a', A)).toEqual(text(editedA.text))
    expect(await onGitHub('feat/a', B)).toEqual(text('class B {}\n'))
  })

  test('되돌리지 못했으면 바로 누른 커밋은 보내지 않는다. 알린 뒤에 누르면 보낸다', async () => {
    await readyToCommit({ drafts: [editedA, editedB] })
    await fill(newBranch(), 'feat/a')
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementationOnce(() => {
      throw new DOMException('실패', 'UnknownError')
    })
    whileReading(() => commitButton().click())
    await discard('B.java')
    await waitFor(() => expect(change('B.java').getByRole('alert').textContent).toBe('문제가 생겼어요'))
    await settle()
    expect(request).not.toHaveBeenCalled()
    await user.click(commitButton())
    await committedTo('feat/a')
    expect(await onGitHub('feat/a', B)).toEqual(text(editedB.text))
  })

  test('두 번 눌러도 커밋은 하나다', async () => {
    await readyToCommit()
    await fill(newBranch(), 'feat/a')
    const target = commitButton()
    // 화면이 다시 그려지기 전에 두 번째가 온다
    act(() => {
      target.click()
      target.click()
    })
    await user.dblClick(target)
    await committedTo('feat/a')
    await settle()
    expect(sent('POST git/commits')).toHaveLength(1)
    expect(sent('POST git/refs')).toHaveLength(1)
    expect(alerts()).toEqual([])
  })

  test('올리는 동안에는 칸과 버튼이 꺼지고, 목록에서 레포를 바꿀 수 없다', async () => {
    await readyToCommit()
    // 되돌릴지 묻는 중에 커밋을 눌러도 그 확인 버튼까지 꺼진다
    await user.click(change('A.java').getByRole('button', { name: '되돌리기' }))
    const release = hold('POST git/refs')
    await user.click(commitButton())
    await screen.findByText('올리는 중이에요')
    expect(message().disabled).toBe(true)
    expect(commitButton().disabled).toBe(true)
    expect(change('A.java').getByRole<HTMLButtonElement>('button', { name: '되돌리기' }).disabled).toBe(true)
    const branch = newBranch().value
    await user.click(toCurrent())
    await user.type(newBranch(), 'x')
    expect(toNew().checked).toBe(true)
    expect(newBranch().value).toBe(branch)

    await closeChanges()
    await tap('파일 목록')
    expect(button('레포 바꾸기')!.disabled).toBe(true)
    release()
    await waitFor(() => expect(button('레포 바꾸기')!.disabled).toBe(false))
  })

  test('올리는 동안 닫아도 커밋은 계속되고, 다시 열면 이어서 보인다', async () => {
    const view = await readyToCommit()
    await fill(newBranch(), 'feat/a')
    const release = hold('POST git/refs')
    await user.click(commitButton())
    await screen.findByText('올리는 중이에요')
    await closeChanges()
    expect(button('올리는 중')).not.toBeNull()

    // 편집기로 돌아가 더 쓴다
    type(view, '// 커밋한 뒤에 쓴 글')
    await openChanges('올리는 중')
    expect(screen.getByText('올리는 중이에요')).toBeTruthy()
    expect(message().value).toBe('고침')
    expect(newBranch().value).toBe('feat/a')
    expect(commitButton().disabled).toBe(true)
    await closeChanges()
    release()

    await findButton('커밋 결과')
    expect(await onGitHub('feat/a', A)).toEqual(text(editedA.text))
    expect(sent('POST git/commits')).toHaveLength(1)
    // 편집기는 글자도, 커서도, 되돌리기 기록도 그대로다
    const typed = `${editedA.text}// 커밋한 뒤에 쓴 글`
    expect(await editorWith(typed)).toBe(view)
    expect(await listDrafts('me/apco', 'main')).toEqual([])
    expect(await listDrafts('me/apco', 'feat/a')).toEqual([
      { repo: 'me/apco', branch: 'feat/a', path: A, mode: '100644', baseText: editedA.text, text: typed },
    ])
    undo(view)
    expect(view.state.sliceDoc()).toBe(editedA.text)
    type(view, '// 커밋한 뒤에 쓴 글')

    await openChanges('커밋 결과')
    await committedTo('feat/a')
    expect(diffOf('A.java')).toEqual(['1 class A { int a; }', '2+// 커밋한 뒤에 쓴 글', '파일 끝에 줄바꿈이 없어요'])
    await closeChanges()
    // 한 번 봤으면 다시 고친 파일 수를 보여준다
    expect(button('커밋 결과')).toBeNull()
    expect(button('변경 1')).not.toBeNull()
  })

  test('폰의 뒤로 가기는 변경 화면만 닫고 편집기로 돌아간다. 커밋은 계속된다', async () => {
    const view = await readyToCommit()
    await fill(newBranch(), 'feat/a')
    const release = hold('POST git/refs')
    await user.click(commitButton())
    await screen.findByText('올리는 중이에요')
    history.back()
    await waitFor(() => expect(changesScreen()).toBeNull())
    expect(listIsOpen()).toBe(false)
    expect(view.dom.closest('[inert]')).toBeNull()

    release()
    await openChanges('커밋 결과')
    await committedTo('feat/a')
    expect(sent('POST git/commits')).toHaveLength(1)
  })

  test('닫혀 있는 동안 끝나면 남은 변경이 없어도 결과를 볼 수 있다', async () => {
    await readyToCommit()
    await fill(newBranch(), 'feat/a')
    const release = hold('POST git/refs')
    await user.click(commitButton())
    await closeChanges()
    release()
    await openChanges('커밋 결과')
    await committedTo('feat/a')
    expect(screen.getByText('고친 파일이 없어요')).toBeTruthy()
  })

  test('열어 둔 채로 끝나면 이미 본 것이다', async () => {
    await readyToCommit()
    // 기본 브랜치에 커밋했으면 PR을 만들 일도 남지 않는다
    await user.click(toCurrent())
    await user.click(commitButton())
    await screen.findByText('고친 파일이 없어요')
    expect(button('커밋 결과')).toBeNull()
    await closeChanges()
    expect(button('커밋 결과')).toBeNull()
  })

  test('결과는 바뀐 줄 아래에 나오므로, 끝나거나 결과를 보러 열면 맨 아래를 보여준다', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(5000)
    await readyToCommit()
    expect(changesScreen()!.scrollTop).toBe(0)
    intercept('POST git/refs', () => Promise.reject(new NetworkError()))
    await user.click(commitButton())
    await screen.findByText(UNCONFIRMED)
    expect(changesScreen()!.scrollTop).toBe(5000)
    await closeChanges()

    // 이미 본 결과면 바뀐 줄부터 보여준다
    await openChanges('변경 1')
    expect(changesScreen()!.scrollTop).toBe(0)
    const release = hold('POST git/refs')
    await user.click(commitButton())
    await closeChanges()
    release()
    await openChanges('커밋 결과')
    expect(changesScreen()!.scrollTop).toBe(5000)
  })

  test('올리는 동안 새로 만든 파일과 다른 파일에 친 글자도 새 브랜치로 옮겨진다', async () => {
    await readyToCommit()
    await fill(newBranch(), 'feat/a')
    const release = hold('POST git/refs')
    await user.click(commitButton())
    await closeChanges()
    await tap('파일 목록')
    await tap(/B\.java/)
    const other = await editorWith('class B {}\n')
    type(other, '// B')
    release()
    await findButton('커밋 결과')
    leavePage()
    await waitFor(async () =>
      expect((await listDrafts('me/apco', 'feat/a')).map((d) => [d.path, d.text])).toEqual([[B, 'class B {}\n// B']]),
    )
    expect(await listDrafts('me/apco', 'main')).toEqual([])
    expect(await editorWith('class B {}\n// B')).toBe(other)
  })

  test('적던 메시지와 고른 브랜치는 화면을 닫아도 남는다', async () => {
    await openApp({ drafts: [editedA] })
    await openChanges()
    await fill(message(), '쓰다 만')
    await fill(newBranch(), 'feat/a')
    await user.click(toCurrent())
    await closeChanges()
    await openChanges()
    expect(message().value).toBe('쓰다 만')
    expect(newBranch().value).toBe('feat/a')
    expect(toCurrent().checked).toBe(true)
  })

  describe('커밋하지 못하고 끝나면 앞선 결과를 이번 결과처럼 보여주지 않는다', () => {
    /** phone/x에 커밋하고, 더 고쳐서 다음 커밋의 메시지까지 적는다 */
    async function readyAgain() {
      const view = await readyToCommit({ branch: 'phone/x' })
      await user.click(commitButton())
      await committedTo('phone/x')
      await closeChanges()
      type(view, '// 하나 더')
      leavePage()
      await openChanges('변경 1')
      await fill(message(), '하나 더')
      return view
    }

    /** 새로 올라간 것이 없고, 화면에도 그렇게 보인다 */
    async function expectOnlyFirstCommit() {
      await settle()
      expect(screen.queryByText(/커밋했어요/)).toBeNull()
      expect(screen.getByText('지난 커밋은 phone/x 브랜치에 있어요')).toBeTruthy()
      expect(message().value).toBe('하나 더')
      expect(sent('PATCH git/refs/heads/phone/x')).toHaveLength(1)
    }

    async function connectAgain() {
      await screen.findByText(BAD_TOKEN)
      gh.failWith(null)
      await user.click(await screen.findByLabelText('만든 토큰 붙여넣기'))
      await user.paste('github_pat_new')
      await tap('연결하기')
      await waitFor(() => expect(changesScreen()).not.toBeNull())
    }

    test('토큰이 만료됐을 때', async () => {
      await readyAgain()
      gh.failWith(new AuthError())
      await user.click(commitButton())
      await connectAgain()
      await expectOnlyFirstCommit()
    })

    test('폰에 저장하지 못했을 때', async () => {
      const view = await readyAgain()
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
        throw new DOMException('가득 찼다', 'QuotaExceededError')
      })
      type(view, '// 여기에만 있다')
      await user.click(commitButton())
      await screen.findByText(NOT_SAVED)
      await expectOnlyFirstCommit()
    })

    test('되돌리지 못했을 때', async () => {
      await readyAgain()
      vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementationOnce(() => {
        throw new DOMException('실패', 'UnknownError')
      })
      whileReading(() => commitButton().click())
      await discard('A.java')
      await waitFor(() => expect(change('A.java').getByRole('alert').textContent).toBe('문제가 생겼어요'))
      await expectOnlyFirstCommit()
    })

    test('보낼 것이 남지 않았을 때', async () => {
      const view = await readyAgain()
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: editedA.text } })
      await user.click(commitButton())
      await screen.findByText('고친 파일이 없어요')
      await expectOnlyFirstCommit()
    })

    test('앞선 결과가 실패였을 때도 그 까닭과 다시 시도 버튼을 지운다', async () => {
      await readyAgain()
      // PR의 다시 시도를 커밋의 것으로 알고 누르면 안 된다
      gh.failWith(new NetworkError())
      await tap('PR 만들기')
      await screen.findByText('인터넷에 연결할 수 없어요')
      await user.click(commitButton())
      await screen.findByText(UNCONFIRMED)
      expect(alerts()).toHaveLength(1)

      gh.failWith(new AuthError())
      await user.click(commitButton())
      await connectAgain()
      await expectOnlyFirstCommit()
      expect(alerts()).toEqual([])
      expect(button('다시 시도')).toBeNull()
    })
  })

  describe('거절당하면', () => {
    test.each([
      ['그사이 남이 커밋했으면', CONFLICT, () => gh.moveBranch('me/apco', 'main', { ...files, [B]: '남이 고침' })],
      ['보호된 브랜치면', REJECTED, () => gh.protectBranch('me/apco', 'main')],
      ['지워진 브랜치면', REJECTED, () => gh.moveBranch('me/apco', 'main', null)],
    ])('%s 알리고 새 브랜치를 골라 둔다. 초안은 그대로다', async (_, notice, prepare) => {
      await readyToCommit()
      await user.click(toCurrent())
      prepare()
      const before = await gh.loadTree('me/apco', 'main').catch(() => null)
      await user.click(commitButton())
      await screen.findByText(notice)
      // 그대로 다시 보내도 거절당하므로 다시 시도 버튼은 없다
      expect(button('다시 시도')).toBeNull()
      expect(await gh.loadTree('me/apco', 'main').catch(() => null)).toEqual(before)
      expect((await listDrafts('me/apco', 'main')).map((draft) => draft.text)).toEqual([editedA.text])
      expect(message().value).toBe('고침')
      expect(toNew().checked).toBe(true)

      const branch = newBranch().value
      await user.click(commitButton())
      await committedTo(branch)
      expect(alerts()).toEqual([])
      expect(await onGitHub(branch, A)).toEqual(text(editedA.text))
      // 처음 연 커밋 위에 쌓였으므로 남의 변경을 되돌리는 줄이 끼지 않는다
      expect(await onGitHub(branch, B)).toEqual(text('class B {}\n'))
    })

    test('이미 있는 브랜치면 칸 아래에 알리고, 이름을 고치면 커밋된다', async () => {
      await readyToCommit()
      await fill(newBranch(), 'dev')
      await user.click(commitButton())
      await screen.findByText(NAME_TAKEN)
      expect(newBranch().getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id)
      expect(button('다시 시도')).toBeNull()
      expect(await onGitHub('dev', A)).toEqual(text('class A {}\n'))

      await user.type(newBranch(), '2')
      expect(alerts()).toEqual([])
      await user.click(commitButton())
      await committedTo('dev2')
    })

    test('깃허브가 새 브랜치 이름을 받지 않으면 칸 아래에 알린다. 그대로는 다시 시도할 수 없다', async () => {
      await readyToCommit()
      await fill(newBranch(), 'feat/a')
      intercept('POST git/refs', () => Promise.reject(new ApiError(422, 'Repository rule violations found')))
      await user.click(commitButton())
      await screen.findByText(NAME_REFUSED)
      expect(newBranch().getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id)
      expect(newBranch().value).toBe('feat/a')
      expect(button('다시 시도')).toBeNull()

      stopIntercepting()
      await fill(newBranch(), 'team/a')
      expect(alerts()).toEqual([])
      await user.click(commitButton())
      await committedTo('team/a')
    })

    test('그 이름으로 폰에 남은 초안이 있으면 요청하지 않는다. 이름의 앞뒤 공백은 지운다', async () => {
      await putDraft({ repo: 'me/apco', branch: 'phone/old', mode: '100644', ...editedB })
      await readyToCommit()
      await fill(newBranch(), '  phone/old ')
      await user.click(commitButton())
      await screen.findByText(NAME_TAKEN)
      expect(request).not.toHaveBeenCalled()

      await fill(newBranch(), '  phone/new ')
      await user.click(commitButton())
      await committedTo('phone/new')
      expect(await gh.listBranches('me/apco')).toContain('phone/new')
      // 이름을 적느라 고른 새 브랜치는 이 커밋으로 끝났다. 이어서 고친 것은 같은 브랜치에 올린다
      expect(toCurrent().checked).toBe(true)
    })

    test('깃이 거절하는 이름이면 칸 아래에 알리고 보내지 않는다. 고치면 알림이 사라진다', async () => {
      await readyToCommit()
      for (const name of ['  ', '할인 계산']) {
        await fill(newBranch(), name)
        expect(alerts()).toEqual([])
        await user.click(commitButton())
        await screen.findByText(BAD_NAME)
        expect(newBranch().getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id)
      }
      expect(request).not.toHaveBeenCalled()
      await user.click(toCurrent())
      expect(alerts()).toEqual([])
    })
  })

  test('한글 이름의 새 브랜치에 커밋하고, 이어서 그 브랜치에 또 커밋한다', async () => {
    const view = await readyToCommit()
    await fill(newBranch(), '기능/할인-계산')
    await user.click(commitButton())
    await committedTo('기능/할인-계산')
    await closeChanges()
    type(view, '// 하나 더')
    await tap('파일 목록')
    await openChanges('변경 1')
    await fill(message(), '하나 더')
    await user.click(toCurrent())
    await user.click(commitButton())
    await screen.findByText('고친 파일이 없어요')
    expect(await onGitHub('기능/할인-계산', A)).toEqual(text(`${editedA.text}// 하나 더`))
    expect(await gh.listBranches('me/apco')).toEqual(['main', 'phone/x', 'dev', '기능/할인-계산'])
  })

  describe('끝까지 가지 못하면', () => {
    /** 깃허브에는 전해졌는데 응답을 받지 못한다 */
    const loseAnswer = (step: string, error: Error) =>
      intercept(step, async (send) => {
        await send()
        throw error
      })

    test('인터넷이 끊기면 알리고, 다시 시도하면 커밋한다', async () => {
      await readyToCommit()
      await fill(newBranch(), 'feat/a')
      gh.failWith(new NetworkError())
      await user.click(commitButton())
      await screen.findByText(UNCONFIRMED)
      expect(await listDrafts('me/apco', 'main')).toHaveLength(1)
      // 그사이 화면을 닫았다 열어도 같은 이름으로 다시 보낸다
      await closeChanges()
      await openChanges()
      expect(screen.getByText(UNCONFIRMED)).toBeTruthy()

      gh.failWith(null)
      await tap('다시 시도')
      await committedTo('feat/a')
      expect(alerts()).toEqual([])
    })

    test('추천한 이름으로 보내다 끊겼으면 시간이 지나도 그 이름으로 다시 보낸다', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 30, 14, 5) })
      await readyToCommit()
      loseAnswer('POST git/refs', new NetworkError())
      await user.click(commitButton())
      await screen.findByText(UNCONFIRMED)
      await closeChanges()
      stopIntercepting()
      vi.setSystemTime(new Date(2026, 11, 30, 14, 30))
      await openChanges()
      expect(newBranch().value).toBe('phone/20261230-1405')
      await tap('다시 시도')
      await screen.findByText(MAYBE_LANDED)
      expect((await gh.listBranches('me/apco')).filter((name) => name.startsWith('phone/2026'))).toHaveLength(1)
    })

    test.each([
      ['인터넷이 끊겼으면', new NetworkError(), UNCONFIRMED],
      ['깃허브가 탈이 났으면', new ApiError(502, 'Bad Gateway'), '깃허브 요청에 실패했어요 (502)'],
      ['받은 답을 읽지 못했으면', new ApiError(201, '깃허브 요청 실패 (201)'), '깃허브 요청에 실패했어요 (201)'],
    ])('올라간 뒤에 %s 다시 시도해도 두 번 올리지 않고, 이미 올라갔을 수 있다고 알린다', async (_, error, first) => {
      const view = await readyToCommit()
      await fill(newBranch(), 'feat/a')
      loseAnswer('POST git/refs', error)
      await user.click(commitButton())
      await screen.findByText(first)

      stopIntercepting()
      const { headSha } = await gh.loadTree('me/apco', 'feat/a')
      await tap('다시 시도')
      await screen.findByText(MAYBE_LANDED)
      expect(button('다시 시도')).toBeNull()
      expect((await gh.loadTree('me/apco', 'feat/a')).headSha).toBe(headSha)
      expect(await gh.listBranches('me/apco')).toEqual(['main', 'phone/x', 'dev', 'feat/a'])

      // 처음부터 있던 다른 이름은 그냥 이미 있는 브랜치다
      await fill(newBranch(), 'dev')
      await user.click(commitButton())
      await screen.findByText(NAME_TAKEN)
      await fill(newBranch(), 'feat/b')
      await user.click(commitButton())
      await committedTo('feat/b')

      // 그다음 커밋에는 상관없는 일이다
      await closeChanges()
      type(view, '// 하나 더')
      leavePage()
      await openChanges('변경 1')
      await fill(message(), '하나 더')
      await fill(newBranch(), 'feat/a')
      await user.click(commitButton())
      await screen.findByText(NAME_TAKEN)
    })

    test('지금 브랜치에 올라간 뒤에 끊겨도 같다', async () => {
      await readyToCommit()
      await user.click(toCurrent())
      loseAnswer('PATCH git/refs/heads/main', new NetworkError())
      await user.click(commitButton())
      await screen.findByText(UNCONFIRMED)
      stopIntercepting()
      const { headSha } = await gh.loadTree('me/apco', 'main')
      await tap('다시 시도')
      await screen.findByText(MAYBE_LANDED)
      expect((await gh.loadTree('me/apco', 'main')).headSha).toBe(headSha)
      expect(toNew().checked).toBe(true)
    })

    test('깃허브가 거절하면 상태 번호와 함께 알리고 다시 시도한다', async () => {
      await readyToCommit()
      await fill(newBranch(), 'feat/a')
      gh.failWith(new ApiError(403, '비밀'))
      await user.click(commitButton())
      await screen.findByText('깃허브 요청에 실패했어요 (403). 토큰이 이 레포를 허용하는지 확인해 주세요')
      gh.failWith(null)

      // 거절당한 커밋은 올라가지 않았으므로, 그사이 생긴 같은 이름은 남의 브랜치다
      gh.moveBranch('me/apco', 'feat/a', files)
      await tap('다시 시도')
      await screen.findByText(NAME_TAKEN)
      gh.moveBranch('me/apco', 'feat/a', null)
      await user.click(commitButton())
      await committedTo('feat/a')
    })

    test('메시지를 지웠으면 다시 시도할 수 없다', async () => {
      await readyToCommit()
      gh.failWith(new NetworkError())
      await user.click(commitButton())
      await screen.findByText(UNCONFIRMED)
      await user.clear(message())
      expect(button('다시 시도')).toBeNull()
    })

    test('올라갔는데 폰에 정리하지 못하면, 다시 시도할 때 또 올리지 않는다', async () => {
      const view = await readyToCommit()
      await fill(newBranch(), 'feat/a')
      const { put } = IDBObjectStore.prototype
      const broken = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
        if (this.name === 'workspaces') throw new DOMException('가득 찼다', 'QuotaExceededError')
        return put.apply(this, args)
      })
      await user.click(commitButton())
      await screen.findByText('커밋은 올라갔는데 폰에 저장하지 못했어요. 이 화면을 닫지 마세요')
      // 무엇을 고쳐도 이미 올라간 커밋은 바뀌지 않는다
      expect(message().disabled).toBe(true)
      expect(commitButton().disabled).toBe(true)
      expect(change('A.java').getByRole<HTMLButtonElement>('button', { name: '되돌리기' }).disabled).toBe(true)
      const count = request.mock.calls.length

      // 그사이 원래대로 고쳐 써서 변경이 없어져도 정리는 해야 한다
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'class A {}\n' } })
      leavePage()
      await screen.findByText('고친 파일이 없어요')
      // 닫아도 다시 열 수 있다. 레포는 아직 떠날 수 없다
      await closeChanges()
      await tap('파일 목록')
      expect(button('레포 바꾸기')!.disabled).toBe(true)
      await openChanges('커밋 결과')
      broken.mockRestore()
      await tap('다시 시도')
      await committedTo('feat/a')
      expect(request.mock.calls).toHaveLength(count)
      expect(alerts()).toEqual([])
      expect((await listDrafts('me/apco', 'feat/a')).map((d) => [d.baseText, d.text])).toEqual([
        [editedA.text, 'class A {}\n'],
      ])
      expect(await listDrafts('me/apco', 'main')).toEqual([])
    })

    test('도중에 토큰이 만료되면 새 토큰을 받고, 하던 그대로 돌아온다. 저절로 다시 보내지 않는다', async () => {
      const view = await readyToCommit()
      await fill(newBranch(), 'feat/a')
      intercept('POST git/trees', () => Promise.reject(new AuthError()))
      await user.click(commitButton())
      await screen.findByText(BAD_TOKEN)
      expect(changesScreen()).toBeNull()

      stopIntercepting()
      const count = request.mock.calls.length
      await user.click(await screen.findByLabelText('만든 토큰 붙여넣기'))
      await user.paste('github_pat_new')
      await tap('연결하기')
      await waitFor(() => expect(changesScreen()).not.toBeNull())
      await settle()
      expect(message().value).toBe('고침')
      expect(newBranch().value).toBe('feat/a')
      expect(changedNames()).toEqual(['A.java'])
      expect(screen.queryByText('올리는 중이에요')).toBeNull()
      expect(alerts()).toEqual([])
      expect(request.mock.calls).toHaveLength(count)
      expect(await gh.listBranches('me/apco')).not.toContain('feat/a')

      await user.click(commitButton())
      await committedTo('feat/a')
      expect(sent('POST git/refs')).toHaveLength(1)
      expect(await editorWith(editedA.text)).toBe(view)
    })
  })
})

describe('브랜치 이름', () => {
  test.each([
    ...['', 'a b', 'a\tb', 'a\u0001b', 'a~b', 'a^b', 'a:b', 'a?b', 'a*b', 'a[b', 'a\\b', 'a..b', 'a@{b', 'a//b'],
    ...['/a', 'a/', 'a.', 'a/b.', 'a.lock', 'a.lock/b', '-a', '.a', 'a/.b', 'HEAD'],
  ])('깃이 거절한다: %j', (name) => expect(isBranchName(name)).toBe(false))

  test.each(['main', '기능/할인-계산', 'v1.0', 'a-b/c.d_e', 'a@b', 'a.locked', '#12', 'fix/HEAD'])('쓸 수 있다: %s', (name) =>
    expect(isBranchName(name)).toBe(true),
  )
})

describe('PR', () => {
  /** feat/a에 커밋을 마친다 */
  async function commit(title = '할인 계산') {
    await openApp({ open: A, drafts: [editedA] })
    await editorWith(editedA.text)
    await openChanges()
    await fill(message(), `${title}\n\n본문`)
    await fill(newBranch(), 'feat/a')
    await user.click(commitButton())
    await committedTo('feat/a')
  }

  test('기본 브랜치로 보내는 PR을 만들고 링크를 보여준다', async () => {
    await commit()
    await tap('PR 만들기')
    const link = await screen.findByRole<HTMLAnchorElement>('link', { name: 'PR 보기' })
    expect(link.href).toBe('https://github.com/me/apco/pull/1')
    // 같은 탭에서 떠나면 편집하던 화면이 사라진다
    expect(link.target).toBe('_blank')
    expect(sent('POST pulls').map(([, , body]) => body)).toEqual([{ title: '할인 계산', head: 'feat/a', base: 'main' }])
    expect(button('PR 만들기')).toBeNull()
    expect(screen.getByText('feat/a 브랜치에 커밋했어요')).toBeTruthy()
  })

  test('깃허브가 거절하지 않게 제목은 256자까지만 보낸다', async () => {
    await commit('가'.repeat(300))
    await tap('PR 만들기')
    await screen.findByRole('link', { name: 'PR 보기' })
    expect(sent('POST pulls')[0][2]).toMatchObject({ title: '가'.repeat(256) })
  })

  test('화면을 닫아도 다음 커밋까지 남아 있다', async () => {
    await commit()
    await closeChanges()
    type(await editorWith(editedA.text), '// 하나 더')
    leavePage()
    await openChanges()
    await tap('PR 만들기')
    await screen.findByRole('link', { name: 'PR 보기' })
    await closeChanges()
    await openChanges()
    expect(screen.getByRole('link', { name: 'PR 보기' })).toBeTruthy()

    // 다음 커밋이 실패하면 앞의 것이 남고, 성공하면 바뀐다
    await fill(message(), '하나 더')
    gh.failWith(new NetworkError())
    await user.click(commitButton())
    await screen.findByText(UNCONFIRMED)
    expect(screen.queryByText('feat/a 브랜치에 커밋했어요')).toBeNull()
    expect(screen.getByText('지난 커밋은 feat/a 브랜치에 있어요')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'PR 보기' })).toBeTruthy()
    gh.failWith(null)
    await fill(newBranch(), 'feat/b')
    await user.click(commitButton())
    await committedTo('feat/b')
    expect(screen.queryByRole('link', { name: 'PR 보기' })).toBeNull()
    await tap('PR 만들기')
    await screen.findByRole('link', { name: 'PR 보기' })
    expect(sent('POST pulls').at(-1)![2]).toEqual({ title: '하나 더', head: 'feat/b', base: 'main' })
  })

  /** 더 고쳐서 feat/a에 이어서 커밋한다. 편집기가 보일 때 부른다 */
  async function commitMore() {
    type(await editorWith(editedA.text), '// 하나 더')
    leavePage()
    await openChanges('변경 1')
    await fill(message(), '하나 더')
    await user.click(toCurrent())
    await user.click(commitButton())
    await committedTo('feat/a')
    expect(await onGitHub('feat/a', A)).toEqual(text(`${editedA.text}// 하나 더`))
  }

  test('같은 브랜치에 이어서 커밋하면 PR 링크가 그대로 있다', async () => {
    await commit()
    await tap('PR 만들기')
    const { href } = await screen.findByRole<HTMLAnchorElement>('link', { name: 'PR 보기' })
    await closeChanges()
    await commitMore()
    expect(screen.getByRole<HTMLAnchorElement>('link', { name: 'PR 보기' }).href).toBe(href)
    expect(button('PR 만들기')).toBeNull()
    await closeChanges()
    expect(button('커밋 결과')).toBeNull()
  })

  test('PR을 만들 때까지는 본 결과도 다시 열 수 있다', async () => {
    await commit()
    await closeChanges()
    // 커밋하지 않은 것이 있다는 주황은 아니다
    expect(button('커밋 결과')!.className).toBe('changes-button')
    await tap('파일 목록')
    expect(button('커밋 결과')!.className).toBe('changes-button')
    await tap('닫기')

    // 고친 파일이 있으면 그 수가 먼저다
    const view = await editorWith(editedA.text)
    type(view, '// 하나 더')
    leavePage()
    expect((await findButton('변경 1')).className).toBe('changes-button uncommitted')
    expect(button('커밋 결과')).toBeNull()
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: editedA.text } })
    leavePage()

    // 만들지 못했으면 아직 남은 일이다
    await openChanges('커밋 결과')
    gh.failWith(new NetworkError())
    await tap('PR 만들기')
    await screen.findByText('인터넷에 연결할 수 없어요')
    gh.failWith(null)
    await closeChanges()
    await openChanges('커밋 결과')
    await tap('PR 만들기')
    await screen.findByRole('link', { name: 'PR 보기' })
    await closeChanges()
    expect(button('커밋 결과')).toBeNull()
  })

  test('깃허브가 PR을 거절했으면 끝난 일이다. 같은 브랜치에 이어서 커밋해도 그렇다', async () => {
    await commit()
    await gh.request('POST', '/repos/me/apco/pulls', { title: 't', head: 'feat/a', base: 'main' })
    await tap('PR 만들기')
    await screen.findByText(PR_REFUSED)
    await closeChanges()
    expect(button('커밋 결과')).toBeNull()

    await commitMore()
    // 앞선 거절이 이번 커밋의 결과처럼 보이면 안 된다. PR은 다시 만들어 볼 수 있다
    expect(alerts()).toEqual([])
    gh.failWith(new NetworkError())
    await tap('PR 만들기')
    await screen.findByText('인터넷에 연결할 수 없어요')
    await closeChanges()
    expect(button('커밋 결과')).toBeNull()
  })

  test('이미 PR이 있으면 확인해 달라고 알린다', async () => {
    await commit()
    await gh.request('POST', '/repos/me/apco/pulls', { title: 't', head: 'feat/a', base: 'main' })
    await tap('PR 만들기')
    await screen.findByText(PR_REFUSED)
    expect(button('다시 시도')).toBeNull()
    expect(button('PR 만들기')!.disabled).toBe(false)
  })

  test('인터넷이 끊기면 알리고 다시 시도한다', async () => {
    await commit()
    gh.failWith(new NetworkError())
    await tap('PR 만들기')
    await screen.findByText('인터넷에 연결할 수 없어요')
    gh.failWith(null)
    await tap('다시 시도')
    await screen.findByRole('link', { name: 'PR 보기' })
    expect(alerts()).toEqual([])
  })

  test('두 번 눌러도 하나만 만든다. 만드는 동안에는 커밋하지 않는다', async () => {
    await commit()
    await closeChanges()
    type(await editorWith(editedA.text), '// 하나 더')
    leavePage()
    await openChanges()
    await fill(message(), '하나 더')
    const release = hold('POST pulls')
    const target = button('PR 만들기')!
    act(() => {
      target.click()
      target.click()
    })
    await screen.findByText('PR을 만드는 중이에요')
    expect(commitButton().disabled).toBe(true)
    // 만드는 동안 닫으면 끝난 뒤에 결과를 알려준다
    await closeChanges()
    release()
    await openChanges('커밋 결과')
    expect(screen.getByRole('link', { name: 'PR 보기' })).toBeTruthy()
    expect(sent('POST pulls')).toHaveLength(1)
    expect(commitButton().disabled).toBe(false)
  })

  test('토큰이 만료되면 새 토큰을 받고, 저절로 다시 만들지 않는다', async () => {
    await commit()
    gh.failWith(new AuthError())
    await tap('PR 만들기')
    await screen.findByText(BAD_TOKEN)
    gh.failWith(null)
    await user.click(await screen.findByLabelText('만든 토큰 붙여넣기'))
    await user.paste('github_pat_new')
    await tap('연결하기')
    await waitFor(() => expect(changesScreen()).not.toBeNull())
    expect(screen.getByText('feat/a 브랜치에 커밋했어요')).toBeTruthy()
    expect(sent('POST pulls')).toHaveLength(1)
    await tap('PR 만들기')
    await screen.findByRole('link', { name: 'PR 보기' })
  })
})
