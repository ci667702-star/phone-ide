// 커밋이 끝난 뒤에 남는 결과와 PR
import { act, screen, waitFor } from '@testing-library/react'
import { ApiError, AuthError, NetworkError } from '../github/client'
import {
  A,
  alerts,
  BAD_TOKEN,
  breakStorage,
  button,
  change,
  changesScreen,
  closeChanges,
  commitButton,
  committedTo,
  discard,
  editedA,
  editorWith,
  fill,
  findButton,
  gh,
  hold,
  leavePage,
  message,
  newBranch,
  NOT_SAVED,
  onGitHub,
  openApp,
  openChanges,
  PR_REFUSED,
  readyToCommit,
  restartApp,
  sent,
  settle,
  tap,
  text,
  toCurrent,
  type,
  UNCONFIRMED,
  user,
  whileReading,
} from './test-changes'

describe('커밋', () => {
  describe('커밋하지 못하고 끝나면 앞선 결과를 이번 결과처럼 보여주지 않는다', () => {
    /** phone/x에 커밋하고, 더 고쳐서 다음 커밋의 메시지까지 적는다 */
    async function readyAgain() {
      const view = await readyToCommit({ branch: 'phone/x' })
      await user.click(commitButton())
      await committedTo('phone/x')
      await closeChanges()
      type(view, '// 하나 더')
      leavePage()
      await openChanges('변경 1')
      await fill(message(), '하나 더')
      return view
    }

    /** 새로 올라간 것이 없고, 화면에도 그렇게 보인다 */
    async function expectOnlyFirstCommit() {
      await settle()
      expect(screen.queryByText(/커밋했어요/)).toBeNull()
      expect(screen.getByText('지난 커밋은 phone/x 브랜치에 있어요')).toBeTruthy()
      expect(message().value).toBe('하나 더')
      expect(sent('PATCH git/refs/heads/phone/x')).toHaveLength(1)
    }

    async function connectAgain() {
      await screen.findByText(BAD_TOKEN)
      gh.failWith(null)
      await user.click(await screen.findByLabelText('만든 토큰 붙여넣기'))
      await user.paste('github_pat_new')
      await tap('연결하기')
      await waitFor(() => expect(changesScreen()).not.toBeNull())
    }

    test('토큰이 만료됐을 때', async () => {
      await readyAgain()
      gh.failWith(new AuthError())
      await user.click(commitButton())
      await connectAgain()
      await expectOnlyFirstCommit()
    })

    test('폰에 저장하지 못했을 때', async () => {
      const view = await readyAgain()
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
        throw new DOMException('가득 찼다', 'QuotaExceededError')
      })
      type(view, '// 여기에만 있다')
      await user.click(commitButton())
      await screen.findByText(NOT_SAVED)
      await expectOnlyFirstCommit()
    })

    test('되돌리지 못했을 때', async () => {
      await readyAgain()
      vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementationOnce(() => {
        throw new DOMException('실패', 'UnknownError')
      })
      whileReading(() => commitButton().click())
      await discard('A.java')
      await waitFor(() => expect(change('A.java').getByRole('alert').textContent).toBe('문제가 생겼어요'))
      await expectOnlyFirstCommit()
    })

    test('보낼 것이 남지 않았을 때', async () => {
      const view = await readyAgain()
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: editedA.text } })
      await user.click(commitButton())
      await screen.findByText('고친 파일이 없어요')
      // 적던 메시지는 다시 고치면 돌아온다
      type(view, '// 다시')
      leavePage()
      await findButton('커밋하기')
      await expectOnlyFirstCommit()
    })

    test('앞선 결과가 실패였을 때도 그 까닭과 다시 시도 버튼을 지운다', async () => {
      await readyAgain()
      // PR의 다시 시도를 커밋의 것으로 알고 누르면 안 된다
      gh.failWith(new NetworkError())
      await tap('PR 만들기')
      await screen.findByText('인터넷에 연결할 수 없어요')
      await user.click(commitButton())
      await screen.findByText(UNCONFIRMED)
      expect(alerts()).toHaveLength(1)

      gh.failWith(new AuthError())
      await user.click(commitButton())
      await connectAgain()
      await expectOnlyFirstCommit()
      expect(alerts()).toEqual([])
      expect(button('다시 시도')).toBeNull()
    })
  })
})

test('올라간 커밋을 폰에 정리하지 못한 동안에는, 그 앞 커밋의 브랜치와 PR을 보여주지 않는다', async () => {
  const view = await readyToCommit()
  await fill(newBranch(), 'feat/a')
  await user.click(commitButton())
  await committedTo('feat/a')
  await tap('PR 만들기')
  await screen.findByRole('link', { name: 'PR 보기' })

  await closeChanges()
  type(view, '// 하나 더')
  leavePage()
  await openChanges('변경 1')
  await fill(message(), '하나 더')
  await fill(newBranch(), 'feat/b')
  const broken = breakStorage('workspaces')
  await user.click(commitButton())
  await screen.findByText('커밋은 올라갔는데 폰에 저장하지 못했어요. 이 화면을 닫지 마세요')
  expect(screen.queryByText(/지난 커밋/)).toBeNull()
  expect(screen.queryByRole('link', { name: 'PR 보기' })).toBeNull()

  broken.mockRestore()
  await tap('다시 시도')
  await committedTo('feat/b')
  await findButton('PR 만들기')
})

describe('PR', () => {
  /** feat/a에 커밋을 마친다 */
  async function commit(title = '할인 계산') {
    await openApp({ open: A, drafts: [editedA] })
    await editorWith(editedA.text)
    await openChanges()
    await fill(message(), `${title}\n\n본문`)
    await fill(newBranch(), 'feat/a')
    await user.click(commitButton())
    await committedTo('feat/a')
  }

  test('기본 브랜치로 보내는 PR을 만들고 링크를 보여준다', async () => {
    await commit()
    expect(screen.getByText('feat/a → main')).toBeTruthy()
    await tap('PR 만들기')
    const link = await screen.findByRole<HTMLAnchorElement>('link', { name: 'PR 보기' })
    expect(link.href).toBe('https://github.com/me/apco/pull/1')
    // 같은 탭에서 떠나면 편집하던 화면이 사라진다
    expect(link.target).toBe('_blank')
    expect(sent('POST pulls').map(([, , body]) => body)).toEqual([{ title: '할인 계산', head: 'feat/a', base: 'main' }])
    expect(button('PR 만들기')).toBeNull()
    expect(screen.getByText('feat/a 브랜치에 커밋했어요')).toBeTruthy()
  })

  test('깃허브가 거절하지 않게 제목은 256자까지만 보낸다', async () => {
    await commit('가'.repeat(300))
    await tap('PR 만들기')
    await screen.findByRole('link', { name: 'PR 보기' })
    expect(sent('POST pulls')[0][2]).toMatchObject({ title: '가'.repeat(256) })
  })

  test('화면을 닫아도 다음 커밋까지 남아 있다', async () => {
    await commit()
    await closeChanges()
    type(await editorWith(editedA.text), '// 하나 더')
    leavePage()
    await openChanges()
    await tap('PR 만들기')
    await screen.findByRole('link', { name: 'PR 보기' })
    await closeChanges()
    await openChanges()
    expect(screen.getByRole('link', { name: 'PR 보기' })).toBeTruthy()

    // 다음 커밋이 실패하면 앞의 것이 남고, 성공하면 바뀐다
    await fill(message(), '하나 더')
    gh.failWith(new NetworkError())
    await user.click(commitButton())
    await screen.findByText(UNCONFIRMED)
    expect(screen.queryByText('feat/a 브랜치에 커밋했어요')).toBeNull()
    expect(screen.getByText('지난 커밋은 feat/a 브랜치에 있어요')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'PR 보기' })).toBeTruthy()
    gh.failWith(null)
    await fill(newBranch(), 'feat/b')
    await user.click(commitButton())
    await committedTo('feat/b')
    expect(screen.queryByRole('link', { name: 'PR 보기' })).toBeNull()
    await tap('PR 만들기')
    await screen.findByRole('link', { name: 'PR 보기' })
    expect(sent('POST pulls').at(-1)![2]).toEqual({ title: '하나 더', head: 'feat/b', base: 'main' })
  })

  /** 더 고쳐서 feat/a에 이어서 커밋한다. 편집기가 보일 때 부른다 */
  async function commitMore() {
    type(await editorWith(editedA.text), '// 하나 더')
    leavePage()
    await openChanges('변경 1')
    await fill(message(), '하나 더')
    await user.click(toCurrent())
    await user.click(commitButton())
    await committedTo('feat/a')
    expect(await onGitHub('feat/a', A)).toEqual(text(`${editedA.text}// 하나 더`))
  }

  test('갈라져 나온 브랜치로 보낸다. 앱이 만든 브랜치에서 또 만들어도, 껐다 켜도 같은 곳이다', async () => {
    await readyToCommit({ branch: 'dev' })
    await fill(newBranch(), 'feat/a')
    await user.click(commitButton())
    await committedTo('feat/a')
    expect(screen.getByText('feat/a → dev')).toBeTruthy()

    // 고친 것이 없는 채로 껐다 켜면 브랜치를 깃허브에서 다시 읽는다
    restartApp()
    await commitMore()
    expect(screen.getByText('feat/a → dev')).toBeTruthy()

    // feat/a는 그때쯤 합쳐지고 지워졌을 수 있다
    await closeChanges()
    type(await editorWith(`${editedA.text}// 하나 더`), ', 또 하나')
    leavePage()
    restartApp()
    await openChanges('변경 1')
    await fill(message(), '또 하나')
    await fill(newBranch(), 'feat/b')
    await user.click(commitButton())
    await committedTo('feat/b')
    expect(screen.getByText('feat/b → dev')).toBeTruthy()
    await tap('PR 만들기')
    await screen.findByRole('link', { name: 'PR 보기' })
    expect(sent('POST pulls').map(([, , body]) => body)).toEqual([{ title: '또 하나', head: 'feat/b', base: 'dev' }])
  })

  test('어디서 갈라져 나왔는지 모르는 브랜치는 기본 브랜치로 보낸다', async () => {
    await readyToCommit({ branch: 'phone/x' })
    await user.click(commitButton())
    await committedTo('phone/x')
    expect(screen.getByText('phone/x → main')).toBeTruthy()
  })

  test.each([
    ['기본 브랜치로 보낸다', 'dev', 'dev → main'],
    ['기본 브랜치이기도 하면 만들지 않는다', 'main', null],
  ])('자기 자신으로는 보내지 않는다. 갈라져 나온 브랜치가 지워져 그 이름으로 다시 만들면 %s', async (_, base, shown) => {
    await readyToCommit({ branch: 'phone/x', base })
    gh.moveBranch('me/apco', base, null)
    await fill(newBranch(), base)
    await user.click(commitButton())
    await committedTo(base)
    expect(screen.queryByText(/ → /)?.textContent ?? null).toBe(shown)
    expect(button('PR 만들기') !== null).toBe(shown !== null)
  })

  test('같은 브랜치에 이어서 커밋하면 PR 링크가 그대로 있다', async () => {
    await commit()
    await tap('PR 만들기')
    const { href } = await screen.findByRole<HTMLAnchorElement>('link', { name: 'PR 보기' })
    await closeChanges()
    await commitMore()
    expect(screen.getByRole<HTMLAnchorElement>('link', { name: 'PR 보기' }).href).toBe(href)
    expect(button('PR 만들기')).toBeNull()
    await closeChanges()
    expect(button('커밋 결과')).toBeNull()
  })

  test('PR을 만들 때까지는 본 결과도 다시 열 수 있다', async () => {
    await commit()
    await closeChanges()
    // 커밋하지 않은 것이 있다는 주황은 아니다
    expect(button('커밋 결과')!.className).toBe('changes-button')
    await tap('파일 목록')
    expect(button('커밋 결과')!.className).toBe('changes-button')
    await tap('편집으로 돌아가기')

    // 고친 파일이 있으면 그 수가 먼저다
    const view = await editorWith(editedA.text)
    type(view, '// 하나 더')
    leavePage()
    expect((await findButton('변경 1')).className).toBe('changes-button uncommitted')
    expect(button('커밋 결과')).toBeNull()
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: editedA.text } })
    leavePage()

    // 만들지 못했으면 아직 남은 일이다
    await openChanges('커밋 결과')
    gh.failWith(new NetworkError())
    await tap('PR 만들기')
    await screen.findByText('인터넷에 연결할 수 없어요')
    gh.failWith(null)
    await closeChanges()
    await openChanges('커밋 결과')
    await tap('PR 만들기')
    await screen.findByRole('link', { name: 'PR 보기' })
    await closeChanges()
    expect(button('커밋 결과')).toBeNull()
  })

  test('깃허브가 PR을 거절했으면 끝난 일이다. 같은 브랜치에 이어서 커밋해도 그렇다', async () => {
    await commit()
    await gh.request('POST', '/repos/me/apco/pulls', { title: 't', head: 'feat/a', base: 'main' })
    await tap('PR 만들기')
    await screen.findByText(PR_REFUSED)
    await closeChanges()
    expect(button('커밋 결과')).toBeNull()

    await commitMore()
    // 앞선 거절이 이번 커밋의 결과처럼 보이면 안 된다. PR은 다시 만들어 볼 수 있다
    expect(alerts()).toEqual([])
    gh.failWith(new NetworkError())
    await tap('PR 만들기')
    await screen.findByText('인터넷에 연결할 수 없어요')
    await closeChanges()
    expect(button('커밋 결과')).toBeNull()
  })

  test('이미 PR이 있으면 확인해 달라고 알린다', async () => {
    await commit()
    await gh.request('POST', '/repos/me/apco/pulls', { title: 't', head: 'feat/a', base: 'main' })
    await tap('PR 만들기')
    await screen.findByText(PR_REFUSED)
    expect(button('다시 시도')).toBeNull()
    expect(button('PR 만들기')!.disabled).toBe(false)
  })

  test('갈라져 나온 브랜치가 그사이 지워졌으면, 없는 PR을 찾지 않게 그 브랜치도 알려준다', async () => {
    await readyToCommit({ branch: 'dev' })
    await fill(newBranch(), 'feat/a')
    await user.click(commitButton())
    await committedTo('feat/a')
    gh.moveBranch('me/apco', 'dev', null)
    await tap('PR 만들기')
    await screen.findByText(
      'PR을 만들지 못했어요. 이 브랜치의 PR이 이미 있는지, dev 브랜치가 아직 있는지 확인해 주세요',
    )
  })

  test('인터넷이 끊기면 알리고 다시 시도한다', async () => {
    await commit()
    gh.failWith(new NetworkError())
    await tap('PR 만들기')
    await screen.findByText('인터넷에 연결할 수 없어요')
    gh.failWith(null)
    await tap('다시 시도')
    await screen.findByRole('link', { name: 'PR 보기' })
    expect(alerts()).toEqual([])
  })

  test.each([
    new ApiError(404, 'Not Found'),
    new ApiError(403, 'Resource not accessible by personal access token'),
  ])('토큰에 PR 권한이 없으면 알린다. 보고 닫으면 결과는 남지 않고, 권한을 바꾸면 다시 시도할 수 있다 (%#)', async (error) => {
    await commit()
    gh.failWith(error)
    const release = hold('POST pulls')
    await tap('PR 만들기')
    await closeChanges()
    release()
    // 닫은 사이에 끝났으면 까닭을 볼 때까지는 남는다
    await openChanges('커밋 결과')
    await screen.findByText(
      '토큰에 PR을 만들 권한이 없어요. 토큰의 Pull requests 권한을 Read and write로 바꾼 뒤 다시 시도해 주세요',
    )
    await closeChanges()
    expect(button('커밋 결과')).toBeNull()

    type(await editorWith(editedA.text), '// 하나 더')
    leavePage()
    await openChanges('변경 1')
    gh.failWith(null)
    await tap('다시 시도')
    await screen.findByRole('link', { name: 'PR 보기' })
    expect(alerts()).toEqual([])
  })

  test('요청이 너무 많아 거절당한 것은 권한이 없는 것이 아니다. 아직 남은 일이다', async () => {
    await commit()
    gh.failWith(new ApiError(403, 'You have exceeded a secondary rate limit'))
    await tap('PR 만들기')
    await screen.findByText('깃허브 요청에 실패했어요 (403). 토큰이 이 레포를 허용하는지 확인해 주세요')
    await closeChanges()
    expect(button('커밋 결과')).not.toBeNull()
  })

  test('두 번 눌러도 하나만 만든다. 만드는 동안에는 커밋하지 않는다', async () => {
    await commit()
    await closeChanges()
    type(await editorWith(editedA.text), '// 하나 더')
    leavePage()
    await openChanges()
    await fill(message(), '하나 더')
    const release = hold('POST pulls')
    const target = button('PR 만들기')!
    act(() => {
      target.click()
      target.click()
    })
    await screen.findByText('PR을 만드는 중이에요')
    expect(commitButton().disabled).toBe(true)
    // 만드는 동안 닫으면 끝난 뒤에 결과를 알려준다
    await closeChanges()
    release()
    await openChanges('커밋 결과')
    expect(screen.getByRole('link', { name: 'PR 보기' })).toBeTruthy()
    expect(sent('POST pulls')).toHaveLength(1)
    expect(commitButton().disabled).toBe(false)
  })

  test('토큰이 만료되면 새 토큰을 받고, 저절로 다시 만들지 않는다', async () => {
    await commit()
    gh.failWith(new AuthError())
    await tap('PR 만들기')
    await screen.findByText(BAD_TOKEN)
    gh.failWith(null)
    await user.click(await screen.findByLabelText('만든 토큰 붙여넣기'))
    await user.paste('github_pat_new')
    await tap('연결하기')
    await waitFor(() => expect(changesScreen()).not.toBeNull())
    expect(screen.getByText('feat/a 브랜치에 커밋했어요')).toBeTruthy()
    expect(sent('POST pulls')).toHaveLength(1)
    await tap('PR 만들기')
    await screen.findByRole('link', { name: 'PR 보기' })
  })
})
