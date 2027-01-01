// 커밋을 거절당했거나, 올라갔는지 모르는 채로 끝났을 때
import type { EditorView } from '@codemirror/view'
import { screen, waitFor } from '@testing-library/react'
import { ApiError, AuthError, NetworkError } from '../github/client'
import { getLastWorkspace, getSent, getWorkspace, listDrafts, putDraft } from '../store/db'
import {
  A,
  alerts,
  B,
  BAD_NAME,
  BAD_TOKEN,
  breakStorage,
  button,
  change,
  changedNames,
  changesScreen,
  closeChanges,
  commitButton,
  committedTo,
  CONFLICT,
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
  NAME_REFUSED,
  NAME_TAKEN,
  newBranch,
  NOT_SAVED,
  onGitHub,
  openChanges,
  readyToCommit,
  REJECTED,
  request,
  restartApp,
  sent,
  settle,
  stopIntercepting,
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
import { isBranchName } from './useCommit'

const UNSETTLED = '커밋은 올라갔는데 폰에 저장하지 못했어요. 이 화면을 닫지 마세요'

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
      intercept('POST git/refs', () => Promise.reject(new NetworkError()))
      await user.click(commitButton())
      await screen.findByText(UNCONFIRMED)
      await closeChanges()
      stopIntercepting()
      vi.setSystemTime(new Date(2026, 11, 30, 14, 30))
      await openChanges()
      expect(newBranch().value).toBe('phone/20261230-1405')
      await tap('다시 시도')
      await committedTo('phone/20261230-1405')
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
      await screen.findByText(UNSETTLED)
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

describe('답을 받지 못한 커밋', () => {
  const CHECKING = '지난 커밋이 올라갔는지 확인하는 중이에요'
  /** 새 브랜치를 만들거나 지금 브랜치를 옮기는 마지막 요청 */
  const lastStep = (branch: string) => (branch === 'main' ? 'PATCH git/refs/heads/main' : 'POST git/refs')

  /** 이 브랜치로 보내고 커밋하기를 누를 준비를 한다. main은 지금 브랜치다 */
  async function readyFor(branch: string, drafts = [editedA]) {
    const view = await readyToCommit({ drafts })
    if (branch === 'main') await user.click(toCurrent())
    else await fill(newBranch(), branch)
    return view
  }

  /** 보낸 커밋이 이 브랜치에 올라갔지만, 답을 받지 못했다 */
  async function loseAnswer(branch = 'feat/a', drafts = [editedA]) {
    const view = await readyFor(branch, drafts)
    gh.loseNextAnswer(new NetworkError())
    await user.click(commitButton())
    await screen.findByText(UNCONFIRMED)
    return view
  }

  /** 답을 받지 못했고, 아직 올라가지도 않았다. 돌려받은 함수를 부르면 뒤늦게 올라간다 */
  async function loseRequest(branch = 'feat/a') {
    await readyFor(branch)
    let arrive!: () => Promise<unknown>
    intercept(lastStep(branch), (send) => {
      arrive = send
      return Promise.reject(new NetworkError())
    })
    await user.click(commitButton())
    await screen.findByText(UNCONFIRMED)
    stopIntercepting()
    return arrive
  }

  /** 찾은 커밋 뒤에 아직 올리지 않은 변경이 남았다 */
  const foundEarlier = (branch: string) =>
    screen.findByText(`지난 커밋은 ${branch} 브랜치에 올라가 있었어요. 지금 변경은 아직 커밋하지 않았어요`)

  /** 폰에 적힌, main에서 보내고 답을 받지 못한 커밋 */
  const recorded = async () => getSent((await getWorkspace('me/apco', 'main'))!)
  const drafts = async (branch: string) =>
    (await listDrafts('me/apco', branch)).map(({ baseText, text }) => [baseText, text])

  /** 처음 보낸 커밋이 브랜치의 지금 커밋이고, 다른 브랜치는 생기지 않았다 */
  async function expectOneCommit(branch: string) {
    const [, , body] = sent(lastStep(branch))[0]
    expect((await gh.loadTree('me/apco', branch)).headSha).toBe((body as { sha: string }).sha)
    expect(await gh.listBranches('me/apco')).toEqual(
      ['main', 'phone/x', 'dev', 'feat/a'].filter((name) => name !== 'feat/a' || branch === 'feat/a'),
    )
  }

  test.each([
    ['인터넷이 끊겼으면', new NetworkError(), UNCONFIRMED],
    ['깃허브가 탈이 났으면', new ApiError(502, 'Bad Gateway'), '깃허브 요청에 실패했어요 (502)'],
    ['받은 답을 읽지 못했으면', new ApiError(201, '깃허브 요청 실패 (201)'), '깃허브 요청에 실패했어요 (201)'],
  ])('올라간 뒤에 %s 다시 시도할 때 또 올리지 않고 정리만 한다', async (_, error, first) => {
    await readyFor('feat/a')
    gh.loseNextAnswer(error)
    await user.click(commitButton())
    await screen.findByText(first)
    await tap('다시 시도')
    await committedTo('feat/a')
    expect(alerts()).toEqual([])
    expect(button('PR 만들기')).not.toBeNull()
    expect(sent('POST git/commits')).toHaveLength(1)
    await expectOneCommit('feat/a')
    expect((await getLastWorkspace())?.branch).toBe('feat/a')
    expect(await drafts('main')).toEqual([])
  })

  test('지금 브랜치에 올라간 뒤에 끊겨도 같다', async () => {
    await loseAnswer('main')
    await tap('다시 시도')
    await committedTo('main')
    expect(sent('POST git/commits')).toHaveLength(1)
    await expectOneCommit('main')
    expect(await drafts('main')).toEqual([])
  })

  test.each(['feat/a', 'main'])('앱을 껐다 켜면, 누르지 않아도 %s에 올라간 커밋을 정리하고 결과를 보여준다', async (branch) => {
    await loseAnswer(branch)
    restartApp()
    await openChanges('커밋 결과')
    await committedTo(branch)
    expect(screen.getByText('고친 파일이 없어요')).toBeTruthy()
    expect(button('PR 만들기') !== null).toBe(branch !== 'main')
    expect(sent('POST git/commits')).toHaveLength(1)
    await expectOneCommit(branch)
    expect(await getLastWorkspace()).toMatchObject({ branch, tree: await gh.loadTree('me/apco', branch) })
    expect(await recorded()).toEqual([])
  })

  test('남이 그 위에 더 올렸어도 올라간 것이다', async () => {
    await loseAnswer()
    gh.moveBranch('me/apco', 'feat/a', { ...files, [B]: '남이 고침' })
    await tap('다시 시도')
    await committedTo('feat/a')
    expect(sent('POST git/commits')).toHaveLength(1)
    expect(await onGitHub('feat/a', B)).toEqual(text('남이 고침'))
  })

  test('남이 다른 커밋을 올렸을 뿐이면 올라간 것이 아니다. 남의 변경은 덮지 않는다', async () => {
    await loseRequest('main')
    gh.moveBranch('me/apco', 'main', { ...files, [B]: '남이 고침' })
    await tap('다시 시도')
    await screen.findByText(CONFLICT)
    expect(sent('POST git/commits')).toHaveLength(2)
    expect(await onGitHub('main', B)).toEqual(text('남이 고침'))
    expect(await drafts('main')).toEqual([['class A {}\n', editedA.text]])
  })

  test('올라가지 않았으면 앱을 껐다 켜도 아무 말을 하지 않고, 커밋하기를 누르면 같은 이름으로 새로 올린다', async () => {
    await loseRequest()
    restartApp()
    await editorWith(editedA.text)
    await settle()
    expect(button('커밋 결과')).toBeNull()
    await openChanges('변경 1')
    expect(alerts()).toEqual([])
    // 앞선 요청이 이제야 올라갈 수도 있다. 이름이 바뀌면 같은 변경이 두 브랜치에 올라간다
    expect(newBranch().value).toBe('feat/a')
    expect(toNew().checked).toBe(true)
    await user.click(commitButton())
    await committedTo('feat/a')
    expect(sent('POST git/commits')).toHaveLength(2)
    expect(await onGitHub('feat/a', A)).toEqual(text(editedA.text))
    expect(await recorded()).toEqual([])
  })

  test.each([
    ['다시 시도하면', 'feat/a', () => tap('다시 시도')],
    ['다시 시도하면', 'main', () => tap('다시 시도')],
    [
      '앱을 껐다 켜고 커밋하면',
      'feat/a',
      async () => {
        restartApp()
        await openChanges('변경 1')
        await waitFor(() => expect(commitButton().disabled).toBe(false))
        await user.click(commitButton())
      },
    ],
  ])('%s, 새로 보내는 사이에 앞선 커밋이 %s에 올라가도 하나만 남긴다', async (_, branch, commitAgain) => {
    const arrive = await loseRequest(branch)
    intercept(lastStep(branch), async (send) => {
      await arrive()
      return send()
    })
    await commitAgain()
    await committedTo(branch)
    expect(alerts()).toEqual([])
    expect(sent('POST git/commits')).toHaveLength(2)
    await expectOneCommit(branch)
    expect(await drafts('main')).toEqual([])
  })

  test.each(['feat/a', 'main'])('답이 끊겨 브라우저가 스스로 다시 보냈으면, %s에 먼저 올라간 것이 내 커밋이다', async (branch) => {
    await readyFor(branch)
    intercept(lastStep(branch), async (send) => {
      await send()
      return send()
    })
    await user.click(commitButton())
    await committedTo(branch)
    expect(alerts()).toEqual([])
    expect(sent('POST git/commits')).toHaveLength(1)
    await expectOneCommit(branch)
    expect(await drafts('main')).toEqual([])
    expect(await recorded()).toEqual([])
  })

  test('그렇게 다시 보내는 사이에 원래대로 고친 글도 변경으로 남고, 파일도 닫히지 않는다', async () => {
    const view = await readyFor('feat/a')
    let answer!: () => void
    const answered = new Promise<void>((resolve) => (answer = resolve))
    intercept('POST git/refs', async (send) => {
      await send()
      await answered
      return send()
    })
    await user.click(commitButton())
    await waitFor(() => expect(sent('POST git/refs')).toHaveLength(1))
    await closeChanges()
    rewrite(view, 'class A {}\n')
    await waitFor(async () => expect(await drafts('main')).toEqual([]))
    answer()
    await openChanges('커밋 결과')
    await committedTo('feat/a')
    expect(changedNames()).toEqual(['A.java'])
    expect(await drafts('feat/a')).toEqual([[editedA.text, 'class A {}\n']])
    await closeChanges()
    expect(await editorWith('class A {}\n')).toBe(view)
    expect(listIsOpen()).toBe(false)
  })

  test('이미 있는 브랜치라는데 내 커밋인지 확인하지 못했으면, 기록을 남기고 다음에 확인한다', async () => {
    await readyFor('feat/a')
    intercept('POST git/refs', async (send) => {
      await send()
      gh.failWith(new NetworkError())
      throw new ApiError(422, 'Reference already exists')
    })
    await user.click(commitButton())
    await screen.findByText(UNCONFIRMED)
    expect(await recorded()).toHaveLength(1)
    gh.failWith(null)
    await tap('다시 시도')
    await committedTo('feat/a')
    expect(sent('POST git/commits')).toHaveLength(1)
    await expectOneCommit('feat/a')
  })

  test.each([
    ['다시 시도하면', () => tap('다시 시도')],
    ['앱을 껐다 켜면', () => restartAndLook()],
  ])('새로 보낸 것도 답을 받지 못했으면, %s 둘 다 찾아본다', async (_, find) => {
    const arrive = await loseRequest()
    intercept('POST git/refs', () => Promise.reject(new NetworkError()))
    await tap('다시 시도')
    await waitFor(() => expect(sent('POST git/refs')).toHaveLength(2))
    await screen.findByText(UNCONFIRMED)
    await arrive()
    await find()
    await committedTo('feat/a')
    expect(sent('POST git/commits')).toHaveLength(2)
    await expectOneCommit('feat/a')
    expect(await recorded()).toEqual([])
  })

  // 다른 브랜치를 골라 두면, 앞선 요청이 뒤늦게 올라갔을 때 같은 변경이 두 브랜치에 남는다
  test('지금 브랜치에 보낸 것이 올라가지 않았으면, 앱을 껐다 켜도 지금 브랜치에 바로를 골라 둔다', async () => {
    await loseRequest('main')
    restartApp()
    await openChanges('변경 1')
    await waitFor(() => expect(commitButton().disabled).toBe(false))
    expect(toCurrent().checked).toBe(true)
  })

  test('그사이 브랜치를 새로 읽었으면, 지금 브랜치에 바로를 골라 두지 않는다', async () => {
    await loseRequest('main')
    await discard('A.java')
    await screen.findByText('고친 파일이 없어요')
    gh.moveBranch('me/apco', 'main', { ...files, [B]: '남이 고침' })
    restartApp()
    type(await editorWith('class A {}\n'), '// 새 일')
    leavePage()
    await openChanges('변경 1')
    await waitFor(() => expect(screen.queryByText(CHECKING)).toBeNull())
    expect(toNew().checked).toBe(true)
  })

  /** 보낸 A.java를 손으로 되돌리고, 다른 파일에 새 글을 쓴 뒤에 앱을 껐다 켠다. 브랜치는 그대로다 */
  async function restartAfterOtherWork(branch: string) {
    await loseRequest(branch)
    await discard('A.java')
    await screen.findByText('고친 파일이 없어요')
    await closeChanges()
    await tap('파일 목록')
    await tap(/B\.java/)
    type(await editorWith('class B {}\n'), '// 새 일\n')
    leavePage()
    await waitFor(async () => expect(await drafts('main')).toHaveLength(1))
    restartApp()
    await openChanges('변경 1')
    await waitFor(() => expect(commitButton().disabled).toBe(false))
  }

  test.each(['main', 'feat/a'])('%s에 보낸 파일에 남은 변경이 없으면, 새 일에 그 브랜치를 골라 두지 않는다', async (branch) => {
    await restartAfterOtherWork(branch)
    expect(toNew().checked).toBe(true)
    expect(newBranch().value).toMatch(/^phone\//)
  })

  test('이름을 바꿔 새로 보낸 것도 답을 받지 못했으면, 앱을 껐다 켜도 나중 이름이 남아 있다', async () => {
    await loseRequest()
    await fill(newBranch(), 'feat/b')
    intercept('POST git/refs', () => Promise.reject(new NetworkError()))
    await user.click(commitButton())
    await waitFor(() => expect(sent('POST git/refs')).toHaveLength(2))
    await screen.findByText(UNCONFIRMED)
    restartApp()
    await openChanges('변경 1')
    expect(newBranch().value).toBe('feat/b')
  })

  test.each<[string, (arrive: () => Promise<unknown>) => Promise<unknown>]>([
    [
      '새로 보낸 것을 거절당했으면',
      async (arrive) => {
        intercept('POST git/refs', async (send) => {
          await arrive()
          return send()
        })
        await tap('다시 시도')
      },
    ],
    [
      '새로 보낸 것도 답을 받지 못했으면',
      async (arrive) => {
        intercept('POST git/refs', () => Promise.reject(new NetworkError()))
        await tap('다시 시도')
        await waitFor(() => expect(sent('POST git/refs')).toHaveLength(2))
        await screen.findByText(UNCONFIRMED)
        await arrive()
        await tap('다시 시도')
      },
    ],
  ])('올라간 것이 앞선 커밋이면, 정리하지 못한 채 꺼져도 다음에 그것을 찾는다: %s', async (_, commitAgain) => {
    const arrive = await loseRequest()
    const broken = breakStorage('workspaces')
    await commitAgain(arrive)
    await screen.findByText(UNSETTLED)
    broken.mockRestore()
    restartApp()
    await openChanges('커밋 결과')
    await committedTo('feat/a')
    expect(sent('POST git/commits')).toHaveLength(2)
    await expectOneCommit('feat/a')
  })

  test('새로 보낸 것을 거절당하면, 앞선 커밋을 잊지 않고 다음에 또 찾아본다', async () => {
    const arrive = await loseRequest()
    intercept('POST git/refs', () => Promise.reject(new ApiError(403, '비밀')))
    await tap('다시 시도')
    await screen.findByText(/403/)
    await arrive()
    restartApp()
    await openChanges('커밋 결과')
    await committedTo('feat/a')
    await expectOneCommit('feat/a')
  })

  const commitAgain = () => user.click(commitButton())
  async function restartAndLook() {
    restartApp()
    // 파일이 열리기 전에 변경 화면을 누르면 파일은 열리지 않는다
    await screen.findByRole('textbox', { name: '코드 편집기' })
    await openChanges('커밋 결과')
  }

  test.each([
    ['다시 커밋하면', commitAgain],
    ['앱을 껐다 켜면', restartAndLook],
  ])('%s, 그 뒤에 더 고친 글은 새 브랜치의 변경으로 남고, 손으로 되돌린 파일은 변경으로 돌아오지 않는다', async (_, find) => {
    const view = await loseAnswer('feat/a', [{ ...editedA, id: 1 }, editedB])
    await discard('B.java')
    await waitFor(() => expect(changedNames()).toEqual(['A.java']))
    type(view, '// 더 고침')
    leavePage()
    await waitFor(async () => expect(await drafts('main')).toEqual([['class A {}\n', `${editedA.text}// 더 고침`]]))
    await waitFor(() => expect(commitButton().disabled).toBe(false))
    await find()
    await foundEarlier('feat/a')
    expect(changedNames()).toEqual(['A.java'])
    expect(await drafts('feat/a')).toEqual([[editedA.text, `${editedA.text}// 더 고침`]])
    expect(await drafts('main')).toEqual([])
    await closeChanges()
    await editorWith(`${editedA.text}// 더 고침`)
    expect(listIsOpen()).toBe(false)
  })

  /** 편집기의 글을 모두 바꾸고 저장한다 */
  function rewrite(view: EditorView, text: string) {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
    leavePage()
  }

  test.each<[branch: string, how: string, undo: (view: EditorView) => unknown, find: () => Promise<void>, next: string]>([
    ['feat/a', '되돌리기를 누르고', () => discard('A.java'), commitAgain, 'main 브랜치에 커밋했어요'],
    ['feat/a', '원래 글을 쳐 넣고', (view) => rewrite(view, 'class A {}\n'), restartAndLook, 'main 브랜치에 커밋했어요'],
    ['main', '되돌리기를 누르고', () => discard('A.java'), restartAndLook, CONFLICT],
    ['main', '원래 글을 쳐 넣고', (view) => rewrite(view, 'class A {}\n'), commitAgain, CONFLICT],
  ])('%s에 올라간 파일에 %s 새로 쓴 글은 다음 커밋에서 올라간 변경을 되돌리지 않는다', async (branch, _, undo, find, next) => {
    await undo(await loseAnswer(branch))
    await screen.findByText('고친 파일이 없어요')
    await closeChanges()
    type(await editorWith('class A {}\n'), '// 새 일\n')
    leavePage()
    await openChanges('변경 1')
    await fill(message(), '새 일')
    await find()
    await foundEarlier(branch)
    expect(changedNames()).toEqual(['A.java'])
    expect(await drafts('main')).toEqual([['class A {}\n', 'class A {}\n// 새 일\n']])
    expect(await drafts('feat/a')).toEqual([])
    expect((await getLastWorkspace())?.branch).toBe('main')

    await user.click(toCurrent())
    await user.click(commitButton())
    await screen.findByText(next)
    expect(await onGitHub(branch, A)).toEqual(text(editedA.text))
  })

  /** 답을 받지 못한 커밋의 A.java를 손으로 되돌리고 앱을 다시 켠다. 돌려받은 release를 부르면 확인이 끝난다 */
  async function checkAfterUndo() {
    await loseAnswer()
    await discard('A.java')
    await screen.findByText('고친 파일이 없어요')
    const release = hold('GET git/ref/heads/feat/a')
    restartApp()
    const view = await editorWith('class A {}\n')
    // 편집기가 나와도 켜면서 초안을 읽는 중일 수 있다. 다 읽어야 깃허브에 묻는다
    await waitFor(() => expect(sent('GET git/ref/heads/feat/a')).toHaveLength(1))
    return { view, release }
  }

  test('손으로 되돌린 파일이 열려 있으면, 옛 내용을 보여주지 않게 닫고 목록을 연다', async () => {
    const { release } = await checkAfterUndo()
    release()
    await findButton('커밋 결과')
    expect(listIsOpen()).toBe(true)
    expect(document.querySelector('.cm-editor')).toBeNull()
    expect(await drafts('feat/a')).toEqual([])
    await tap(/A\.java/)
    await editorWith(editedA.text)
  })

  test('확인하는 동안 거기에 새로 친 글이 있으면 닫지 않고, 지금 브랜치에 남는다', async () => {
    const { view, release } = await checkAfterUndo()
    type(view, '// 새로 친 글')
    release()
    await findButton('커밋 결과')
    expect(await editorWith('class A {}\n// 새로 친 글')).toBe(view)
    expect(listIsOpen()).toBe(false)
    expect(await drafts('main')).toEqual([['class A {}\n', 'class A {}\n// 새로 친 글']])
    expect(await drafts('feat/a')).toEqual([])
    expect((await getLastWorkspace())?.branch).toBe('main')
  })

  test('정리하는 바로 그때 친 글은 저장하고 닫는다', async () => {
    const { view, release } = await checkAfterUndo()
    whileReading(() => type(view, '// 그 틈에 친 글'))
    release()
    await findButton('커밋 결과')
    expect(listIsOpen()).toBe(true)
    expect(document.querySelector('.cm-editor')).toBeNull()
    expect(await drafts('feat/a')).toEqual([[editedA.text, 'class A {}\n// 그 틈에 친 글']])
  })

  test('그때 친 글을 저장하지 못했으면 편집기에만 있으므로 닫지 않는다', async () => {
    const { view, release } = await checkAfterUndo()
    let broken!: ReturnType<typeof breakStorage>
    whileReading(() => {
      type(view, '// 그 틈에 친 글')
      broken = breakStorage('drafts')
    })
    release()
    await screen.findByText(NOT_SAVED)
    expect(await editorWith('class A {}\n// 그 틈에 친 글')).toBe(view)
    broken.mockRestore()
    await tap('다시 시도')
    await waitFor(async () => expect(await drafts('feat/a')).toEqual([[editedA.text, 'class A {}\n// 그 틈에 친 글']]))
  })

  test.each([
    ['그대로면 지운다', '고침', ''],
    ['다르게 적었으면 남긴다', '다음에 쓸 말', '다음에 쓸 말'],
  ])('적던 메시지가 보낸 것과 %s', async (_, typed, left) => {
    const view = await loseAnswer()
    await fill(message(), typed)
    await tap('다시 시도')
    await committedTo('feat/a')
    type(view, '// 하나 더')
    leavePage()
    await findButton('커밋하기')
    expect(message().value).toBe(left)
    restartApp()
    await openChanges('변경 1')
    expect(message().value).toBe(left)
  })

  test('올라갔는지 확인하지 못하면 아무것도 보내지 않는다', async () => {
    await loseAnswer()
    const posts = () => request.mock.calls.filter(([method]) => method !== 'GET')
    const before = posts().length
    gh.failWith(new NetworkError())
    await tap('다시 시도')
    await waitFor(() => expect(sent('GET git/ref/heads/feat/a')).toHaveLength(1))
    await screen.findByText(UNCONFIRMED)
    expect(posts()).toHaveLength(before)

    gh.failWith(new AuthError())
    await tap('다시 시도')
    await screen.findByText(BAD_TOKEN)
    gh.failWith(null)
    await user.click(await screen.findByLabelText('만든 토큰 붙여넣기'))
    await user.paste('github_pat_new')
    await tap('연결하기')
    await waitFor(() => expect(changesScreen()).not.toBeNull())
    await user.click(commitButton())
    await committedTo('feat/a')
    expect(posts()).toHaveLength(before)
  })

  test.each([
    ['인터넷이 없으면', new NetworkError()],
    ['토큰이 만료됐으면', new AuthError()],
  ])('앱을 켰을 때 %s 아무 말도 하지 않는다. 커밋하기를 누르면 그때 다시 확인한다', async (_, error) => {
    await loseAnswer()
    intercept('GET git/ref/heads/feat/a', () => Promise.reject(error))
    restartApp()
    await editorWith(editedA.text)
    await waitFor(() => expect(sent('GET git/ref/heads/feat/a')).toHaveLength(1))
    await settle()
    expect(alerts()).toEqual([])
    expect(screen.queryByText(BAD_TOKEN)).toBeNull()

    stopIntercepting()
    await openChanges('변경 1')
    await user.click(commitButton())
    await committedTo('feat/a')
    expect(sent('POST git/commits')).toHaveLength(1)
  })

  test('확인하는 동안에는 커밋, 되돌리기, 레포 바꾸기만 기다린다. 편집은 이어서 하고 메시지도 적는다', async () => {
    await loseAnswer()
    const release = hold('GET git/ref/heads/feat/a')
    restartApp()
    const view = await editorWith(editedA.text)
    type(view, '// 확인하는 동안')
    leavePage()
    // 올리는 중이라고 하지 않는다
    await openChanges('변경 1')
    expect(screen.getByText(CHECKING)).toBeTruthy()
    expect(commitButton().disabled).toBe(true)
    expect(change('A.java').getByRole<HTMLButtonElement>('button', { name: '되돌리기' }).disabled).toBe(true)
    await fill(message(), '다음 커밋')
    await closeChanges()
    await tap('파일 목록')
    expect(button('레포 바꾸기')!.disabled).toBe(true)
    // 걸린 연결에서는 몇 분이 걸릴 수 있어, 왜 꺼져 있는지 알린다
    expect(screen.getByText(CHECKING).getAttribute('role')).toBe('status')
    await tap(/B\.java/)
    await editorWith('class B {}\n')

    release()
    await openChanges('커밋 결과')
    await foundEarlier('feat/a')
    expect(screen.queryByText(CHECKING)).toBeNull()
    expect(message().value).toBe('다음 커밋')
    expect(await drafts('feat/a')).toEqual([[editedA.text, `${editedA.text}// 확인하는 동안`]])
    await closeChanges()
    await tap('파일 목록')
    expect(screen.queryByText(CHECKING)).toBeNull()
  })

  test.each([
    ['이미 있는 브랜치면', new ApiError(422, 'Reference already exists')],
    ['권한이 없으면', new ApiError(403, '비밀')],
    ['토큰이 만료됐으면', new AuthError()],
  ])('마지막 요청 바로 앞에서 폰에 적어 두고, 깃허브가 거절하면 지운다: %s', async (_, error) => {
    await readyFor('feat/a')
    let kept: Awaited<ReturnType<typeof recorded>> = []
    intercept('POST git/refs', async () => {
      kept = await recorded()
      throw error
    })
    await user.click(commitButton())
    await waitFor(() => expect(kept).toMatchObject([{ next: { branch: 'feat/a' }, message: '고침', isNew: true }]))
    await waitFor(async () => expect(await recorded()).toEqual([]))
  })

  test('폰에 적지 못해도 커밋한다. 답까지 받지 못했으면 앱을 끄기 전까지는 찾을 수 있다', async () => {
    breakStorage('sent')
    await loseAnswer()
    expect(await recorded()).toEqual([])
    await tap('다시 시도')
    await committedTo('feat/a')
    expect(sent('POST git/commits')).toHaveLength(1)

    await closeChanges()
    type(await editorWith(editedA.text), '// 하나 더')
    leavePage()
    await openChanges('변경 1')
    await fill(message(), '하나 더')
    await fill(newBranch(), 'feat/b')
    await user.click(commitButton())
    await committedTo('feat/b')
  })

  test('찾은 커밋을 폰에 정리하지 못하면 알리고, 다시 시도하면 정리한다', async () => {
    await loseAnswer()
    const release = hold('GET git/ref/heads/feat/a')
    restartApp()
    await editorWith(editedA.text)
    const broken = breakStorage('workspaces')
    release()
    await openChanges('커밋 결과')
    await screen.findByText(UNSETTLED)
    broken.mockRestore()
    await tap('다시 시도')
    await committedTo('feat/a')
    expect(sent('POST git/commits')).toHaveLength(1)
    expect(await drafts('main')).toEqual([])
  })

  /** 레포 바꾸기로 이 레포의 다른 브랜치를 연다 */
  async function openBranch(name: RegExp) {
    if (!listIsOpen()) await tap('파일 목록')
    await tap('레포 바꾸기')
    await tap(/^me\/apco/)
    await tap(name)
    await findButton('레포 바꾸기')
  }

  test('그 브랜치를 열어 이어서 커밋했으면, 돌아와 앞선 커밋을 찾아도 폰에 있는 새 커밋을 옛것으로 바꾸지 않는다', async () => {
    await loseAnswer()
    await closeChanges()
    await openBranch(/feat\/a/)
    await tap(/B\.java/)
    type(await editorWith('class B {}\n'), '// 이어서\n')
    leavePage()
    await openChanges('변경 1')
    await fill(message(), '이어서')
    await user.click(toCurrent())
    await user.click(commitButton())
    await committedTo('feat/a')
    const newer = await getWorkspace('me/apco', 'feat/a')

    await closeChanges()
    await openBranch(/main/)
    await openChanges('커밋 결과')
    await committedTo('feat/a')
    expect(screen.getByText('고친 파일이 없어요')).toBeTruthy()
    expect((await getLastWorkspace())?.branch).toBe('main')
    expect(await getWorkspace('me/apco', 'feat/a')).toEqual(newer)
    expect(sent('POST git/commits')).toHaveLength(2)
  })

  test('그 브랜치를 열어 따로 쓴 글이 있으면 지금 브랜치에 남는다. 결과와 PR은 보여준다', async () => {
    await loseAnswer('feat/a', [editedA, editedB])
    await usedPhone({ branch: 'feat/a', drafts: [{ path: A, baseText: editedA.text, text: '따로 쓴 글\n' }] })
    await usedPhone({ branch: 'main', drafts: [{ ...editedB, text: `${editedB.text}// 더 고침` }] })
    const release = hold('GET git/ref/heads/feat/a')
    restartApp()
    await editorWith(editedA.text)
    release()
    await openChanges('커밋 결과')
    await foundEarlier('feat/a')
    expect(screen.getByText('feat/a → main')).toBeTruthy()
    expect((await getLastWorkspace())?.branch).toBe('main')
    expect(await drafts('feat/a')).toEqual([[editedA.text, '따로 쓴 글\n']])
    expect(await drafts('main')).toEqual([[editedB.baseText, `${editedB.text}// 더 고침`]])
    // 열려 있던 A.java는 이 브랜치에 없는 내용이었다
    await closeChanges()
    expect(listIsOpen()).toBe(true)
    await tap(/A\.java/)
    await editorWith('class A {}\n')
  })

  test('그사이 브랜치를 새로 읽었으면 결과만 보여준다. 새로 쓴 글은 그 브랜치에 그대로 있다', async () => {
    await loseAnswer()
    await discard('A.java')
    await screen.findByText('고친 파일이 없어요')
    const theirs = 'class A { /* 남이 고침 */ }\n'
    gh.moveBranch('me/apco', 'main', { ...files, [A]: theirs })
    const release = hold('GET git/ref/heads/feat/a')
    restartApp()
    const view = await editorWith(theirs)
    type(view, '// 새로 쓴 글')
    leavePage()
    release()
    await openChanges('커밋 결과')
    await foundEarlier('feat/a')
    expect((await getLastWorkspace())?.branch).toBe('main')
    expect(await drafts('main')).toEqual([[theirs, `${theirs}// 새로 쓴 글`]])
    expect(await recorded()).toEqual([])
    await closeChanges()
    expect(await editorWith(`${theirs}// 새로 쓴 글`)).toBe(view)
  })

  /** 답을 받지 못한 뒤에 더 쓰고, 다음 커밋의 메시지와 브랜치 이름까지 적는다 */
  async function writeMoreAfterLoss() {
    const view = await loseAnswer()
    await closeChanges()
    type(view, '// 새 일')
    leavePage()
    await openChanges('변경 1')
    await fill(message(), '새 일')
    await fill(newBranch(), 'feat/other')
    return view
  }

  /** 남은 변경을 feat/other에 올린다. 찾은 커밋 위에 쌓이고, 두 번 보낸 것은 없다 */
  async function commitRest() {
    const [, , first] = sent('POST git/refs')[0]
    await user.click(commitButton())
    await committedTo('feat/other')
    expect(sent('POST git/refs')).toHaveLength(2)
    expect(sent('POST git/commits')).toHaveLength(2)
    const [, , second] = sent('POST git/commits')[1]
    expect((second as { parents: string[] }).parents).toEqual([(first as { sha: string }).sha])
    expect(await gh.listBranches('me/apco')).toContain('feat/other')
  }

  test('커밋하기를 눌러 지난 커밋을 찾았으면 새 일은 아직이라고 알리고, 적은 브랜치 이름으로 이어서 올린다', async () => {
    await writeMoreAfterLoss()
    await user.click(commitButton())
    await foundEarlier('feat/a')
    expect(screen.queryByText('feat/a 브랜치에 커밋했어요')).toBeNull()
    expect(sent('POST git/commits')).toHaveLength(1)
    expect(toNew().checked).toBe(true)
    expect(newBranch().value).toBe('feat/other')
    expect(message().value).toBe('새 일')
    await commitRest()
    expect(await onGitHub('feat/other', A)).toEqual(text(`${editedA.text}// 새 일`))
  })

  // phone/ 브랜치로 옮기면 지금 브랜치에 바로가 기본이 된다
  test('찾은 커밋이 phone/ 브랜치에 있어도, 적어 둔 이름과 새 브랜치를 그대로 둔다', async () => {
    const view = await loseAnswer('phone/y')
    await fill(newBranch(), 'feat/other')
    await closeChanges()
    type(view, '// 새 일')
    leavePage()
    await openChanges('변경 1')
    await tap('다시 시도')
    await foundEarlier('phone/y')
    expect(toNew().checked).toBe(true)
    expect(newBranch().value).toBe('feat/other')
  })

  test('브랜치 이름 칸을 비워 두었으면, 빈 칸을 남기지 않고 새 이름을 보여준다', async () => {
    await writeMoreAfterLoss()
    await user.clear(newBranch())
    await user.click(commitButton())
    await foundEarlier('feat/a')
    expect(newBranch().value).toMatch(/^phone\//)
  })

  test('올라간 파일을 손으로 되돌리고 다른 파일을 고쳤어도 같다', async () => {
    const view = await loseAnswer()
    await closeChanges()
    rewrite(view, 'class A {}\n')
    await tap('파일 목록')
    await tap(/B\.java/)
    type(await editorWith('class B {}\n'), '// 새 일\n')
    leavePage()
    await openChanges('변경 1')
    await fill(message(), '새 일')
    await fill(newBranch(), 'feat/other')
    await user.click(commitButton())
    await foundEarlier('feat/a')
    expect(changedNames()).toEqual(['B.java'])
    expect(newBranch().value).toBe('feat/other')
    await commitRest()
    expect(await onGitHub('feat/other', A)).toEqual(text(editedA.text))
    expect(await onGitHub('feat/other', B)).toEqual(text('class B {}\n// 새 일\n'))
  })

  test('더 쓰고 다시 시도해도 알린다. 남은 변경을 쳐서 없애면 커밋했다는 말만 남는다', async () => {
    const view = await loseAnswer()
    await closeChanges()
    type(view, '// 새 일')
    leavePage()
    await openChanges('변경 1')
    await tap('다시 시도')
    await foundEarlier('feat/a')
    // 찾은 커밋의 브랜치 이름은 다음 커밋의 것이 아니다
    expect(toNew().checked).toBe(true)
    expect(newBranch().value).toMatch(/^phone\//)
    await closeChanges()
    rewrite(view, editedA.text)
    await openChanges('커밋 결과')
    await committedTo('feat/a')
  })

  test('앱을 켤 때 찾았어도, 남은 변경이 있으면 알린다', async () => {
    const view = await loseAnswer()
    await closeChanges()
    type(view, '// 새 일')
    leavePage()
    await waitFor(async () => expect(await drafts('main')).toEqual([['class A {}\n', `${editedA.text}// 새 일`]]))
    restartApp()
    await openChanges('커밋 결과')
    await foundEarlier('feat/a')
  })

  test('남은 변경이 없으면 커밋했다고만 하고, 적어 둔 브랜치 이름은 지운다', async () => {
    const view = await loseAnswer()
    await fill(newBranch(), 'feat/other')
    await tap('다시 시도')
    await committedTo('feat/a')
    await closeChanges()
    type(view, '// 하나 더')
    leavePage()
    await openChanges('변경 1')
    expect(newBranch().value).toMatch(/^phone\//)
  })

  test('지금 브랜치를 골라 두었으면, 적어 둔 브랜치 이름은 지운다', async () => {
    await writeMoreAfterLoss()
    await user.click(toCurrent())
    await user.click(commitButton())
    await foundEarlier('feat/a')
    expect(toNew().checked).toBe(true)
    expect(newBranch().value).toMatch(/^phone\//)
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
