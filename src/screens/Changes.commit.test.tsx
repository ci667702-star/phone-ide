// 변경 화면에서 커밋하기
import { undo } from '@codemirror/commands'
import { act, screen, waitFor } from '@testing-library/react'
import { NetworkError } from '../github/client'
import { getLastWorkspace, listDrafts } from '../store/db'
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
  comeFromAnotherPage,
  commitButton,
  committedTo,
  diffOf,
  discard,
  editedA,
  editedB,
  editorWith,
  files,
  fill,
  findButton,
  gh,
  hold,
  intercept,
  leavePage,
  listIsOpen,
  message,
  newBranch,
  NOT_SAVED,
  onGitHub,
  openApp,
  openChanges,
  pressBack,
  readyToCommit,
  REJECTED,
  request,
  restartApp,
  sent,
  settle,
  stallDrafts,
  tap,
  text,
  toCurrent,
  toNew,
  type,
  UNCONFIRMED,
  usedPhone,
  user,
  whileReading,
} from './test-changes'

/** 보낼 것이 없으면 적거나 고를 것도 없다 */
function expectNoFields() {
  expect(changes().queryAllByRole('textbox')).toEqual([])
  expect(changes().queryByRole('radiogroup')).toBeNull()
  expect(button('커밋하기')).toBeNull()
}

describe('커밋', () => {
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

  test('커밋이 끝나면 결과만 남긴다. 이어서 고치면 빈 칸이 돌아오고 같은 브랜치로 잡혀 있다', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 30, 14, 5) })
    const view = await readyToCommit()
    await user.click(commitButton())
    await committedTo('phone/20261230-1405')
    await screen.findByText('고친 파일이 없어요')
    expectNoFields()
    expect(button('PR 만들기')).not.toBeNull()

    // 커밋한 파일의 ●는 사라지고 목록은 새 브랜치를 보여준다
    await closeChanges()
    expect(button(/^변경/)).toBeNull()
    expect(screen.queryByRole('img', { name: '커밋 안 됨' })).toBeNull()
    await tap('파일 목록')
    expect(screen.getByText('phone/20261230-1405')).toBeTruthy()
    expect((await getLastWorkspace())?.branch).toBe('phone/20261230-1405')
    await tap('편집으로 돌아가기')

    // 이어서 고치면 같은 브랜치에 쌓인다
    type(view, '// 하나 더\n')
    leavePage()
    await openChanges('변경 1')
    expect(message().value).toBe('')
    expect(commitButton().disabled).toBe(true)
    // 같은 분에 또 커밋해도 이름이 겹치지 않는다
    expect(newBranch().value).toBe('phone/20261230-1405-2')
    expect(screen.getByRole<HTMLInputElement>('radio', { name: '지금 브랜치에 바로 (phone/20261230-1405)' }).checked).toBe(true)
    await fill(message(), '하나 더')
    vi.setSystemTime(new Date(2026, 11, 30, 14, 9))
    await user.click(commitButton())
    await waitFor(() => expect(sent('PATCH git/refs/heads/phone/20261230-1405')).toHaveLength(1))
    await screen.findByText('고친 파일이 없어요')
    expect(await onGitHub('phone/20261230-1405', A)).toEqual(text(`${editedA.text}// 하나 더\n`))
    // 화면을 닫지 않고 칸이 돌아와도 이름은 새로 지은 것이다
    type(view, '// 또 하나')
    leavePage()
    await findButton('커밋하기')
    expect(newBranch().value).toBe('phone/20261230-1409')
  })

  test('커밋하기가 사라져도, 화면 낭독기는 결과를 읽고 거기서 이어 간다', async () => {
    await readyToCommit()
    await fill(newBranch(), 'feat/a')
    const release = hold('POST git/refs')
    await user.click(commitButton())
    await screen.findByText('올리는 중이에요')
    const status = changes().getByRole('status')
    release()
    await committedTo('feat/a')
    // 있던 자리의 글이 바뀌어야 읽어 준다. 새로 생긴 자리의 글은 읽지 않는 것이 많다
    expect(changes().getByRole('status')).toBe(status)
    expect(status.textContent).toBe('feat/a 브랜치에 커밋했어요')
    expect(document.activeElement).toBe(status)
  })

  test('커밋하는 사이 초점을 다른 곳에 두었으면 옮기지 않는다', async () => {
    await readyToCommit()
    await fill(newBranch(), 'feat/a')
    const release = hold('POST git/refs')
    await user.click(commitButton())
    const close = changes().getByRole('button', { name: '뒤로' })
    act(() => close.focus())
    release()
    await committedTo('feat/a')
    expect(document.activeElement).toBe(close)
  })

  test('메시지를 적는 사이 고친 파일을 다시 읽어도 칸과 커서는 그대로다', async () => {
    const view = await readyToCommit()
    const field = message()
    field.setSelectionRange(1, 1)
    type(view, '// 마지막 글자')
    leavePage()
    await waitFor(() => expect(diffOf('A.java')).toContain('2+// 마지막 글자'))
    expect(message()).toBe(field)
    expect(document.activeElement).toBe(field)
    await user.keyboard('쳐')
    expect(field.value).toBe('고쳐침')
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

  test('메시지가 비었으면 커밋 버튼이 꺼진다. 변경이 없어지면 칸도 사라지고, 다시 고치면 적던 대로 돌아온다', async () => {
    await openApp({ open: A, drafts: [editedA] })
    // 파일이 열리기 전에 변경 화면을 누르면 파일은 열리지 않는다
    await editorWith(editedA.text)
    await openChanges()
    expect(commitButton().disabled).toBe(true)
    await fill(message(), ' \n ')
    expect(commitButton().disabled).toBe(true)
    await fill(message(), '고침')
    expect(commitButton().disabled).toBe(false)
    await fill(newBranch(), 'feat/a')
    await discard('A.java')
    await screen.findByText('고친 파일이 없어요')
    expectNoFields()
    await closeChanges()

    type(await editorWith('class A {}\n'), '// 다시')
    leavePage()
    await openChanges()
    expect(message().value).toBe('고침')
    expect(newBranch().value).toBe('feat/a')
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

  test('BOM으로 시작하는 파일은 맨 앞에 글자를 쳐도, 껐다 켜도, 커밋한 바이트가 BOM 하나로 시작한다', async () => {
    gh.moveBranch('me/apco', 'main', { ...files, [A]: '\uFEFFclass A {}\n' })
    await openApp({ open: A })
    let view = await editorWith('class A {}\n')
    view.dispatch({ changes: { from: 0, insert: '// 1\n' } })
    leavePage()
    await findButton('변경 1')
    // 도로 지우면 바뀐 것이 없다
    view.dispatch({ changes: { from: 0, to: '// 1\n'.length } })
    leavePage()
    await waitFor(async () => expect(await listDrafts('me/apco', 'main')).toEqual([]))

    view.dispatch({ changes: { from: 0, insert: '// 1\n' } })
    leavePage()
    await findButton('변경 1')
    restartApp()
    view = await editorWith('// 1\nclass A {}\n')
    view.dispatch({ changes: { from: 0, insert: '// 2\n' } })
    await openChanges()
    await fill(message(), '고침')
    await fill(newBranch(), 'feat/a')
    await user.click(commitButton())
    await committedTo('feat/a')
    const { content } = sent('POST git/blobs')[0][2] as { content: string }
    expect(atob(content)).toBe('\xEF\xBB\xBF// 2\n// 1\nclass A {}\n')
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
    expectNoFields()
    // 적던 메시지는 다시 고치면 돌아온다
    type(view, '// 다시')
    leavePage()
    await waitFor(() => expect(message().value).toBe('고침'))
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

  test('올리는 동안에는 칸과 버튼이 꺼지고, 목록에서 위로 갈 수 없다', async () => {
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
    expect(button('브랜치 목록')!.disabled).toBe(true)
    release()
    await waitFor(() => expect(button('브랜치 목록')!.disabled).toBe(false))
  })

  test('올리는 동안에는 폰의 뒤로 가기로도 목록에서 위로 가지 않는다. 다 올리면 간다', async () => {
    await comeFromAnotherPage()
    await readyToCommit()
    const release = hold('POST git/refs')
    await user.click(commitButton())
    await screen.findByText('올리는 중이에요')
    expect(await pressBack()).toBe(false)
    expect(await pressBack()).toBe(false)
    expect(listIsOpen()).toBe(true)
    expect(await pressBack()).toBe(false)
    expect(button('브랜치 목록')!.disabled).toBe(true)

    release()
    await findButton('커밋 결과')
    expect(await pressBack()).toBe(false)
    await screen.findByText('브랜치를 골라 주세요')
    expect(sent('POST git/commits')).toHaveLength(1)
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

  describe('적던 메시지', () => {
    const KEPT = 'phone-ide:message'

    test('앱을 껐다 켜도 남고, 커밋하면 사라진다. 고른 브랜치는 다시 정한다', async () => {
      await openApp({ open: A, drafts: [editedA] })
      await openChanges()
      await fill(message(), '쓰다 만\n\n본문')
      await user.click(toCurrent())
      restartApp()
      await openChanges()
      expect(message().value).toBe('쓰다 만\n\n본문')
      expect(toNew().checked).toBe(true)

      await fill(newBranch(), 'feat/a')
      await user.click(commitButton())
      await committedTo('feat/a')
      expect(localStorage.getItem(KEPT)).toBeNull()
      restartApp()
      type(await editorWith(editedA.text), '// 하나 더')
      leavePage()
      await openChanges()
      expect(message().value).toBe('')
    })

    test('지운 메시지는 되살아나지 않는다', async () => {
      await openApp({ drafts: [editedA] })
      await openChanges()
      await fill(message(), '쓰다 만')
      await user.clear(message())
      restartApp()
      await openChanges()
      expect(message().value).toBe('')
    })

    test('커밋이 실패하면 남는다', async () => {
      await readyToCommit()
      gh.failWith(new NetworkError())
      await user.click(commitButton())
      await screen.findByText(UNCONFIRMED)
      gh.failWith(null)
      restartApp()
      await openChanges()
      expect(message().value).toBe('고침')
    })

    test('다른 레포에서는 보이지 않는다. 돌아오면 그대로 있다', async () => {
      await openApp({ open: A, drafts: [editedA] })
      await editorWith(editedA.text)
      await openChanges()
      await fill(message(), 'apco에 쓰다 만')
      await closeChanges()
      for (const [repo, shown] of [
        ['me/solo', ''],
        ['me/apco', 'apco에 쓰다 만'],
      ]) {
        await tap('파일 목록')
        await tap('브랜치 목록')
        // me/solo는 브랜치가 하나라 저절로 레포까지 올라간다
        if (repo === 'me/solo') await tap('레포 목록')
        await tap(repo)
        if (repo === 'me/apco') await tap(/main$/)
        await tap(/A\.java/)
        type(await editorWith(repo === 'me/solo' ? 'class A {}\n' : editedA.text), '// 고침')
        leavePage()
        await openChanges()
        expect(message().value).toBe(shown)
        await closeChanges()
      }
    })

    test('폰에 적지 못해도 커밋할 수 있다', async () => {
      await usedPhone({ open: A, drafts: [editedA] })
      const denied = () => {
        throw new DOMException('막힘', 'SecurityError')
      }
      for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
        vi.spyOn(Storage.prototype, method).mockImplementation(denied)
      }
      restartApp()
      await openChanges()
      await fill(message(), '고침')
      await fill(newBranch(), 'feat/a')
      await user.click(commitButton())
      await committedTo('feat/a')
      expect(sent('POST git/commits')[0][2]).toMatchObject({ message: '고침' })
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

  test('쓰다 만 브랜치가 깃허브에서 지워졌어도, 남은 글을 찾아 새 브랜치에 커밋한다', async () => {
    await openApp({ branch: 'phone/x', open: A })
    type(await editorWith('class A {}\n'), '// 쓰다 만 글\n')
    await tap('파일 목록')
    await tap('브랜치 목록')
    await tap('main')
    await findButton('브랜치 목록')
    expect(button(/^변경/)).toBeNull()

    // 그사이 PR이 합쳐지고 브랜치가 지워졌다
    gh.moveBranch('me/apco', 'phone/x', null)
    await tap('브랜치 목록')
    const loadTree = vi.spyOn(gh, 'loadTree')
    await tap(/phone\/x$/)
    await openChanges('변경 1')
    expect(loadTree).not.toHaveBeenCalled()
    expect(diffOf('A.java')).toEqual(['1 class A {}', '2+// 쓰다 만 글'])

    // 지금 브랜치는 없으니 거절당하고, 새 브랜치에 올린다
    await fill(message(), '고침')
    await user.click(commitButton())
    await screen.findByText(REJECTED)
    const branch = newBranch().value
    await user.click(commitButton())
    await committedTo(branch)
    expect(await onGitHub(branch, A)).toEqual(text('class A {}\n// 쓰다 만 글\n'))
    expect(await listDrafts('me/apco', 'phone/x')).toEqual([])
  })
})
