import { screen, waitFor } from '@testing-library/react'
import { NetworkError } from '../github/client'
import { listDrafts, putDraft, setToken } from '../store/db'
import {
  A,
  alerts,
  B,
  breakStorage,
  comeFromAnotherPage,
  editorWith,
  expectSaved,
  files,
  gh,
  leavePage,
  listIsOpen,
  NOT_SAVED,
  openApp,
  openFile,
  pressBack,
  rows,
  search,
  settle,
  tap,
  TOKEN,
  type,
  unsynced,
  usedPhone,
  user,
} from '../test-app'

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

  test('폰의 뒤로 가기는 목록만 닫는다. 목록이 없으면 앱을 나간다', async () => {
    await usedPhone()
    await comeFromAnotherPage()
    openApp()
    const view = await openFile(A, 'class A {}\n')
    await tap('파일 목록')
    expect(await pressBack()).toBe(false)
    expect(listIsOpen()).toBe(false)
    expect(await editorWith('class A {}\n')).toBe(view)
    expect(await pressBack()).toBe(true)
  })

  test.each([
    ['✕로', () => tap('닫기')],
    ['파일을 골라', () => tap(/B\.java/)],
  ])('%s 닫은 목록은 뒤로 가기에 남지 않는다', async (_, close) => {
    await usedPhone()
    await comeFromAnotherPage()
    openApp()
    await openFile(A, 'class A {}\n')
    await tap('파일 목록')
    expect(history.state).not.toBeNull()
    await close()
    await waitFor(() => expect(listIsOpen()).toBe(false))
    expect(await pressBack()).toBe(true)
  })

  test('열린 파일이 없으면 목록 뒤에 보여줄 것이 없어, 뒤로 가기는 앱을 나간다', async () => {
    await usedPhone()
    await comeFromAnotherPage()
    openApp()
    await search()
    expect(await pressBack()).toBe(true)
    expect(listIsOpen()).toBe(true)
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
      expect(await listDrafts('me/apco', 'main')).toMatchObject([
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
