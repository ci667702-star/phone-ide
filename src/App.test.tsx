import { undo } from '@codemirror/commands'
import { screen } from '@testing-library/react'
import { createFakeGitHub } from '../dev/fakeGitHub'
import { ApiError, AuthError, NetworkError, type FileResult, type Tree } from './github/client'
import { getLastWorkspace, getToken } from './store/db'
import {
  A,
  alerts,
  B,
  BAD_TOKEN,
  comeFromAnotherPage,
  connect,
  deferred,
  type Deferred,
  editorWith,
  expectSaved,
  files,
  gh,
  leavePage,
  listIsOpen,
  openApp,
  openFile,
  pressBack,
  rows,
  search,
  settle,
  tap,
  TOKEN,
  tokenField,
  type,
  unsynced,
  usedPhone,
} from './test-app'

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

test('화면 키보드가 열리면 남은 높이에 맞춘다', async () => {
  const phone = Object.assign(new EventTarget(), { width: 360, height: 740, offsetTop: 0, scale: 1 })
  vi.stubGlobal('visualViewport', phone)
  onTestFinished(() => {
    vi.unstubAllGlobals()
    document.documentElement.removeAttribute('style')
    document.documentElement.removeAttribute('data-keyboard')
  })
  openApp()
  phone.height = 400
  phone.dispatchEvent(new Event('resize'))
  expect(document.documentElement.style.getPropertyValue('--app-height')).toBe('400px')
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
    // 열린 파일이 없으니 돌아갈 편집기도 없다
    expect(screen.queryByRole('button', { name: '편집으로 돌아가기' })).toBeNull()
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

  test.each([
    ['버튼으로', () => tap('편집으로 돌아가기')],
    ['폰의 뒤로 가기로', pressBack],
  ])('새 토큰이 없어도 %s 하던 편집으로 돌아간다', async (_, goBack) => {
    await usedPhone()
    await comeFromAnotherPage()
    openApp()
    const view = await openFile(A, 'class A {}\n')
    type(view, '// 저장 전')
    gh.failWith(new AuthError())
    await openFileExpectingExpiry(B)
    await goBack()
    expect(await editorWith('class A {}\n// 저장 전')).toBe(view)
    expect(listIsOpen()).toBe(false)
    expect(alerts()).toEqual([])
    type(view, ' 글자')
    leavePage()
    await expectSaved('class A {}\n// 저장 전 글자')

    // 토큰은 그대로 만료돼 있어, 다음에 깃허브가 필요할 때 다시 묻는다
    await openFileExpectingExpiry(B)
    await goBack()
    expect(await editorWith('class A {}\n// 저장 전 글자')).toBe(view)
    expect(await pressBack()).toBe(false)
    expect(listIsOpen()).toBe(true)
  })

  test('열린 파일이 없었으면 편집으로 돌아가기는 파일 목록으로 간다', async () => {
    await usedPhone()
    openApp()
    await search()
    gh.failWith(new AuthError())
    await tap(/A\.java/)
    await tap('편집으로 돌아가기')
    await screen.findByRole('button', { name: /A\.java/ })
    expect(alerts()).toEqual([])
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

describe('저장 공간 유지', () => {
  /** 홈 화면에 설치한 앱인지를 이 방법으로 알리는 브라우저 */
  function openedAs(how: '설치한 앱' | '아이폰에 설치한 앱' | '브라우저의 탭') {
    vi.stubGlobal('matchMedia', (query: string) =>
      Object.assign(new EventTarget(), { matches: how === '설치한 앱' && query === '(display-mode: standalone)' }),
    )
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: how === '아이폰에 설치한 앱' })
    onTestFinished(() => {
      vi.unstubAllGlobals()
      Reflect.deleteProperty(navigator, 'standalone')
    })
  }

  /** 이미 유지하기로 했는지를 이렇게 답하는 브라우저 */
  function storage(persisted: () => Promise<unknown>) {
    const persist = vi.fn(async () => true)
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { persisted, persist } })
    return persist
  }

  test.each([
    ['설치한 앱', false, 1],
    ['아이폰에 설치한 앱', false, 1],
    ['설치한 앱', true, 0],
    ['브라우저의 탭', false, 0],
  ] as const)('연결된 앱을 켤 때 %s이고 유지하는 중이 %s면 %i번 부탁한다', async (how, persisted, times) => {
    openedAs(how)
    const persist = storage(async () => persisted)
    await usedPhone()
    openApp()
    await openFile(A, 'class A {}\n')
    expect(persist).toHaveBeenCalledTimes(times)
  })

  test('설치한 앱도 연결하기 전에는 부탁하지 않고, 연결되면 한 번 부탁한다', async () => {
    openedAs('설치한 앱')
    const persist = storage(async () => false)
    openApp()
    await tokenField()
    expect(persist).not.toHaveBeenCalled()
    await connect()
    await tap('me/solo')
    await openFile('README.md', '# solo\n')
    expect(persist).toHaveBeenCalledTimes(1)
  })

  const refuse = () => Promise.reject(new Error('거절'))
  const neverAnswer = () => new Promise(() => {})
  test.each([
    undefined,
    {},
    { persisted: refuse },
    { persisted: neverAnswer },
    { persisted: async () => false },
    { persisted: async () => false, persist: refuse },
    { persisted: async () => false, persist: neverAnswer },
  ])('물을 수 없거나 답이 없는 브라우저에서도 설치한 앱이 열린다 (%#)', async (value) => {
    openedAs('설치한 앱')
    if (value) Object.defineProperty(navigator, 'storage', { configurable: true, value })
    await usedPhone()
    openApp()
    await openFile(A, 'class A {}\n')
    expect(alerts()).toEqual([])
  })
})
