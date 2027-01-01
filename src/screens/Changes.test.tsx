// 변경 화면 열기, 바뀐 줄, 되돌리기
import { screen, waitFor } from '@testing-library/react'
import { listDrafts } from '../store/db'
import {
  A,
  alerts,
  B,
  button,
  change,
  changedNames,
  changes,
  changesScreen,
  closeChanges,
  commitButton,
  diffOf,
  discard,
  editedA,
  editedB,
  editorWith,
  files,
  fill,
  findButton,
  gh,
  leavePage,
  listIsOpen,
  message,
  NOT_SAVED,
  openApp,
  openChanges,
  pressBack,
  settle,
  stallDrafts,
  type StoredDraft,
  tap,
  type,
  user,
  whileReading,
} from './test-changes'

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

  test('목록에 남은 읽지 못했다는 알림은, 변경 화면을 열면서 다시 읽으면 사라진다', async () => {
    await openApp({ open: A, drafts: [editedA] })
    const view = await editorWith(editedA.text)
    await findButton('변경 1')
    const broken = vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(() => {
      throw new DOMException('실패', 'UnknownError')
    })
    type(view, '// 하나 더')
    leavePage()
    await tap('파일 목록')
    await screen.findByText('문제가 생겼어요')

    broken.mockRestore()
    await openChanges()
    await closeChanges()
    expect(listIsOpen()).toBe(true)
    expect(alerts()).toEqual([])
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

  test('꺾인 줄은 편집기처럼 제 줄의 들여쓰기 아래에 이어진다. 맨 앞의 +나 -가 한 칸을 더 쓴다', async () => {
    const lines = ['int a;', '    int b;', `${' '.repeat(24)}int c;`, '\tint d;', '    int e;\t// 탭']
    await openApp({ drafts: [{ path: 'New.java', baseText: null, text: lines.join('\n') + '\n' }] })
    await openChanges()
    const cells = changesScreen()!.querySelectorAll<HTMLElement>('.diff td:last-child')
    expect(Array.from(cells, (cell) => [cell.textContent, cell.style.getPropertyValue('--hang')])).toEqual([
      ['+int a;', '3'],
      ['+    int b;', '7'],
      [`+${' '.repeat(24)}int c;`, '19'],
      ['+\tint d;', '0'],
      ['+    int e;\t// 탭', '0'],
    ])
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
    expect(await listDrafts('me/apco', 'main')).toMatchObject([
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
    // 열린 파일이 없으니 돌아갈 편집기가 없다
    expect(button('편집으로 돌아가기')).toBeNull()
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

  test('되돌리는 동안에는 폰의 뒤로 가기로도 목록에서 위로 가지 않는다. 같은 브랜치를 다시 열면 버린 글이 보인다', async () => {
    await openApp({ open: A, drafts: [editedA, editedB] })
    await editorWith(editedA.text)
    await openChanges()
    const release = await stallDrafts()
    await discard('B.java')
    await pressBack()
    await pressBack()
    expect(listIsOpen()).toBe(true)
    await pressBack()
    expect(screen.queryByText('브랜치를 골라 주세요')).toBeNull()

    release()
    await findButton('변경 1')
    await pressBack()
    await screen.findByText('브랜치를 골라 주세요')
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
