import { undo } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { openDB } from 'idb'
import { StrictMode } from 'react'
import { createFakeGitHub, type FakeFiles, type FakeGitHub } from '../dev/fakeGitHub'
import { App } from './App'
import {
  ApiError,
  AuthError,
  NetworkError,
  type FileResult,
  type GitHub,
  type Repo,
  type Tree,
} from './github/client'
import {
  clearToken,
  getLastWorkspace,
  getToken,
  getWorkspace,
  listDrafts,
  putDraft,
  saveWorkspace,
  setToken,
} from './store/db'
import { openWorkspace } from './store/workspace'

const TOKEN = 'github_pat_good'
const BAD_TOKEN = '토큰이 맞지 않거나 만료됐어요'
const NOT_SAVED = '폰에 저장하지 못했어요. 이 화면을 닫지 마세요'

const A = 'src/main/java/com/example/apco/A.java'
const B = 'src/main/java/com/example/apco/B.java'
const files: FakeFiles = {
  'build.gradle': 'plugins {}\n',
  gradlew: { mode: '100755', content: '#!/bin/sh\n' },
  [A]: 'class A {}\n',
  [B]: 'class B {}\n',
}

const consoleMethods = ['log', 'info', 'warn', 'error', 'debug'] as const

let gh: FakeGitHub
let user: UserEvent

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
function openApp(makeGitHub: (token: string) => GitHub = () => gh) {
  return render(
    <StrictMode>
      <App makeGitHub={makeGitHub} />
    </StrictMode>,
  )
}

/** 토큰을 넣고 me/apco를 연 적이 있는 폰 */
async function usedPhone({ branch = 'main', openFile }: { branch?: string; openFile?: string } = {}) {
  await setToken(TOKEN)
  await saveWorkspace(await openWorkspace(gh, { fullName: 'me/apco', defaultBranch: 'main' }, branch))
  if (openFile) localStorage.setItem('phone-ide:open', JSON.stringify(['me/apco', openFile]))
}

const tap = async (name: string | RegExp) => user.click(await screen.findByRole('button', { name }))
const tokenField = () => screen.findByLabelText<HTMLInputElement>('만든 토큰 붙여넣기')
const search = () => screen.findByLabelText('파일 이름이나 경로 검색')
const listIsOpen = () => screen.queryByLabelText('파일 이름이나 경로 검색') !== null
const unsynced = () => screen.findAllByRole('img', { name: '커밋 안 됨' })
const rows = () => screen.queryAllByRole('listitem').map((row) => row.textContent)
const alerts = () => screen.queryAllByRole('alert').map((alert) => alert.textContent)

async function connect(token = TOKEN) {
  await user.click(await tokenField())
  await user.paste(token)
  await tap('연결하기')
}

/** 화면에 보이는 편집기에 이 내용이 들어올 때까지 기다린다 */
function editorWith(text: string): Promise<EditorView> {
  return waitFor(() => {
    const view = EditorView.findFromDOM(screen.getByRole('textbox', { name: '코드 편집기' }))!
    expect(view.state.sliceDoc()).toBe(text)
    return view
  })
}

/** 목록에서 파일을 눌러 연다 */
async function openFile(path: string, text: string) {
  if (!listIsOpen()) await tap('파일 목록')
  await tap(new RegExp(`${path.split('/').at(-1)}`))
  return editorWith(text)
}

/** 폰에 저장된 초안의 내용이 이렇게 될 때까지 기다린다 */
function expectSaved(...texts: string[]) {
  return waitFor(async () => expect((await listDrafts('me/apco', 'main')).map((d) => d.text)).toEqual(texts))
}

/** 앱이 하던 일을 마칠 틈을 준다. 버려야 할 결과가 정말 버려지는지 볼 때 쓴다 */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)))

function type(view: EditorView, text: string) {
  view.dispatch({ changes: { from: view.state.doc.length, insert: text } })
}

/** 다른 앱으로 넘어간다. 자동 저장이 기다리지 않고 저장한다 */
const leavePage = () => window.dispatchEvent(new Event('pagehide'))

/** 이 글자로 시작하는 버튼이 그려진 바로 그때, React가 effect를 실행하기도 전에 누른다 */
function tapOnceDrawn(text: string) {
  const observer = new MutationObserver(() => {
    const button = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.startsWith(text))
    if (!button) return
    observer.disconnect()
    button.click()
  })
  observer.observe(document.body, { childList: true, subtree: true })
}

/** 폰에 아무것도 쓰지 못하게 한다. store를 주면 그 저장소에만 */
function breakStorage(store?: string) {
  const { put } = IDBObjectStore.prototype
  return vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
    if (store && store !== this.name) return put.apply(this, args)
    throw new DOMException('가득 찼다', 'QuotaExceededError')
  })
}

/** 놓아줄 때까지 토큰 저장소를 붙잡는다. 그동안 앱은 토큰을 지우지 못하고 기다린다 */
async function holdToken(): Promise<() => void> {
  const db = await openDB('phone-ide')
  const { store } = db.transaction('token', 'readwrite')
  let held = true
  const letGo = () => {
    held = false
  }
  // 테스트가 중간에 실패해도 놓아야 다음 테스트가 저장소를 비울 수 있다
  onTestFinished(letGo)
  void (async () => {
    while (held) await store.count()
    db.close()
  })()
  return letGo
}

interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T): void
  reject(error: Error): void
}

/** 테스트가 정한 때에 끝나는 요청 */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

test('토큰 입력 → 레포 → 브랜치 → 파일 → 편집', async () => {
  openApp()
  await connect()
  await tap('me/apco')
  await tap('main')
  const view = await openFile(A, 'class A {}\n')
  expect(listIsOpen()).toBe(false)
  expect(screen.getByRole('heading', { name: 'A.java' })).toBeTruthy()
  expect(screen.queryByRole('img', { name: '커밋 안 됨' })).toBeNull()

  type(view, '// 고침\n')
  leavePage()
  expect(await unsynced()).toHaveLength(1)
  await tap('파일 목록')
  expect(await unsynced()).toHaveLength(2)
  expect(rows()).toEqual(['●A.java…/example/apco', 'build.gradle', 'gradlew', 'B.java…/example/apco'])
})

test('입력이 멈추면 1초 안에 저장한다', async () => {
  await usedPhone()
  openApp()
  type(await openFile(A, 'class A {}\n'), '// 고침\n')
  await screen.findByRole('img', { name: '커밋 안 됨' }, { timeout: 1000 })
  await expectSaved('class A {}\n// 고침\n')
})

describe('연결', () => {
  test('필요한 권한, 고칠 레포만 고르기, 짧은 만료일을 안내하고 토큰 만드는 곳으로 보낸다', async () => {
    openApp()
    expect((await tokenField()).type).toBe('password')
    for (const words of ['고칠 레포만', 'Contents', 'Pull requests', 'Read and write', '만료일은 짧게']) {
      expect(document.body.textContent).toContain(words)
    }
    const link = screen.getByRole<HTMLAnchorElement>('link', { name: '토큰 만들러 가기' })
    expect(link.href).toBe('https://github.com/settings/personal-access-tokens/new')
    // 같은 탭에서 떠나면 뒤에 숨겨 둔 작업 공간이 사라진다
    expect(link.target).toBe('_blank')
  })

  test('토큰의 앞뒤 공백을 지우고 저장한다', async () => {
    const tokens: string[] = []
    openApp((token) => {
      tokens.push(token)
      return gh
    })
    await connect(`  ${TOKEN} \t`)
    await screen.findByRole('button', { name: 'me/apco' })
    expect(tokens).toEqual([TOKEN])
    expect(await getToken()).toBe(TOKEN)
  })

  test.each(['   ', 'github_pat_한글', 'github pat', 'github_pat\u200b', 'github_pat_é'])(
    '토큰에 쓸 수 없는 글자가 있으면 요청하지 않는다: %j',
    async (token) => {
      const makeGitHub = vi.fn(() => gh)
      openApp(makeGitHub)
      await connect(token)
      await screen.findByText(BAD_TOKEN)
      expect(makeGitHub).not.toHaveBeenCalled()
      expect(await getToken()).toBeNull()
    },
  )

  test('잘못된 토큰은 저장하지 않고, 다시 붙여넣을 수 있게 칸을 비운다', async () => {
    gh.failWith(new AuthError())
    openApp()
    await connect('github_pat_wrong')
    await screen.findByText(BAD_TOKEN)
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull()
    expect(await getToken()).toBeNull()
    expect((await tokenField()).value).toBe('')

    gh.failWith(null)
    await connect()
    await screen.findByRole('button', { name: 'me/apco' })
    expect(await getToken()).toBe(TOKEN)
  })

  test('연결 중 오류는 토큰을 저장하지 않고, 다시 시도하면 넣어 둔 토큰으로 연결한다', async () => {
    gh.failWith(new NetworkError())
    openApp()
    await connect()
    await screen.findByText('인터넷에 연결할 수 없어요')
    expect(await getToken()).toBeNull()

    gh.failWith(null)
    const slow = deferred<Repo[]>()
    vi.spyOn(gh, 'listRepos').mockReturnValueOnce(slow.promise)
    await tap('다시 시도')
    await screen.findByText('확인하는 중이에요')
    expect(alerts()).toEqual([])
    slow.resolve([{ fullName: 'me/apco', defaultBranch: 'main', private: true }])
    await screen.findByRole('button', { name: 'me/apco' })
    expect(await getToken()).toBe(TOKEN)
  })

  test('맞는 토큰이면 폰에 저장하지 못해도 이번에는 그대로 쓴다', async () => {
    breakStorage()
    openApp()
    await connect()
    await screen.findByRole('button', { name: 'me/apco' })
    expect(alerts()).toEqual([])
    expect(await getToken()).toBeNull()
  })

  test('저장하지 못한 토큰도 여는 데 실패했을 때 다시 묻지 않는다', async () => {
    await usedPhone()
    await clearToken()
    breakStorage()
    vi.spyOn(gh, 'loadTree').mockRejectedValueOnce(new ApiError(500, ''))
    openApp()
    await connect()
    await screen.findByText('깃허브 요청에 실패했어요 (500)')
    await tap('다시 시도')
    await search()
  })

  test('연결된 뒤에 저장 공간 유지를 한 번 요청한다', async () => {
    const persist = vi.fn(async () => true)
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { persist } })
    gh.failWith(new NetworkError())
    openApp()
    await connect()
    await screen.findByText('인터넷에 연결할 수 없어요')
    expect(persist).not.toHaveBeenCalled()

    gh.failWith(null)
    await tap('다시 시도')
    await tap('me/solo')
    await openFile('README.md', '# solo\n')
    expect(persist).toHaveBeenCalledTimes(1)
  })

  const refuse = () => Promise.reject(new Error('거절'))
  const neverAnswer = () => new Promise(() => {})
  test.each([undefined, {}, { persist: refuse }, { persist: neverAnswer }])(
    '저장 공간 유지를 못 하거나 답이 없는 브라우저에서도 연결된다 (%#)',
    async (storage) => {
      if (storage) Object.defineProperty(navigator, 'storage', { configurable: true, value: storage })
      openApp()
      await connect()
      await screen.findByRole('button', { name: 'me/apco' })
    },
  )

  test('토큰은 화면의 HTML에 나타나지 않는다', async () => {
    const html = () => document.documentElement.outerHTML
    const loading = deferred<never>()
    vi.spyOn(gh, 'listRepos').mockReturnValueOnce(loading.promise)
    openApp()
    await connect()
    expect(html()).not.toContain(TOKEN)
    loading.reject(new Error(`Bearer ${TOKEN}`))
    await screen.findByText('문제가 생겼어요')
    expect(html()).not.toContain(TOKEN)
    await tap('다시 시도')
    await screen.findByRole('button', { name: 'me/apco' })
    expect(html()).not.toContain(TOKEN)
  })

  test('로그아웃하면 토큰만 지우고 연결 화면으로 간다', async () => {
    await usedPhone()
    openApp()
    type(await openFile(A, 'class A {}\n'), '// 고침\n')
    await tap('파일 목록')
    await tap('레포 바꾸기')
    await tap('로그아웃')
    await tokenField()
    expect(alerts()).toEqual([])
    expect(await getToken()).toBeNull()
    await expectSaved('class A {}\n// 고침\n')

    // 다시 연결하면 하던 대로 레포를 고른다
    await connect()
    await screen.findByRole('heading', { name: '레포 고르기' })
  })

  test('토큰을 지우지 못하면 로그아웃한 척하지 않는다', async () => {
    await usedPhone()
    openApp()
    await tap('레포 바꾸기')
    await screen.findByRole('button', { name: 'me/apco' })
    const broken = vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(() => {
      throw new DOMException('실패', 'UnknownError')
    })
    await tap('로그아웃')
    await screen.findByText('문제가 생겼어요')
    broken.mockRestore()
    await tap('다시 시도')
    await tokenField()
    expect(await getToken()).toBeNull()
  })

  test.each(['지우기 전에', '지운 뒤에'])('로그아웃하는 사이에 누른 레포는 토큰을 %s 다 읽어도 열지 않는다', async (when) => {
    await usedPhone()
    openApp()
    await tap('레포 바꾸기')
    await screen.findByRole('button', { name: 'me/solo' })
    const letGo = await holdToken()
    await tap('로그아웃')
    const slow = deferred<string[]>()
    vi.spyOn(gh, 'listBranches').mockReturnValueOnce(slow.promise)
    await tap('me/solo')
    if (when === '지운 뒤에') {
      letGo()
      await tokenField()
    }
    slow.resolve(['main'])
    await settle()
    expect(listIsOpen()).toBe(false)
    letGo()

    // 떠난 화면이 뒤에서 바뀌지 않아, 다시 연결하면 하던 대로 레포를 고른다
    await connect()
    await screen.findByRole('heading', { name: '레포 고르기' })
    expect(listIsOpen()).toBe(false)
  })
})

describe('레포 고르기', () => {
  /** 연결을 마친 레포 화면 */
  async function picker() {
    openApp()
    await connect()
    await screen.findByRole('button', { name: 'me/apco' })
  }

  /** me/apco의 dev를 여는 중에 레포 목록으로 돌아간다 */
  async function giveUpOnDev() {
    const slow = deferred<void>()
    const { loadTree } = gh
    vi.spyOn(gh, 'loadTree').mockImplementationOnce(async (...args) => {
      await slow.promise
      return loadTree(...args)
    })
    await tap('me/apco')
    await tap('dev')
    await tap('다른 레포 고르기')
    slow.resolve()
    await settle()
  }

  test('연결하면서 받은 목록을 받은 순서대로 보여주고 다시 받지 않는다', async () => {
    const listRepos = vi.spyOn(gh, 'listRepos')
    await picker()
    expect(rows()).toEqual(['me/apco', 'me/solo', 'me/empty'])
    expect(listRepos).toHaveBeenCalledTimes(1)
  })

  test('토큰은 있는데 연 적이 없으면 레포부터 고른다', async () => {
    await setToken(TOKEN)
    openApp()
    await screen.findByRole('heading', { name: '레포 고르기' })
    await waitFor(() => expect(rows()).toEqual(['me/apco', 'me/solo', 'me/empty']))
  })

  test('이름의 일부로 찾는다. 대소문자는 가리지 않는다', async () => {
    await picker()
    const box = screen.getByLabelText('레포 이름 검색')
    await user.type(box, 'ME/a')
    expect(rows()).toEqual(['me/apco'])
    await user.type(box, 'zzz')
    expect(rows()).toEqual([])
    await screen.findByText('맞는 레포가 없어요')
  })

  test('열 수 있는 레포가 하나도 없으면 까닭을 알려준다', async () => {
    gh = createFakeGitHub({})
    openApp()
    await connect()
    await screen.findByText('토큰으로 열 수 있는 레포가 없어요. 토큰을 만들 때 레포를 골랐는지 확인해 주세요')
    expect(screen.queryByText('맞는 레포가 없어요')).toBeNull()
    expect(screen.getByRole('button', { name: '로그아웃' })).toBeTruthy()
  })

  test('기본 브랜치가 먼저, 나머지는 받은 순서대로 나오고, 레포로 돌아갈 수 있다', async () => {
    await picker()
    await tap('me/apco')
    await screen.findByRole('button', { name: 'main' })
    expect(rows()).toEqual(['main', 'dev', 'phone/x'])
    expect(screen.queryByText('불러오는 중이에요')).toBeNull()
    await tap('다른 레포 고르기')
    expect(rows()).toEqual(['me/apco', 'me/solo', 'me/empty'])
  })

  test('브랜치가 하나면 바로 연다', async () => {
    await picker()
    await tap('me/solo')
    await search()
    expect(document.body.textContent).toContain('me/solo')
    expect(rows()).toEqual(['README.md'])
  })

  test('빈 레포', async () => {
    await picker()
    await tap('me/empty')
    await screen.findByText('아직 커밋이 없는 레포예요')
    expect(rows()).toHaveLength(3)
  })

  test('목록이 나타나자마자 눌러도 열린다', async () => {
    tapOnceDrawn('me/solo')
    openApp()
    await connect()
    await search()
  })

  test.each([
    ['늦게 와도', (slow: Deferred<string[]>) => slow.resolve(['main', 'old'])],
    ['늦게 실패해도', (slow: Deferred<string[]>) => slow.reject(new AuthError())],
  ])('나중에 누른 레포가 이긴다. 먼저 누른 레포가 %s 버린다', async (_, finish) => {
    await picker()
    const slow = deferred<string[]>()
    vi.spyOn(gh, 'listBranches').mockReturnValueOnce(slow.promise)
    await tap('me/solo')
    await tap('me/apco')
    await screen.findByRole('button', { name: 'phone/x' })
    finish(slow)
    await settle()
    expect(rows()).toEqual(['main', 'dev', 'phone/x'])
    expect(alerts()).toEqual([])
  })

  test('여는 중에 레포로 돌아가면 열지 않는다', async () => {
    await picker()
    await giveUpOnDev()
    expect(rows()).toEqual(['me/apco', 'me/solo', 'me/empty'])
  })

  test('다른 브랜치를 열다 말고 앱을 닫으면, 다음에는 쓰던 브랜치가 초안과 함께 열린다', async () => {
    await usedPhone()
    const app = openApp()
    type(await openFile(A, 'class A {}\n'), '// 고침\n')
    await tap('파일 목록')
    await tap('레포 바꾸기')
    await giveUpOnDev()
    app.unmount()

    openApp()
    await editorWith('class A {}\n// 고침\n')
    await tap('파일 목록')
    expect(screen.getByText('main')).toBeTruthy()
    expect(await unsynced()).toHaveLength(2)
  })

  test('열다 만 브랜치가 그사이 바뀌었어도, 폰에 적어 둔 기준 커밋은 그대로다', async () => {
    await usedPhone({ branch: 'dev' })
    const pinned = (await getLastWorkspace())!
    expect(pinned.branch).toBe('dev')
    await usedPhone()
    gh.moveBranch('me/apco', 'dev', { 'New.java': '' })
    openApp()
    await tap('레포 바꾸기')
    await giveUpOnDev()
    expect(await getWorkspace('me/apco', 'dev')).toEqual(pinned)
  })

  test.each([
    [new ApiError(403, '비밀'), '깃허브 요청에 실패했어요 (403). 토큰이 이 레포를 허용하는지 확인해 주세요'],
    [new ApiError(404, '비밀'), '깃허브 요청에 실패했어요 (404). 토큰이 이 레포를 허용하는지 확인해 주세요'],
    [new ApiError(500, '비밀'), '깃허브 요청에 실패했어요 (500)'],
    [new NetworkError('비밀'), '인터넷에 연결할 수 없어요'],
    [new Error('비밀'), '문제가 생겼어요'],
  ])('깃허브 오류를 알리고 다시 시도한다 (%#)', async (error, text) => {
    await picker()
    gh.failWith(error)
    await tap('me/apco')
    await screen.findByText(text)
    expect(alerts()).toHaveLength(1)

    gh.failWith(null)
    await tap('다시 시도')
    await screen.findByRole('button', { name: 'dev' })
    expect(alerts()).toEqual([])

    gh.failWith(error)
    await tap('dev')
    await screen.findByText(text)
    gh.failWith(null)
    await tap('다시 시도')
    await search()
  })

  test('레포 목록을 받지 못해도 다시 시도하거나 로그아웃할 수 있다', async () => {
    await usedPhone()
    openApp()
    await search()
    gh.failWith(new NetworkError())
    await tap('레포 바꾸기')
    await screen.findByText('인터넷에 연결할 수 없어요')
    expect(screen.getByRole('button', { name: '로그아웃' })).toBeTruthy()
    gh.failWith(null)
    await tap('다시 시도')
    await screen.findByRole('button', { name: 'me/apco' })
  })

  test('토큰이 만료되면 새 토큰을 받고, 새 토큰의 레포에서 다시 고른다', async () => {
    const other = createFakeGitHub({ 'me/other': { main: files } })
    const listRepos = vi.spyOn(other, 'listRepos')
    openApp((token) => (token === TOKEN ? gh : other))
    await connect()
    await screen.findByRole('button', { name: 'me/apco' })
    gh.failWith(new AuthError())
    await tap('me/apco')
    await screen.findByText(BAD_TOKEN)
    await connect('github_pat_new')
    await screen.findByRole('button', { name: 'me/other' })
    expect(rows()).toEqual(['me/other'])
    expect(listRepos).toHaveBeenCalledTimes(1)
    expect(await getToken()).toBe('github_pat_new')
  })
})

describe('다시 열기', () => {
  test.each([
    ['평소에는', null],
    ['인터넷이 끊겨도', new NetworkError()],
    ['토큰이 만료돼도', new AuthError()],
  ])('쓰던 곳에서 이어서 쓴다: %s', async (_, error) => {
    await usedPhone()
    const app = openApp()
    type(await openFile(A, 'class A {}\n'), '// 고침\n')
    // 쓰자마자 앱이 꺼진다
    leavePage()
    app.unmount()

    gh.moveBranch('me/apco', 'main', { [A]: '남이 고침' })
    gh.failWith(error)
    openApp()
    await editorWith('class A {}\n// 고침\n')
    await unsynced()
    expect(listIsOpen()).toBe(false)
  })

  test('고치지 않은 마지막 파일도 다시 연다', async () => {
    await usedPhone()
    const app = openApp()
    await openFile(B, 'class B {}\n')
    expect(localStorage.getItem('phone-ide:open')).toBe(JSON.stringify(['me/apco', B]))
    app.unmount()
    openApp()
    await editorWith('class B {}\n')
    expect(listIsOpen()).toBe(false)
  })

  test('마지막 파일이 없어졌으면 오류 없이 파일 목록을 연다', async () => {
    await usedPhone({ openFile: 'src/Gone.java' })
    openApp()
    await search()
    expect(alerts()).toEqual([])
    // 열린 파일이 없으니 닫을 수도 없다
    expect(screen.queryByRole('button', { name: '닫기' })).toBeNull()
  })

  test.each(['{', 'null', '[]', '3', '["me/apco"]', '["me/apco", 3]', JSON.stringify(['me/solo', A])])(
    '마지막 파일 기록이 이상하면 무시한다: %s',
    async (saved) => {
      await usedPhone()
      localStorage.setItem('phone-ide:open', saved)
      openApp()
      await search()
      expect(alerts()).toEqual([])
    },
  )

  test('localStorage를 못 쓰는 브라우저에서도 파일이 열린다', async () => {
    const denied = () => {
      throw new DOMException('막힘', 'SecurityError')
    }
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(denied)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(denied)
    await usedPhone()
    openApp()
    await openFile(A, 'class A {}\n')
  })

  test('마지막 파일을 읽지 못하면 목록에서 알리고, 다시 시도하면 연다', async () => {
    await usedPhone({ openFile: A })
    gh.failWith(new NetworkError())
    openApp()
    await search()
    await screen.findByText('인터넷에 연결할 수 없어요')
    gh.failWith(null)
    await tap('다시 시도')
    await editorWith('class A {}\n')
    expect(listIsOpen()).toBe(false)
  })

  test('마지막 파일이 오래 걸리면 목록을 열어 다른 파일을 고를 수 있다', async () => {
    await usedPhone({ openFile: A })
    const slow = deferred<FileResult>()
    // StrictMode는 처음 한 번을 두 번 실행한다
    vi.spyOn(gh, 'readFile').mockReturnValueOnce(slow.promise).mockReturnValueOnce(slow.promise)
    openApp()
    await screen.findByText('불러오는 중이에요')
    expect(listIsOpen()).toBe(false)
    await tap('파일 목록')
    slow.resolve({ kind: 'text', text: 'class A {}\n' })
    await openFile(B, 'class B {}\n')
  })

  test.each([
    ['늦게 끝나도', (slow: Deferred<Tree>, old: Tree) => slow.resolve(old)],
    ['늦게 실패해도', (slow: Deferred<Tree>) => slow.reject(new ApiError(500, ''))],
  ])('먼저 시작한 것이 %s 나중에 연 작업 공간을 바꿔치지 않는다', async (_, finish) => {
    await usedPhone()
    const old = await gh.loadTree('me/apco', 'main')
    gh.moveBranch('me/apco', 'main', { 'New.java': '' })
    // StrictMode는 시작을 두 번 한다. 그 첫 번째를 늦춘다
    const slow = deferred<Tree>()
    vi.spyOn(gh, 'loadTree').mockReturnValueOnce(slow.promise)
    openApp()
    await search()
    finish(slow, old)
    await settle()
    expect(rows()).toEqual(['New.java'])
    expect((await getLastWorkspace())?.tree).toEqual(await gh.loadTree('me/apco', 'main'))
  })

  test('브랜치가 없어졌으면 레포 화면에서 다시 고르게 한다', async () => {
    await usedPhone({ branch: 'phone/x' })
    gh.moveBranch('me/apco', 'phone/x', null)
    openApp()
    await screen.findByText('phone/x 브랜치를 찾을 수 없어요. 다시 골라 주세요')
    await tap('me/apco')
    await tap('main')
    await search()
    expect(alerts()).toEqual([])
  })

  test('깃허브 오류로 열지 못하면 다시 시도하거나 다른 레포를 고를 수 있다', async () => {
    await usedPhone({ openFile: A })
    gh.failWith(new ApiError(500, ''))
    const app = openApp()
    await screen.findByText('깃허브 요청에 실패했어요 (500)')
    gh.failWith(null)
    await tap('다시 시도')
    await editorWith('class A {}\n')
    app.unmount()

    gh.failWith(new ApiError(500, ''))
    openApp()
    await screen.findByText('깃허브 요청에 실패했어요 (500)')
    gh.failWith(null)
    await tap('레포 바꾸기')
    await screen.findByRole('button', { name: 'me/solo' })
  })

  test('폰의 저장소를 읽지 못하면 알리고 다시 시도한다', async () => {
    await usedPhone()
    const broken = vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(() => {
      throw new DOMException('실패', 'UnknownError')
    })
    openApp()
    await screen.findByText('문제가 생겼어요')
    broken.mockRestore()
    await tap('다시 시도')
    await search()
  })

  test('처음부터 토큰이 만료돼 있으면 새 토큰을 받고 마지막 파일까지 이어서 연다', async () => {
    await usedPhone({ openFile: A })
    gh.failWith(new AuthError())
    openApp()
    await screen.findByText(BAD_TOKEN)
    gh.failWith(null)
    await connect('github_pat_new')
    await editorWith('class A {}\n')
  })
})

describe('편집 중 토큰 만료', () => {
  test('새 토큰을 넣으면 같은 편집기로 돌아오고, 하던 요청을 저절로 다시 하지 않는다', async () => {
    const expired = createFakeGitHub({ 'me/apco': { main: files } })
    await usedPhone()
    openApp((token) => (token === TOKEN ? expired : gh))
    const view = await openFile(A, 'class A {}\n')
    type(view, '// 저장 전')
    expired.failWith(new AuthError())
    await openFileExpectingExpiry(B)

    // 편집기는 숨었을 뿐이고, 화면을 떠나면 그 내용도 저장된다
    expect(screen.queryByRole('textbox', { name: '코드 편집기' })).toBeNull()
    type(view, ' 글자')
    leavePage()
    await expectSaved('class A {}\n// 저장 전 글자')

    const requests = [vi.spyOn(gh, 'readFile'), vi.spyOn(gh, 'loadTree'), vi.spyOn(gh, 'listRepos')]
    await connect('github_pat_new')
    expect(await editorWith('class A {}\n// 저장 전 글자')).toBe(view)
    expect(listIsOpen()).toBe(false)
    expect(alerts()).toEqual([])
    expect(requests.map((request) => request.mock.calls.length)).toEqual([0, 0, 1])
    expect(await getToken()).toBe('github_pat_new')
    undo(view)
    expect(view.state.sliceDoc()).not.toBe('class A {}\n// 저장 전 글자')

    // 새 토큰으로 요청한다
    await openFile(B, 'class B {}\n')
  })

  async function openFileExpectingExpiry(path: string) {
    await tap('파일 목록')
    await tap(new RegExp(path.split('/').at(-1)!))
    await screen.findByText(BAD_TOKEN)
  }

  test('열린 파일이 없었으면 파일 목록으로 돌아온다', async () => {
    await usedPhone()
    openApp()
    await search()
    gh.failWith(new AuthError())
    await tap(/A\.java/)
    await screen.findByText(BAD_TOKEN)
    expect(listIsOpen()).toBe(true)
    expect(screen.queryByRole('button', { name: /A\.java/ })).toBeNull()

    gh.failWith(null)
    const readFile = vi.spyOn(gh, 'readFile')
    await connect('github_pat_new')
    await screen.findByRole('button', { name: /A\.java/ })
    expect(alerts()).toEqual([])
    expect(readFile).not.toHaveBeenCalled()
  })

  test('새 토큰도 틀리면 작업 공간은 그대로 두고 다시 묻는다', async () => {
    await usedPhone()
    openApp()
    const view = await openFile(A, 'class A {}\n')
    gh.failWith(new AuthError())
    await openFileExpectingExpiry(B)
    await connect('github_pat_wrong')
    await screen.findByText(BAD_TOKEN)
    expect(await getToken()).toBe(TOKEN)
    gh.failWith(null)
    await connect('github_pat_new')
    expect(await editorWith('class A {}\n')).toBe(view)
  })
})

describe('파일 열기', () => {
  test.each([
    ['편집할 수 없는 파일이에요', new Uint8Array([0, 1])],
    ['1MB가 넘어 열 수 없어요', 'x'.repeat(1_048_577)],
  ])('%s', async (text, content) => {
    gh.moveBranch('me/apco', 'main', { ...files, 'a.bin': content })
    await usedPhone()
    openApp()
    await tap('a.bin')
    await screen.findByText(text)
    // 다시 해도 같으니 다시 시도 버튼이 없다. 목록에서 다른 파일을 고르면 된다
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull()
    await openFile(A, 'class A {}\n')
    await tap('파일 목록')
    expect(alerts()).toEqual([])
  })

  test.each([
    [new ApiError(403, '비밀'), '깃허브 요청에 실패했어요 (403). 토큰이 이 레포를 허용하는지 확인해 주세요'],
    [new ApiError(500, '비밀'), '깃허브 요청에 실패했어요 (500)'],
    [new NetworkError('비밀'), '인터넷에 연결할 수 없어요'],
    [new Error('비밀'), '문제가 생겼어요'],
  ])('읽지 못하면 열려 있던 파일을 그대로 두고, 다시 시도하면 연다 (%#)', async (error, text) => {
    await usedPhone()
    openApp()
    const view = await openFile(A, 'class A {}\n')
    await tap('파일 목록')
    gh.failWith(error)
    await tap(/B\.java/)
    await screen.findByText(text)
    expect(await editorWith('class A {}\n')).toBe(view)

    gh.failWith(null)
    await tap('다시 시도')
    await editorWith('class B {}\n')
    expect(alerts()).toEqual([])
  })

  test('목록이 나타나자마자 눌러도 열린다', async () => {
    await usedPhone()
    tapOnceDrawn('A.java')
    openApp()
    await editorWith('class A {}\n')
  })

  test('나중에 누른 파일이 이긴다. 먼저 누른 파일은 늦게 와도 버린다', async () => {
    await usedPhone()
    openApp()
    const slow = deferred<FileResult>()
    vi.spyOn(gh, 'readFile').mockReturnValueOnce(slow.promise)
    await tap(/A\.java/)
    await screen.findByText('불러오는 중이에요')
    const view = await openFile(B, 'class B {}\n')
    type(view, '// B')
    slow.resolve({ kind: 'text', text: 'class A {}\n' })
    await settle()
    expect(await editorWith('class B {}\n// B')).toBe(view)
    expect(screen.getByRole('heading', { name: 'B.java' })).toBeTruthy()
  })

  test.each([
    ['토큰이 만료됐어도', (slow: Deferred<FileResult>) => slow.reject(new AuthError())],
    ['편집할 수 없어도', (slow: Deferred<FileResult>) => slow.resolve({ kind: 'binary' })],
  ])('먼저 누른 파일이 늦게 와서 %s 알리지 않는다', async (_, finish) => {
    await usedPhone()
    openApp()
    const slow = deferred<FileResult>()
    vi.spyOn(gh, 'readFile').mockReturnValueOnce(slow.promise)
    await tap(/A\.java/)
    await openFile(B, 'class B {}\n')
    finish(slow)
    await settle()
    expect(screen.queryByRole('heading', { name: '깃허브에 연결' })).toBeNull()
    expect(alerts()).toEqual([])
    expect(listIsOpen()).toBe(false)
  })

  test('목록을 닫으면 여는 중이던 파일은 열지 않는다', async () => {
    await usedPhone()
    openApp()
    const view = await openFile(A, 'class A {}\n')
    const slow = deferred<FileResult>()
    vi.spyOn(gh, 'readFile').mockReturnValueOnce(slow.promise)
    await tap('파일 목록')
    await tap(/B\.java/)
    await tap('닫기')
    expect(screen.queryByText('불러오는 중이에요')).toBeNull()
    slow.resolve({ kind: 'text', text: 'class B {}\n' })
    await settle()
    expect(await editorWith('class A {}\n')).toBe(view)
    expect(listIsOpen()).toBe(false)
  })

  test('이미 열린 파일을 누르면 목록만 닫는다. 인터넷이 없어도 된다', async () => {
    await usedPhone()
    openApp()
    const view = await openFile(A, 'class A {}\n')
    gh.failWith(new NetworkError())
    await tap('파일 목록')
    await tap(/A\.java/)
    expect(listIsOpen()).toBe(false)
    expect(await editorWith('class A {}\n')).toBe(view)
  })

  test('다른 파일을 여는 동안 친 글자까지 저장한 다음 바꾼다', async () => {
    await usedPhone()
    openApp()
    const view = await openFile(A, 'class A {}\n')
    const slow = deferred<FileResult>()
    vi.spyOn(gh, 'readFile').mockReturnValueOnce(slow.promise)
    await tap('파일 목록')
    await tap(/B\.java/)
    type(view, '// 늦게 친 글자')
    slow.resolve({ kind: 'text', text: 'class B {}\n' })
    await editorWith('class B {}\n')
    await expectSaved('class A {}\n// 늦게 친 글자')
    await openFile(A, 'class A {}\n// 늦게 친 글자')
  })

  test('실행 권한과 원래 내용을 초안에 남긴다', async () => {
    await usedPhone()
    openApp()
    type(await openFile('gradlew', '#!/bin/sh\n'), 'exec java\n')
    leavePage()
    await unsynced()
    expect(await listDrafts('me/apco', 'main')).toEqual([
      {
        repo: 'me/apco',
        branch: 'main',
        path: 'gradlew',
        mode: '100755',
        baseText: '#!/bin/sh\n',
        text: '#!/bin/sh\nexec java\n',
      },
    ])
  })

  test('원래대로 되돌리면 ●가 사라진다. 다른 파일에 다녀와도 같다', async () => {
    await usedPhone()
    openApp()
    type(await openFile(A, 'class A {}\n'), '// 고침')
    await openFile(B, 'class B {}\n')
    const view = await openFile(A, 'class A {}\n// 고침')
    await unsynced()
    view.dispatch({ changes: { from: 11, to: view.state.doc.length } })
    leavePage()
    await waitFor(() => expect(screen.queryByRole('img', { name: '커밋 안 됨' })).toBeNull())
    await expectSaved()
  })
})

describe('저장 실패', () => {
  test('저장하지 못하면 알리고, 다음 저장이 성공하면 사라진다', async () => {
    await usedPhone()
    openApp()
    const view = await openFile(A, 'class A {}\n')
    const broken = breakStorage()
    type(view, '1')
    leavePage()
    await screen.findByText(NOT_SAVED)
    broken.mockRestore()
    type(view, '2')
    leavePage()
    await waitFor(() => expect(alerts()).toEqual([]))
    await expectSaved('class A {}\n12')
  })

  test('아무것도 쓸 수 없는 폰에서도 쓰던 초안이 열리고, 자리가 생기면 이어서 저장한다', async () => {
    await usedPhone({ openFile: A })
    await putDraft({ repo: 'me/apco', branch: 'main', path: A, mode: '100644', baseText: 'class A {}\n', text: '쓰던 글' })
    const broken = breakStorage()
    openApp()
    const view = await editorWith('쓰던 글')
    expect(alerts()).toEqual([])
    type(view, '1')
    leavePage()
    await screen.findByText(NOT_SAVED)
    await expectSaved('쓰던 글')

    broken.mockRestore()
    type(view, '2')
    leavePage()
    await waitFor(() => expect(alerts()).toEqual([]))
    await expectSaved('쓰던 글12')
  })

  test('작업 공간을 적지 못한 채 열었어도, 초안을 저장하면 그 초안의 기준 커밋이 함께 남는다', async () => {
    const broken = breakStorage()
    openApp()
    await connect()
    await tap('me/apco')
    await tap('main')
    const view = await openFile(A, 'class A {}\n')
    expect(await getLastWorkspace()).toBeNull()
    broken.mockRestore()
    type(view, '// 고침')
    leavePage()
    await expectSaved('class A {}\n// 고침')

    const opened = await gh.loadTree('me/apco', 'main')
    expect((await getLastWorkspace())?.tree).toEqual(opened)
    gh.moveBranch('me/apco', 'main', { [A]: '남이 고침' })
    const again = await openWorkspace(gh, { fullName: 'me/apco', defaultBranch: 'main' }, 'main')
    expect(again.tree).toEqual(opened)
  })

  test('기준 커밋을 적지 못하면 초안도 적지 않는다. 옛 커밋에 붙은 초안은 남의 변경을 되돌린다', async () => {
    await usedPhone()
    gh.moveBranch('me/apco', 'main', { [A]: '남이 고침' })
    const broken = breakStorage('workspaces')
    openApp()
    type(await openFile(A, '남이 고침'), ', 나도 고침')
    leavePage()
    await screen.findByText(NOT_SAVED)
    expect(await listDrafts('me/apco', 'main')).toEqual([])

    broken.mockRestore()
    await tap('다시 시도')
    await waitFor(() => expect(alerts()).toEqual([]))
    await expectSaved('남이 고침, 나도 고침')
    expect((await getLastWorkspace())?.tree).toEqual(await gh.loadTree('me/apco', 'main'))
  })

  test.each([
    ['다른 파일', () => tap(/B\.java/)],
    ['다른 레포', () => tap('레포 바꾸기')],
    [
      '새 파일',
      async () => {
        await tap('＋ 새 파일')
        await user.type(await screen.findByLabelText('새 파일 경로'), 'New.java')
        await tap('만들기')
      },
    ],
  ])('저장하지 못한 파일은 떠나지 않는다: %s', async (_, leave) => {
    await usedPhone()
    openApp()
    const view = await openFile(A, 'class A {}\n')
    const broken = breakStorage()
    type(view, '// 여기에만 있다')
    await tap('파일 목록')
    await leave()
    await waitFor(() => expect(listIsOpen()).toBe(false))
    expect(await editorWith('class A {}\n// 여기에만 있다')).toBe(view)
    await screen.findByText(NOT_SAVED)

    // 자리가 생기면 다시 시도해 저장하고 떠날 수 있다
    broken.mockRestore()
    await tap('다시 시도')
    await waitFor(() => expect(alerts()).toEqual([]))
    await tap('파일 목록')
    await leave()
    await waitFor(() => expect(screen.queryByText('A.java', { selector: 'h1' })).toBeNull())
    await waitFor(async () =>
      expect(await listDrafts('me/apco', 'main')).toContainEqual(
        expect.objectContaining({ path: A, text: 'class A {}\n// 여기에만 있다' }),
      ),
    )
  })

  test('파일을 여는 동안 친 글자를 저장하지 못하면 바꾸지 않는다', async () => {
    await usedPhone()
    openApp()
    const view = await openFile(A, 'class A {}\n')
    const slow = deferred<FileResult>()
    vi.spyOn(gh, 'readFile').mockReturnValueOnce(slow.promise)
    await tap('파일 목록')
    await tap(/B\.java/)
    breakStorage()
    type(view, '// 여기에만 있다')
    slow.resolve({ kind: 'text', text: 'class B {}\n' })
    await screen.findByText(NOT_SAVED)
    await waitFor(() => expect(listIsOpen()).toBe(false))
    expect(await editorWith('class A {}\n// 여기에만 있다')).toBe(view)
  })

  test('목록이나 연결 화면이 떠 있어도 저장하지 못했다고 알린다', async () => {
    await usedPhone()
    openApp()
    const view = await openFile(A, 'class A {}\n')
    breakStorage()
    type(view, '// 여기에만 있다')
    await tap('파일 목록')
    await waitFor(() => expect(alerts()).toEqual([`${NOT_SAVED}다시 시도`]))
    expect(listIsOpen()).toBe(true)

    gh.failWith(new AuthError())
    await tap(/B\.java/)
    await waitFor(() => expect(alerts()).toEqual([`${NOT_SAVED}다시 시도`, BAD_TOKEN]))
  })
})

describe('파일 목록', () => {
  test('레포와 브랜치를 보여주고, 고친 파일과 새 파일을 먼저, 나머지는 경로순으로 보여준다', async () => {
    gh.moveBranch('me/apco', 'main', { 'z.txt': '', 'a/b/c/d.txt': '', 'a/b.txt': '', 'B.md': '', 'a/b/c.txt': '' })
    await usedPhone()
    await putDraft({ repo: 'me/apco', branch: 'main', path: 'z.txt', mode: '100644', baseText: '', text: 'z' })
    await putDraft({ repo: 'me/apco', branch: 'main', path: 'n/New.java', mode: '100644', baseText: null, text: '' })
    openApp()
    await unsynced()
    expect(screen.getByText('me/apco')).toBeTruthy()
    expect(screen.getByText('main')).toBeTruthy()
    expect(rows()).toEqual(['●New.javan', '●z.txt', 'B.md', 'b.txta', 'c.txta/b', 'd.txt…/b/c'])
  })

  test.each([
    ['다시 시도하면', () => tap('다시 시도')],
    [
      '파일을 열면',
      async () => {
        await openFile(B, 'class B {}\n')
        await tap('파일 목록')
      },
    ],
  ])('고친 파일을 읽지 못하면 알리고, %s 보여준다', async (_, recover) => {
    await setToken(TOKEN)
    openApp()
    await tap('me/apco')
    const broken = vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(() => {
      throw new DOMException('실패', 'UnknownError')
    })
    await tap('main')
    await screen.findByText('문제가 생겼어요')
    expect(rows()).toHaveLength(4)

    await putDraft({ repo: 'me/apco', branch: 'main', path: 'New.java', mode: '100644', baseText: null, text: '' })
    broken.mockRestore()
    await recover()
    await unsynced()
    expect(rows()[0]).toBe('●New.java')
    expect(alerts()).toEqual([])
  })

  test('경로 전체에서 찾는다. 대소문자와 앞뒤 공백은 가리지 않는다', async () => {
    await usedPhone()
    openApp()
    const box = await search()
    await user.type(box, ' EXAMPLE/apco/b ')
    expect(rows()).toEqual(['B.java…/example/apco'])
    await user.type(box, 'zzz')
    expect(rows()).toEqual([])
    await screen.findByText('맞는 파일이 없어요')
  })

  test('200개까지만 그리고 몇 개가 더 있는지 알려준다', async () => {
    const many = Object.fromEntries(Array.from({ length: 249 }, (_, i) => [`f${String(i).padStart(3, '0')}.txt`, '']))
    gh.moveBranch('me/apco', 'main', many)
    await usedPhone()
    await putDraft({ repo: 'me/apco', branch: 'main', path: 'new.txt', mode: '100644', baseText: null, text: '' })
    openApp()
    await unsynced()
    expect(rows()).toHaveLength(200)
    await screen.findByText('50개 더 있어요. 검색해서 찾아 주세요')
    await user.type(await search(), 'f24')
    expect(rows()).toHaveLength(9)
    expect(screen.queryByText(/더 있어요/)).toBeNull()
  })

  test('방금 고친 파일은 목록을 열자마자 위에 있다', async () => {
    await usedPhone()
    openApp()
    type(await openFile(B, 'class B {}\n'), '// 고침')
    await tap('파일 목록')
    // 자동 저장은 0.8초를 기다린다. 그때까지 두면 누르려던 줄이 밀린다
    await waitFor(() => expect(rows()[0]).toBe('●B.java…/example/apco'), { timeout: 500 })
  })

  test('☰로 열고 ✕로 닫는다', async () => {
    await usedPhone()
    openApp()
    const view = await openFile(A, 'class A {}\n')
    await tap('파일 목록')
    expect(listIsOpen()).toBe(true)
    // 가려진 편집기에는 글자를 칠 수 없다
    expect(view.dom.closest('[inert]')).not.toBeNull()
    await tap('닫기')
    expect(listIsOpen()).toBe(false)
    expect(view.dom.closest('[inert]')).toBeNull()
    expect(await editorWith('class A {}\n')).toBe(view)
  })

  test('파일이 너무 많은 레포는 일부만 보인다고 알리고 새 파일을 막는다', async () => {
    const { loadTree } = gh
    vi.spyOn(gh, 'loadTree').mockImplementation(async (...args) => ({ ...(await loadTree(...args)), truncated: true }))
    await usedPhone()
    openApp()
    await screen.findByText('파일이 너무 많아 일부만 보여요')
    expect(screen.getByText('파일이 너무 많아 새 파일은 만들 수 없어요')).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '＋ 새 파일' }).disabled).toBe(true)
  })
})

describe('새 파일', () => {
  /** 새 파일 칸에 경로를 넣고 만든다 */
  async function create(path: string) {
    if (!screen.queryByLabelText('새 파일 경로')) await tap('＋ 새 파일')
    const field = await screen.findByLabelText<HTMLInputElement>('새 파일 경로')
    await user.clear(field)
    if (path) await user.type(field, path)
    await tap('만들기')
    return field
  }

  test('빈 편집기로 열리고, 한 글자도 치기 전에 앱이 꺼져도 남는다', async () => {
    await usedPhone()
    const app = openApp()
    await create('  src/main/java/New.java ')
    await editorWith('')
    // 자동 저장의 0.8초를 기다리지 않는다
    await waitFor(async () => expect(await listDrafts('me/apco', 'main')).toHaveLength(1), { timeout: 500 })
    expect(screen.getByRole('heading', { name: 'New.java' })).toBeTruthy()
    expect(listIsOpen()).toBe(false)
    app.unmount()

    gh.failWith(new NetworkError())
    openApp()
    const view = await editorWith('')
    await tap('파일 목록')
    await unsynced()
    expect(rows()[0]).toBe('●New.java…/main/java')
    await tap('닫기')
    type(view, 'class New {}')
    leavePage()
    await waitFor(async () =>
      expect(await listDrafts('me/apco', 'main')).toEqual([
        {
          repo: 'me/apco',
          branch: 'main',
          path: 'src/main/java/New.java',
          mode: '100644',
          baseText: null,
          text: 'class New {}',
        },
      ]),
    )
  })

  test('열린 파일의 폴더가 미리 채워져 있다', async () => {
    await usedPhone()
    openApp()
    await tap('＋ 새 파일')
    expect((await screen.findByLabelText<HTMLInputElement>('새 파일 경로')).value).toBe('')
    await openFile(A, 'class A {}\n')
    await tap('파일 목록')
    await tap('＋ 새 파일')
    expect((await screen.findByLabelText<HTMLInputElement>('새 파일 경로')).value).toBe(
      'src/main/java/com/example/apco/',
    )
  })

  test('만들 수 없는 경로는 칸 아래에 까닭을 보여준다. 숨은 항목도 덮어쓰지 않는다', async () => {
    gh.moveBranch('me/apco', 'main', { ...files, link: { mode: '120000' }, 'libs/sub': { mode: '160000' } })
    await usedPhone()
    await putDraft({ repo: 'me/apco', branch: 'main', path: 'Draft.java', mode: '100644', baseText: null, text: '초안' })
    openApp()
    const readFile = vi.spyOn(gh, 'readFile')
    for (const [path, text] of [
      ['', '파일 경로를 입력해 주세요'],
      ['   ', '파일 경로를 입력해 주세요'],
      ['src/', '쓸 수 없는 경로예요'],
      [A, '이미 있는 파일이에요'],
      ['Draft.java', '이미 있는 파일이에요'],
      ['link', '이미 있는 파일이에요'],
      ['libs/sub/x', '같은 이름의 파일이나 폴더가 있어요'],
      ['src/main', '같은 이름의 파일이나 폴더가 있어요'],
    ]) {
      const field = await create(path)
      await screen.findByText(text)
      expect(alerts()).toEqual([text])
      expect(field.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id)
    }
    expect(listIsOpen()).toBe(true)
    expect(readFile).not.toHaveBeenCalled()
    await expectSaved('초안')
  })

  test('화면이 아직 모르는 초안도 빈 파일로 덮지 않는다', async () => {
    await usedPhone()
    openApp()
    await search()
    await settle()
    await putDraft({ repo: 'me/apco', branch: 'main', path: 'New.java', mode: '100644', baseText: null, text: '쓴 글' })
    await create('New.java')
    await screen.findByText('이미 있는 파일이에요')
    await expectSaved('쓴 글')
  })

  test('저장하지 못한 새 파일을 같은 경로로 다시 만들어도 쓴 글을 지우지 않는다', async () => {
    await usedPhone()
    openApp()
    await search()
    const broken = breakStorage()
    await create('New.java')
    const view = await editorWith('')
    type(view, '여기에만 있다')
    await tap('파일 목록')
    await waitFor(() => expect(alerts()).toHaveLength(1))
    broken.mockRestore()

    await create('New.java')
    await screen.findByText('이미 있는 파일이에요')
    await tap('닫기')
    expect(await editorWith('여기에만 있다')).toBe(view)
    leavePage()
    await expectSaved('여기에만 있다')
  })

  test('폰에 저장하지 못하면 알리고, 만든 파일은 열어 둔다', async () => {
    await usedPhone()
    openApp()
    await search()
    const broken = breakStorage()
    await create('New.java')
    const view = await editorWith('')
    await screen.findByText(NOT_SAVED)
    broken.mockRestore()
    type(view, 'x')
    leavePage()
    await waitFor(() => expect(alerts()).toEqual([]))
    await expectSaved('x')
  })
})
