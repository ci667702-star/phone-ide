import { screen } from '@testing-library/react'
import { openDB } from 'idb'
import { ApiError, AuthError, NetworkError, type Repo } from '../github/client'
import { clearToken, getToken } from '../store/db'
import {
  A,
  alerts,
  BAD_TOKEN,
  breakStorage,
  comeFromAnotherPage,
  connect,
  deferred,
  type Deferred,
  editorWith,
  expectSaved,
  gh,
  listIsOpen,
  openApp,
  openFile,
  pressBack,
  search,
  settle,
  tap,
  TOKEN,
  tokenField,
  type,
  usedPhone,
} from '../test-app'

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

  test('로그아웃하는 사이에 누른 ✕는 하지 않는다', async () => {
    await usedPhone()
    openApp()
    await openFile(A, 'class A {}\n')
    await tap('파일 목록')
    await tap('레포 바꾸기')
    await screen.findByRole('button', { name: 'me/solo' })
    const letGo = await holdToken()
    await tap('로그아웃')
    await tap('닫기')
    await settle()
    expect(screen.queryByRole('textbox', { name: '코드 편집기' })).toBeNull()
    letGo()
    await tokenField()
  })

  test('로그아웃하는 사이의 뒤로 가기는 화면을 닫고, 로그아웃은 끝까지 한다. 다시 연결하면 레포를 고른다', async () => {
    await comeFromAnotherPage()
    await usedPhone()
    openApp()
    await openFile(A, 'class A {}\n')
    await tap('파일 목록')
    await tap('레포 바꾸기')
    await screen.findByRole('button', { name: 'me/solo' })
    const letGo = await holdToken()
    await tap('로그아웃')
    expect(await pressBack()).toBe(false)
    expect(screen.queryByRole('heading', { name: '레포 고르기' })).toBeNull()
    await editorWith('class A {}\n')

    letGo()
    await tokenField()
    expect(await getToken()).toBeNull()
    await connect()
    await screen.findByRole('heading', { name: '레포 고르기' })
    await screen.findByRole('button', { name: 'me/apco' })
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
    // 쓰던 작업 공간은 로그아웃이 끝날 때까지 뒤에 숨어 있다
    expect(screen.queryByRole('searchbox', { name: '파일 이름이나 경로 검색' })).toBeNull()
    letGo()

    // 떠난 화면이 뒤에서 바뀌지 않아, 다시 연결하면 하던 대로 레포를 고른다
    await connect()
    await screen.findByRole('heading', { name: '레포 고르기' })
    expect(listIsOpen()).toBe(false)
  })
})

describe('편집으로 돌아가기', () => {
  test.each([
    ['처음 연결할 때', () => openApp()],
    [
      '열기도 전에 토큰이 만료됐을 때',
      async () => {
        await usedPhone()
        gh.failWith(new AuthError())
        openApp()
      },
    ],
    [
      '로그아웃했을 때',
      async () => {
        await usedPhone()
        openApp()
        await openFile(A, 'class A {}\n')
        await tap('파일 목록')
        await tap('레포 바꾸기')
        await tap('로그아웃')
      },
    ],
  ])('돌아갈 편집이 없으면 버튼도 없고, 뒤로 가기는 앱을 나간다: %s', async (_, arrive) => {
    await comeFromAnotherPage()
    await arrive()
    await tokenField()
    expect(screen.queryByRole('button', { name: '편집으로 돌아가기' })).toBeNull()
    expect(await pressBack()).toBe(true)
  })

  test.each([
    ['맞다고', (slow: Deferred<Repo[]>) => slow.resolve([{ fullName: 'me/apco', defaultBranch: 'main', private: true }])],
    ['틀렸다고', (slow: Deferred<Repo[]>) => slow.reject(new AuthError())],
  ])('토큰을 확인하는 사이에 돌아가면, 늦게 %s 나와도 아무것도 바꾸지 않는다', async (_, finish) => {
    await usedPhone()
    openApp()
    const view = await openFile(A, 'class A {}\n')
    gh.failWith(new AuthError())
    await tap('파일 목록')
    await tap('레포 바꾸기')
    gh.failWith(null)
    const slow = deferred<Repo[]>()
    vi.spyOn(gh, 'listRepos').mockReturnValueOnce(slow.promise)
    await connect('github_pat_new')
    await screen.findByText('확인하는 중이에요')
    await tap('편집으로 돌아가기')
    type(view, '// 이어서')
    finish(slow)
    await settle()
    expect(await editorWith('class A {}\n// 이어서')).toBe(view)
    expect(await getToken()).toBe(TOKEN)
  })
})
