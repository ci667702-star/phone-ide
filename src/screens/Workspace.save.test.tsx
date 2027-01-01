import { screen, waitFor } from '@testing-library/react'
import { AuthError, type FileResult } from '../github/client'
import { getLastWorkspace, listDrafts, putDraft } from '../store/db'
import { openWorkspace } from '../store/workspace'
import {
  A,
  alerts,
  BAD_TOKEN,
  breakStorage,
  connect,
  deferred,
  editorWith,
  expectSaved,
  gh,
  leavePage,
  listIsOpen,
  NOT_SAVED,
  openApp,
  openFile,
  pressBack,
  tap,
  type,
  usedPhone,
  user,
} from '../test-app'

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
    ['다른 브랜치', () => tap('브랜치 목록')],
    ['폰의 뒤로 가기', pressBack],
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
    // 위 화면으로 가면 편집기는 뒤에 숨어 있다
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'A.java' })).toBeNull())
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
