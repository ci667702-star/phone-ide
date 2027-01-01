// 편집기 → 파일 목록 → 브랜치 → 레포. 화면의 ←와 폰의 뒤로 가기는 같은 길을 한 단계씩 되짚는다
import { screen, waitFor } from '@testing-library/react'
import { AuthError, NetworkError } from './github/client'
import {
  A,
  alerts,
  B,
  breakStorage,
  comeFromAnotherPage,
  connect,
  deferred,
  editorWith,
  expectSaved,
  gh,
  listIsOpen,
  NOT_SAVED,
  openApp,
  openFile,
  pressBack,
  rows,
  search,
  settle,
  tap,
  type,
  usedPhone,
} from './test-app'

const REPOS = ['me/apco', 'me/solo', 'me/empty']
const BRANCHES = ['main', 'dev', 'phone/x']

/** 맨 위에 보이는 화면 */
function shown(): string {
  if (screen.queryByRole('heading', { name: '깃허브에 연결' })) return '연결'
  if (screen.queryByRole('button', { name: '로그아웃' })) return '레포'
  if (screen.queryByText('브랜치를 골라 주세요')) return '브랜치'
  if (screen.queryByRole('region', { name: '변경' })) return '변경'
  return listIsOpen() ? '파일 목록' : '편집기'
}

/** 다른 페이지에서 앱으로 와서, 지난번에 열어 둔 A.java를 보고 있다 */
async function readA() {
  await usedPhone({ openFile: A })
  await comeFromAnotherPage()
  openApp()
  return editorWith('class A {}\n')
}

const see = (name: string) => waitFor(() => expect(shown()).toBe(name))
const seeRows = (names: string[]) => waitFor(() => expect(rows()).toEqual(names))

/** 뒤로 가기를 누를 때마다 차례로 이 화면들이 나온다 */
async function backTo(...screens: string[]) {
  for (const name of screens) {
    expect(await pressBack()).toBe(false)
    await see(name)
  }
}

describe('폰의 뒤로 가기', () => {
  test('한 단계씩 앞 화면으로 가고, 레포에서 앱을 나간다', async () => {
    await readA()
    await backTo('파일 목록', '브랜치')
    await seeRows(BRANCHES)
    await backTo('레포')
    await seeRows(REPOS)
    expect(await pressBack()).toBe(true)
  })

  test('되짚는 동안 히스토리 항목을 새로 쌓지 않는다. 누르지 않고 쌓으면 크롬의 다음 뒤로 가기가 앱을 나간다', async () => {
    await readA()
    const push = vi.spyOn(history, 'pushState')
    await backTo('파일 목록', '브랜치', '레포')
    expect(push).not.toHaveBeenCalled()
  })

  test('처음 연결한 폰에서도 온 길을 되짚는다', async () => {
    await comeFromAnotherPage()
    openApp()
    await connect()
    await tap('me/apco')
    await tap('dev')
    await search()
    await backTo('브랜치')
    await seeRows(BRANCHES)
    await backTo('레포')
    await seeRows(REPOS)
    expect(await pressBack()).toBe(true)
  })

  test('브랜치를 고르기 전에도 앱을 나가지 않고 레포로 간다', async () => {
    await comeFromAnotherPage()
    openApp()
    await connect()
    await tap('me/apco')
    await screen.findByRole('button', { name: 'dev' })
    await backTo('레포')
    expect(await pressBack()).toBe(true)
  })

  test('브랜치가 하나인 레포는 열 때처럼 브랜치 화면을 거치지 않는다', async () => {
    await comeFromAnotherPage()
    openApp()
    await connect()
    await tap('me/solo')
    await search()
    await backTo('레포')
    await seeRows(REPOS)
    expect(await pressBack()).toBe(true)
  })

  test.each([0, 2, 5, 10, 20, 40])('빨리 두 번 누르면 두 단계를 간다. 둘째는 %ims 뒤에 누른다', async (later) => {
    await readA()
    await tap('파일 목록')
    await settle()
    window.addEventListener('popstate', () => void setTimeout(() => history.back(), later), { once: true })
    history.back()
    await see('레포')
    expect(await pressBack()).toBe(true)
  })

  test('둘째 누르기가 브랜치 화면이 그려지기 전에 닿아도 두 단계를 간다', async () => {
    await readA()
    await tap('파일 목록')
    await settle()
    // jsdom은 둘 다 지금 자리에서 센다. popstate 두 번이 React가 그릴 틈 없이 이어서 온다
    history.go(-1)
    history.go(-2)
    await settle()
    await see('레포')
    expect(await pressBack()).toBe(true)
  })

  test('히스토리 목록에서 두 단계 앞을 골라도 된다', async () => {
    await readA()
    await settle()
    history.go(-2)
    await see('브랜치')
    await backTo('레포')
    expect(await pressBack()).toBe(true)
  })

  test('파일을 고르면 다시 그 파일에서 시작한다', async () => {
    await readA()
    await backTo('파일 목록')
    await openFile(B, 'class B {}\n')
    await backTo('파일 목록', '브랜치', '레포')
    expect(await pressBack()).toBe(true)
  })

  test('친 글은 저장하고 떠난다. 그 브랜치에 ●가 붙는다', async () => {
    const view = await readA()
    type(view, '// 고침')
    await backTo('파일 목록', '브랜치')
    await expectSaved('class A {}\n// 고침')
    await seeRows(['●main', 'dev', 'phone/x'])
  })

  test('저장하지 못한 글이 있으면 떠나지 않고 편집기를 보여준다', async () => {
    const view = await readA()
    breakStorage()
    type(view, '// 여기에만 있다')
    await backTo('파일 목록', '편집기')
    expect(await editorWith('class A {}\n// 여기에만 있다')).toBe(view)
    expect(alerts()).toEqual([`${NOT_SAVED}다시 시도`])
    await backTo('파일 목록')
  })

  test('연결 화면만 닫고, 하던 곳에서 이어서 되짚는다. 항목을 새로 쌓지 않는다', async () => {
    const view = await readA()
    await tap('파일 목록')
    gh.failWith(new AuthError())
    await tap(/B\.java/)
    await see('연결')
    const push = vi.spyOn(history, 'pushState')
    await backTo('편집기')
    expect(await editorWith('class A {}\n')).toBe(view)
    await backTo('파일 목록')
    expect(push).not.toHaveBeenCalled()
  })
})

describe('화면의 ←', () => {
  test('폰의 뒤로 가기와 같은 곳으로 가고, 지나온 화면을 히스토리에 남기지 않는다', async () => {
    await readA()
    for (const [button, name] of [
      ['파일 목록', '파일 목록'],
      ['브랜치 목록', '브랜치'],
      ['레포 목록', '레포'],
    ]) {
      expect((await screen.findByRole('button', { name: button })).textContent).toBe('←')
      await tap(button)
      await see(name)
    }
    await seeRows(REPOS)
    // 더 올라갈 곳이 없다
    expect(screen.getAllByRole('button').map((button) => button.textContent)).not.toContain('←')
    expect(await pressBack()).toBe(true)
  })
})

describe('편집으로 돌아가기', () => {
  test.each([
    ['파일 목록', ['파일 목록']],
    ['브랜치', ['파일 목록', '브랜치 목록']],
    ['레포', ['파일 목록', '브랜치 목록', '레포 목록']],
  ])('%s에서 하던 편집기로 바로 간다. 인터넷이 없어도 된다', async (from, way) => {
    const view = await readA()
    type(view, '// 고침')
    gh.failWith(new NetworkError())
    for (const button of way) await tap(button)
    await see(from)
    await tap('편집으로 돌아가기')
    await see('편집기')
    expect(await editorWith('class A {}\n// 고침')).toBe(view)
    expect(view.dom.closest('[inert], [hidden]')).toBeNull()
    expect(alerts()).toEqual([])
    await backTo('파일 목록', '브랜치', '레포')
    expect(await pressBack()).toBe(true)
  })

  test('열린 파일이 없었으면 파일 목록으로 간다. 거기에는 돌아갈 편집기가 없다', async () => {
    await usedPhone()
    openApp()
    await search()
    expect(screen.queryByRole('button', { name: '편집으로 돌아가기' })).toBeNull()
    await tap('브랜치 목록')
    await tap('편집으로 돌아가기')
    await see('파일 목록')
    expect(screen.queryByRole('button', { name: '편집으로 돌아가기' })).toBeNull()
  })
})

// 멈춘 탭은 다시 저장하지 못하므로 마지막에 둔다
test('다른 탭에 밀려 멈췄으면 바로 나간다. 보이지 않는 화면을 하나씩 닫지 않는다', async () => {
  const taken = deferred<void>()
  const locks = {
    async request(_name: string, _options: LockOptions, grant: () => unknown) {
      await null
      void grant()
      return taken.promise
    },
  }
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks })
  onTestFinished(() => void Reflect.deleteProperty(navigator, 'locks'))
  await readA()
  taken.reject(new DOMException('뺏겼다', 'AbortError'))
  await screen.findByText('다른 탭에서 열어서 여기서는 멈췄어요')
  expect(await pressBack()).toBe(true)
})
