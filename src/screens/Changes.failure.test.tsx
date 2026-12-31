// 커밋을 거절당했거나, 올라갔는지 모르는 채로 끝났을 때
import { screen, waitFor } from '@testing-library/react'
import { ApiError, AuthError, NetworkError } from '../github/client'
import { listDrafts, putDraft } from '../store/db'
import {
  A,
  alerts,
  B,
  BAD_NAME,
  BAD_TOKEN,
  button,
  change,
  changedNames,
  changesScreen,
  closeChanges,
  commitButton,
  committedTo,
  CONFLICT,
  editedA,
  editedB,
  editorWith,
  files,
  fill,
  findButton,
  gh,
  intercept,
  leavePage,
  MAYBE_LANDED,
  message,
  NAME_REFUSED,
  NAME_TAKEN,
  newBranch,
  onGitHub,
  openChanges,
  readyToCommit,
  REJECTED,
  request,
  sent,
  settle,
  stopIntercepting,
  tap,
  text,
  toCurrent,
  toNew,
  type,
  UNCONFIRMED,
  user,
} from './test-changes'
import { isBranchName } from './useCommit'

describe('커밋', () => {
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
      const view = await readyToCommit()
      await fill(newBranch(), '  phone/old ')
      await user.click(commitButton())
      await screen.findByText(NAME_TAKEN)
      expect(request).not.toHaveBeenCalled()

      await fill(newBranch(), '  phone/new ')
      await user.click(commitButton())
      await committedTo('phone/new')
      expect(await gh.listBranches('me/apco')).toContain('phone/new')
      // 이름을 적느라 고른 새 브랜치는 이 커밋으로 끝났다. 이어서 고친 것은 같은 브랜치에 올린다
      type(view, '// 하나 더')
      leavePage()
      await findButton('커밋하기')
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
