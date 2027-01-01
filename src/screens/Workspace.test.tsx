// 앱 전체로는 만들 수 없거나 때를 맞추기 어려운 순서를, 세션을 직접 만들어 확인한다
import { EditorView } from '@codemirror/view'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { createFakeGitHub } from '../../dev/fakeGitHub'
import type { FileResult, GitHub } from '../github/client'
import { listDrafts, putDraft, type Draft, type SavedWorkspace } from '../store/db'
import { createDraftSession, type DraftSession } from '../store/session'
import { openWorkspace } from '../store/workspace'
import { comeFromAnotherPage, pressBack, settle, tap } from '../test-app'
import { Workspace, type Above } from './Workspace'

const apco = { fullName: 'me/apco', defaultBranch: 'main' }

function show(gh: GitHub, session: DraftSession, initialPath: string | null, onLeave: (to: Above) => void = () => {}) {
  render(
    <Workspace
      gh={gh}
      session={session}
      initialPath={initialPath}
      hidden={false}
      left={false}
      onAuthError={() => {}}
      onLeave={onLeave}
    />,
  )
}

const editor = () => EditorView.findFromDOM(screen.getByRole('textbox', { name: '코드 편집기' }))!
const shownText = () => editor().state.sliceDoc()

test('읽는 사이에 커밋이 정리되면 옛 내용을 버리고 새 커밋에서 다시 읽는다', async () => {
  const gh = createFakeGitHub({
    'me/apco': {
      main: { 'A.java': '옛 내용', 'B.java': 'b' },
      'phone/x': { 'A.java': '커밋된 내용', 'B.java': 'bb' },
    },
  })
  const main = await openWorkspace(gh, apco, 'main')
  const next: SavedWorkspace = { ...main, branch: 'phone/x', tree: await gh.loadTree('me/apco', 'phone/x') }
  const committed: Draft = {
    repo: 'me/apco',
    branch: 'main',
    path: 'B.java',
    mode: '100644',
    baseText: 'b',
    text: 'bb',
  }
  await putDraft(committed)
  const session = createDraftSession(main)
  let arrive!: (result: FileResult) => void
  const readFile = vi
    .spyOn(gh, 'readFile')
    .mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)))

  show(gh, session, null)
  await tap('A.java')
  await waitFor(() => expect(readFile).toHaveBeenCalledTimes(1))
  await session.settle([committed], next)
  arrive({ kind: 'text', text: '옛 내용' })

  await waitFor(() => expect(shownText()).toBe('커밋된 내용'))
  editor().dispatch({ changes: { from: 0, insert: 'x' } })
  window.dispatchEvent(new Event('pagehide'))
  await screen.findByRole('img', { name: '커밋 안 됨' })
  expect(await listDrafts('me/apco', 'phone/x')).toMatchObject([
    { ...committed, branch: 'phone/x', path: 'A.java', baseText: '커밋된 내용', text: 'x커밋된 내용' },
  ])
  expect(await listDrafts('me/apco', 'main')).toEqual([])
})

test('이어서 열 파일의 초안을 읽지 못하면 한 번만 알리고, 다시 시도하면 그 파일을 연다', async () => {
  const gh = createFakeGitHub({ 'me/apco': { main: { 'A.java': 'a' } } })
  const session = createDraftSession(await openWorkspace(gh, apco, 'main'))
  vi.spyOn(session, 'drafts').mockRejectedValueOnce(new Error('실패'))
  show(gh, session, 'A.java')
  expect(await screen.findAllByRole('alert')).toHaveLength(1)
  await tap('다시 시도')
  await waitFor(() => expect(shownText()).toBe('a'))
  expect(screen.queryByRole('alert')).toBeNull()
})

test('자동 저장을 기다리는 중에 화면이 사라지면 친 글자를 바로 저장한다', async () => {
  const gh = createFakeGitHub({ 'me/apco': { main: { 'A.java': 'a' } } })
  const session = createDraftSession(await openWorkspace(gh, apco, 'main'))
  show(gh, session, 'A.java')
  await waitFor(() => expect(shownText()).toBe('a'))
  editor().dispatch({ changes: { from: 1, insert: '1' } })
  cleanup()
  expect((await session.drafts()).map((draft) => draft.text)).toEqual(['a1'])
})

describe('저장이 오래 걸릴 때', () => {
  let finishSaving: () => void
  let onLeave: (to: Above) => void

  // A.java를 고치고 목록을 열었는데, 그 저장이 아직 끝나지 않았다
  beforeEach(async () => {
    const gh = createFakeGitHub({ 'me/apco': { main: { 'A.java': 'a', 'B.java': 'b' } } })
    const session = createDraftSession(await openWorkspace(gh, apco, 'main'))
    vi.spyOn(session, 'save').mockReturnValueOnce(new Promise((resolve) => (finishSaving = resolve)))
    onLeave = vi.fn()
    await comeFromAnotherPage()
    show(gh, session, 'A.java', onLeave)
    await waitFor(() => expect(shownText()).toBe('a'))
    editor().dispatch({ changes: { from: 1, insert: '1' } })
    await tap('파일 목록')
  })

  test.each([
    ['B.java를 눌렀을 때', () => tap('B.java')],
    ['←를 눌렀을 때', () => tap('브랜치 목록')],
    ['폰의 뒤로 가기를 눌렀을 때', pressBack],
  ])('기다리는 동안 편집으로 돌아가면 떠나지 않는다: %s', async (_, leave) => {
    await leave()
    await settle()
    expect(onLeave).not.toHaveBeenCalled()
    await tap('편집으로 돌아가기')
    finishSaving()
    await settle()
    expect(shownText()).toBe('a1')
    expect(onLeave).not.toHaveBeenCalled()
    // 떠나려던 것을 그만뒀으니 다시 한 단계씩 되짚는다
    expect(await pressBack()).toBe(false)
    await screen.findByRole('button', { name: '브랜치 목록' })
  })

  test('기다리는 동안 히스토리 항목을 새로 쌓지 않고, 끝나면 떠난다', async () => {
    const push = vi.spyOn(history, 'pushState')
    expect(await pressBack()).toBe(false)
    expect(onLeave).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
    finishSaving()
    await settle()
    expect(vi.mocked(onLeave).mock.calls).toEqual([['branches']])
  })

  test('기다리는 동안 또 뒤로 가면 한 단계 더 위로 떠난다', async () => {
    const push = vi.spyOn(history, 'pushState')
    await pressBack()
    expect(await pressBack()).toBe(false)
    expect(push).not.toHaveBeenCalled()
    finishSaving()
    await settle()
    expect(vi.mocked(onLeave).mock.calls).toEqual([['repos']])
  })

  test('저장이 끝나는 바로 그때 바꾼다. 그 틈에 친 글자는 저장에 실패하면 남는 곳이 없다', async () => {
    await tap('B.java')
    await settle()
    expect(shownText()).toBe('a1')
    await act(async () => {
      finishSaving()
      // 마이크로태스크만 지나가게 한다. 사용자의 입력은 이 사이에 끼어들 수 없다
      for (let i = 0; i < 100; i++) await null
      expect(shownText()).toBe('b')
    })
  })
})
