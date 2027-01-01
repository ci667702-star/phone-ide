import { undo } from '@codemirror/commands'
import { screen, waitFor } from '@testing-library/react'
import { createFakeGitHub, type FakeGitHub } from '../../dev/fakeGitHub'
import { ApiError, AuthError, NetworkError, type GitHub } from '../github/client'
import { getLastWorkspace, getToken, getWorkspace, putDraft, setToken } from '../store/db'
import {
  A,
  alerts,
  BAD_TOKEN,
  busyRows,
  comeFromAnotherPage,
  connect,
  deferred,
  type Deferred,
  editorWith,
  expectSaved,
  files,
  gh as sharedGh,
  goToRepos,
  leavePage,
  listIsOpen,
  openApp as openSharedApp,
  openFile,
  pressBack,
  rows,
  search,
  settle,
  tap,
  tapOnceDrawn,
  TOKEN,
  type,
  unsynced,
  usedPhone,
  user,
} from '../test-app'

// 레포가 하나도 없는 깃허브로 바꿔 끼우는 테스트가 있어, 이 파일은 바꿀 수 있는 gh를 따로 둔다
let gh: FakeGitHub
beforeEach(() => {
  gh = sharedGh
})
const openApp = (makeGitHub: (token: string) => GitHub = () => gh) => openSharedApp(makeGitHub)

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
    await tap('레포 목록')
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
    await tap('레포 목록')
    expect(rows()).toEqual(['me/apco', 'me/solo', 'me/empty'])
  })

  test('브랜치가 하나면 바로 연다', async () => {
    await picker()
    await tap('me/solo')
    await search()
    expect(document.body.textContent).toContain('me/solo')
    expect(rows()).toEqual(['README.md'])
  })

  /** 이 브랜치에 커밋 안 한 글을 남긴다 */
  const leaveText = (repo: string, branch: string) =>
    putDraft({ repo, branch, path: A, mode: '100644', baseText: 'class A {}\n', text: `// ${branch}에 남은 글\n` })

  test('커밋 안 한 글이 남은 브랜치에는 고친 파일처럼 ●가 붙는다. 깃허브에서 지워졌어도 나오고, 묻지 않고 열린다', async () => {
    for (const branch of ['dev', 'phone/x']) {
      await usedPhone({ branch })
      await leaveText('me/apco', branch)
    }
    await usedPhone()
    gh.moveBranch('me/apco', 'phone/x', null)
    openApp()
    await tap('브랜치 목록')
    await screen.findByRole('button', { name: 'main' })
    expect(rows()).toEqual(['main', '●dev', '●phone/x'])
    expect(await unsynced()).toHaveLength(2)

    gh.failWith(new NetworkError())
    await tap(/phone\/x$/)
    await openFile(A, '// phone/x에 남은 글\n')
    expect(alerts()).toEqual([])
  })

  test('깃허브에 브랜치가 하나뿐이어도, 다른 브랜치에 남은 글이 있으면 고르게 한다', async () => {
    await leaveText('me/solo', 'old')
    await picker()
    await tap('me/solo')
    await screen.findByRole('button', { name: 'main' })
    expect(rows()).toEqual(['main', '●old'])
  })

  test('브랜치를 고르러 가면, 깃허브에서 지워진 브랜치의 파일 목록을 폰에서도 지운다', async () => {
    for (const branch of ['dev', 'phone/x', 'main']) await usedPhone({ branch })
    gh.moveBranch('me/apco', 'dev', null)
    openApp()
    await tap('브랜치 목록')
    await waitFor(async () => expect(await getWorkspace('me/apco', 'dev')).toBeNull())
    expect(await getWorkspace('me/apco', 'phone/x')).not.toBeNull()
    expect(await getWorkspace('me/apco', 'main')).not.toBeNull()
  })

  test('지워진 브랜치를 폰에서 지우지 못해도 알리지 않고 이어 간다', async () => {
    for (const branch of ['dev', 'main']) await usedPhone({ branch })
    gh.moveBranch('me/apco', 'dev', null)
    openApp()
    await search()
    const broken = vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(() => {
      throw new DOMException('실패', 'UnknownError')
    })
    await tap('브랜치 목록')
    await screen.findByRole('button', { name: 'phone/x' })
    await waitFor(() => expect(broken).toHaveBeenCalled())
    await settle()
    expect(rows()).toEqual(['main', 'phone/x'])
    expect(alerts()).toEqual([])
  })

  test('빈 레포', async () => {
    await picker()
    await tap('me/empty')
    await screen.findByText('아직 커밋이 없는 레포예요')
    expect(rows()).toHaveLength(3)
  })

  test('누른 레포는 답이 올 때까지 눌린 채다. 다른 줄을 누르면 표시가 옮겨 가고, 실패하면 풀린다', async () => {
    await picker()
    const slow = deferred<string[]>()
    const slower = deferred<string[]>()
    vi.spyOn(gh, 'listBranches').mockReturnValueOnce(slow.promise).mockReturnValueOnce(slower.promise)
    await tap('me/apco')
    expect(busyRows()).toEqual(['me/apco'])
    await tap('me/solo')
    expect(busyRows()).toEqual(['me/solo'])
    slower.reject(new NetworkError())
    await screen.findByText('인터넷에 연결할 수 없어요')
    expect(busyRows()).toEqual([])
  })

  test('누른 브랜치도 답이 올 때까지 눌린 채고, 실패하면 풀린다', async () => {
    await picker()
    await tap('me/apco')
    await screen.findByRole('button', { name: 'dev' })
    expect(busyRows()).toEqual([])
    const slow = deferred<never>()
    vi.spyOn(gh, 'loadTree').mockReturnValueOnce(slow.promise)
    await tap('dev')
    expect(busyRows()).toEqual(['dev'])
    screen.getByText('불러오는 중이에요')
    slow.reject(new NetworkError())
    await screen.findByText('인터넷에 연결할 수 없어요')
    expect(busyRows()).toEqual([])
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
    await goToRepos()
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
    await goToRepos()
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
    await goToRepos()
    await screen.findByText('인터넷에 연결할 수 없어요')
    expect(screen.getByRole('button', { name: '로그아웃' })).toBeTruthy()
    gh.failWith(null)
    await tap('다시 시도')
    await screen.findByRole('button', { name: 'me/apco' })
  })

  test('파일 목록에서 올라와 브랜치를 기다리는 동안에는 빈 목록이 없다', async () => {
    await usedPhone()
    openApp()
    await search()
    const slow = deferred<string[]>()
    vi.spyOn(gh, 'listBranches').mockReturnValue(slow.promise)
    await tap('브랜치 목록')
    await screen.findByText('불러오는 중이에요')
    expect(screen.queryByRole('list')).toBeNull()
    slow.resolve(['main', 'dev'])
    await screen.findByRole('button', { name: 'dev' })
    expect(screen.getByRole('list')).toBeTruthy()
  })

  test('파일 목록에서 올라와 브랜치를 받지 못해도, 다시 시도하거나 레포로 갈 수 있다', async () => {
    await usedPhone()
    openApp()
    await search()
    gh.failWith(new NetworkError())
    await tap('브랜치 목록')
    await screen.findByText('인터넷에 연결할 수 없어요')
    expect(screen.getByRole('heading', { name: 'me/apco' })).toBeTruthy()
    gh.failWith(null)
    await tap('다시 시도')
    await screen.findByRole('button', { name: 'dev' })
    expect(alerts()).toEqual([])
    await tap('레포 목록')
    await screen.findByRole('button', { name: 'me/solo' })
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

describe('아무것도 고르지 않고 편집으로 돌아가기', () => {
  /** A.java를 고치다 레포를 바꾸러 간다 */
  async function leaveEditing({ offline = false } = {}) {
    const view = await openFile(A, 'class A {}\n')
    type(view, '// 고침')
    if (offline) gh.failWith(new NetworkError())
    await tap('파일 목록')
    await goToRepos()
    return view
  }

  test('편집기는 되돌리기 기록까지 그대로고, 이어서 쓴 글도 저장된다. 인터넷이 없어도 된다', async () => {
    await usedPhone()
    openApp()
    const view = await leaveEditing({ offline: true })
    await screen.findByText('인터넷에 연결할 수 없어요')
    await tap('편집으로 돌아가기')
    expect(await editorWith('class A {}\n// 고침')).toBe(view)
    expect(listIsOpen()).toBe(false)
    expect(alerts()).toEqual([])
    undo(view)
    expect(view.state.sliceDoc()).toBe('class A {}\n')
    type(view, '// 다시 고침')
    leavePage()
    await expectSaved('class A {}\n// 다시 고침')
  })

  test('브랜치를 여는 중에 돌아가면, 늦게 와도 하던 편집을 바꿔치지 않는다', async () => {
    await usedPhone()
    openApp()
    const view = await leaveEditing()
    const { loadTree } = gh
    const slow = deferred<void>()
    vi.spyOn(gh, 'loadTree').mockImplementationOnce(async (...args) => {
      await slow.promise
      return loadTree(...args)
    })
    await tap('me/apco')
    await tap('dev')
    await tap('편집으로 돌아가기')
    type(view, ', 이어서')
    slow.resolve()
    await settle()
    expect(await editorWith('class A {}\n// 고침, 이어서')).toBe(view)
    leavePage()
    await expectSaved('class A {}\n// 고침, 이어서')
    expect((await getLastWorkspace())?.branch).toBe('main')
  })

  test.each([
    ['다른 레포를', ['me/solo'], ['README.md']],
    ['쓰던 브랜치를 다시', ['me/apco', /main$/], ['●A.java…/example/apco', 'build.gradle', 'gradlew', 'B.java…/example/apco']],
  ])('%s 고르면 새로 연다. 열려 있던 파일은 따라오지 않고, 뒤로 가기는 온 길만 되짚는다', async (_, choices, shown) => {
    await usedPhone()
    await comeFromAnotherPage()
    openApp()
    await leaveEditing()
    for (const choice of choices) await tap(choice)
    await waitFor(() => expect(rows()).toEqual(shown))
    expect(screen.queryByRole('button', { name: '편집으로 돌아가기' })).toBeNull()
    expect(document.querySelectorAll('.cm-editor')).toHaveLength(0)
    for (const _ of choices) expect(await pressBack()).toBe(false)
    await screen.findByRole('heading', { name: '레포 고르기' })
    expect(await pressBack()).toBe(true)
  })

  test('토큰이 만료돼 연결 화면으로 넘어가도 하던 편집으로 돌아간다', async () => {
    await usedPhone()
    await comeFromAnotherPage()
    openApp()
    const view = await leaveEditing()
    gh.failWith(new AuthError())
    await tap('me/apco')
    await screen.findByText(BAD_TOKEN)
    await tap('편집으로 돌아가기')
    expect(await editorWith('class A {}\n// 고침')).toBe(view)
    expect(screen.queryByRole('heading', { name: '레포 고르기' })).toBeNull()
    expect(await pressBack()).toBe(false)
    expect(listIsOpen()).toBe(true)
  })

  test('새 토큰을 받고 레포를 다시 고르다가도 돌아갈 수 있다', async () => {
    await usedPhone()
    openApp()
    const view = await leaveEditing()
    gh.failWith(new AuthError())
    await tap('me/apco')
    gh.failWith(null)
    await connect('github_pat_new')
    await screen.findByRole('button', { name: 'me/apco' })
    await tap('편집으로 돌아가기')
    expect(await editorWith('class A {}\n// 고침')).toBe(view)
  })

  test.each([
    ['처음 고를 때', () => connect()],
    [
      '로그아웃하고 다시 연결했을 때',
      async () => {
        await connect()
        await tap('me/solo')
        await goToRepos()
        await tap('로그아웃')
        await connect()
      },
    ],
  ])('돌아갈 편집이 없으면 버튼도 없다: %s', async (_, arrive) => {
    openApp()
    await arrive()
    await screen.findByRole('button', { name: 'me/apco' })
    expect(screen.queryByRole('button', { name: '편집으로 돌아가기' })).toBeNull()
  })
})
