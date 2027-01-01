// 화면으로는 만들 수 없는 경우만 여기서 본다. 나머지는 Changes.*.test.tsx가 화면으로 확인한다
import { act, renderHook, waitFor } from '@testing-library/react'
import { createFakeGitHub } from '../../dev/fakeGitHub'
import { saveEverything } from '../editor/autosave'
import { createPullRequest } from '../github/commit'
import type { SavedWorkspace } from '../store/db'
import type { DraftSession } from '../store/session'
import { lastMessage } from '../store/workspace'
import { useCommit } from './useCommit'

/** 늘 A.java 하나를 고친 채로 있는 세션 */
function sessionOn(workspace: SavedWorkspace) {
  let current = workspace
  const session: Partial<DraftSession> = {
    workspace: () => current,
    async drafts() {
      const { repo, branch } = current
      return [{ repo, branch, path: 'A.java', mode: '100644', baseText: 'class A {}\n', text: 'class A { int a; }\n' }]
    },
    async settle(_committed, next) {
      current = next
      return []
    },
    remember: async () => {},
    sent: async () => [],
    forget: async () => {},
  }
  return session as DraftSession
}

test.each(['PR 링크를', 'PR을 거절당한 것을'])(
  '커밋하면서 만든 브랜치는, 깃허브에서 지운 같은 이름의 브랜치에서 %s 물려받지 않는다',
  async (inherited) => {
    const gh = createFakeGitHub({ 'me/apco': { main: { 'A.java': 'class A {}\n' } } })
    const tree = await gh.loadTree('me/apco', 'main')
    const session = sessionOn({ repo: 'me/apco', branch: 'main', defaultBranch: 'main', tree })
    const flush = async () => true
    const { result } = renderHook(() =>
      useCommit({ gh, session, flush, onCommitted: async () => {}, onAuthError: () => {} }),
    )

    async function commitToNewBranch() {
      act(() => {
        result.current.setMessage('고침')
        result.current.setNewBranch('feat/a')
      })
      act(() => result.current.commit())
      await waitFor(() => expect(result.current.busy).toBeNull())
      expect(result.current.outcome).toEqual({ kind: 'committed', branch: 'feat/a', foundLater: false })
    }

    await commitToNewBranch()
    if (inherited !== 'PR 링크를') {
      // 앱 밖에서 이미 PR을 만들었다
      await createPullRequest(gh, { repo: 'me/apco', head: 'feat/a', base: 'main', title: '고침' })
    }
    act(() => result.current.openPullRequest(result.current.offer!))
    await waitFor(() => expect(result.current.awaitsPullRequest).toBe(false))

    gh.moveBranch('me/apco', 'feat/a', null)
    await commitToNewBranch()
    expect(result.current.offer!.url).toBeUndefined()
    expect(result.current.awaitsPullRequest).toBe(true)
  },
)

test('지난 커밋을 확인하는 사이에 다른 작업 공간을 열었으면 정리하지 않는다. 그쪽 저장과 섞인다', async () => {
  const gh = createFakeGitHub({ 'me/apco': { main: { 'A.java': 'class A {}\n' }, dev: { 'A.java': 'class A {}\n' } } })
  const workspace = { repo: 'me/apco', branch: 'main', defaultBranch: 'main', tree: await gh.loadTree('me/apco', 'main') }
  const next = { ...workspace, branch: 'dev', tree: await gh.loadTree('me/apco', 'dev') }
  const session = sessionOn(workspace)
  session.sent = async () => [{ drafts: await session.drafts(), next, message: '고침', isNew: true }]
  const settle = vi.spyOn(session, 'settle')
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  const { request } = gh
  const asked = vi.spyOn(gh, 'request').mockImplementation(async (...args) => {
    await released
    return request(...args) as never
  })
  const render = () =>
    renderHook(() => useCommit({ gh, session, flush: async () => true, onCommitted: async () => {}, onAuthError: () => {} }))

  const left = render()
  await waitFor(() => expect(asked).toHaveBeenCalledTimes(1))
  expect(left.result.current.busy).toBe('check')
  left.unmount()
  release()
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
  expect(settle).not.toHaveBeenCalled()

  const stayed = render()
  await waitFor(() => expect(stayed.result.current.outcome).toEqual({ kind: 'committed', branch: 'dev', foundLater: true }))
  expect(settle).toHaveBeenCalledTimes(1)
})

test('켤 때 초안을 읽지 못해도 지난 커밋은 확인하고, 그때 고른 브랜치를 잊지 않는다', async () => {
  const gh = createFakeGitHub({ 'me/apco': { main: { 'A.java': 'class A {}\n' } } })
  const workspace = { repo: 'me/apco', branch: 'main', defaultBranch: 'main', tree: await gh.loadTree('me/apco', 'main') }
  const next = { ...workspace, branch: 'feat/a' }
  const session = sessionOn(workspace)
  const drafts = await session.drafts()
  session.sent = async () => [{ drafts, next, message: '고침', isNew: true }]
  session.drafts = () => Promise.reject(new Error('읽지 못했다'))
  const asked = vi.spyOn(gh, 'request')
  const { result } = renderHook(() =>
    useCommit({ gh, session, flush: async () => true, onCommitted: async () => {}, onAuthError: () => {} }),
  )

  await waitFor(() => expect(asked).toHaveBeenCalled())
  await waitFor(() => expect(result.current.busy).toBeNull())
  expect(result.current.newBranch).toBe('feat/a')
})

test('거절당한 커밋의 기록을 지우지 못해도 새로고침을 막지 않는다. 남은 기록은 다음에 또 확인할 뿐이다', async () => {
  const files = { 'A.java': 'class A {}\n' }
  const gh = createFakeGitHub({ 'me/apco': { main: files, 'feat/a': files } })
  const tree = await gh.loadTree('me/apco', 'main')
  const session = sessionOn({ repo: 'me/apco', branch: 'main', defaultBranch: 'main', tree })
  const forget = vi.spyOn(session, 'forget').mockRejectedValue(new Error('지우지 못했다'))
  const { result } = renderHook(() =>
    useCommit({ gh, session, flush: async () => true, onCommitted: async () => {}, onAuthError: () => {} }),
  )
  act(() => {
    result.current.setMessage('고침')
    result.current.setNewBranch('feat/a')
  })
  act(() => result.current.commit())
  await waitFor(() => expect(result.current.outcome).toMatchObject({ kind: 'bad-name' }))
  expect(forget).toHaveBeenCalled()
  await expect(saveEverything()).resolves.toBeUndefined()
})

test('폰에 정리한 커밋의 메시지는 바로 지운다. 그 직후에 페이지가 꺼져도 다음 커밋에 다시 나오지 않는다', async () => {
  const gh = createFakeGitHub({ 'me/apco': { main: { 'A.java': 'class A {}\n' } } })
  const tree = await gh.loadTree('me/apco', 'main')
  const session = sessionOn({ repo: 'me/apco', branch: 'main', defaultBranch: 'main', tree })
  // 정리한 다음 목록을 다시 읽다가 페이지가 꺼졌다
  const onCommitted = vi.fn(() => new Promise<void>(() => {}))
  const { result } = renderHook(() =>
    useCommit({ gh, session, flush: async () => true, onCommitted, onAuthError: () => {} }),
  )
  act(() => {
    result.current.setMessage('고침')
    result.current.setNewBranch('feat/a')
  })
  expect(lastMessage('me/apco')).toBe('고침')
  act(() => result.current.commit())
  await waitFor(() => expect(onCommitted).toHaveBeenCalled())
  expect(lastMessage('me/apco')).toBe('')
})
