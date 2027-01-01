// 오래 쉬었다 돌아오면, 잃을 것이 없고 브랜치가 바뀌었을 때만 다시 연다
import { screen, waitFor } from '@testing-library/react'
import type { MockInstance } from 'vitest'
import { AuthError, NetworkError, type Tree } from '../github/client'
import {
  A,
  alerts,
  breakStorage,
  closeChanges,
  committedTo,
  discard,
  editedA,
  editorWith,
  files,
  findButton,
  gh,
  hold,
  openApp,
  openChanges,
  pressBack,
  fill,
  message,
  newBranch,
  readyToCommit,
  request,
  restartApp,
  sent,
  settle,
  tap,
  toCurrent,
  type,
  user,
  commitButton,
  UNCONFIRMED,
} from './test-changes'

const reload = vi.fn()
let now = 0
/** 새로고침이 취소됐는지 보려고 붙인 것들. 테스트가 끝날 때 떼지 않으면 다음 테스트의 뒤로 가기에 다시 새로고침한다 */
let listening: MockInstance<typeof window.addEventListener>

beforeEach(() => {
  now = Date.now()
  reload.mockClear()
  listening = vi.spyOn(window, 'addEventListener')
  vi.stubGlobal('location', { reload })
})
afterEach(() => {
  for (const [type, listener] of listening.mock.calls) {
    if (type === 'popstate') window.removeEventListener(type, listener)
  }
  Reflect.deleteProperty(document, 'visibilityState')
  vi.unstubAllGlobals()
})

function turn(visibility: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: visibility })
  document.dispatchEvent(new Event('visibilitychange'))
}

/** 다른 앱에 갔다가 그만큼 뒤에 돌아온다 */
async function comeBack(minutes = 31) {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  turn('hidden')
  clock.mockReturnValue((now += minutes * 60_000))
  turn('visible')
  clock.mockRestore()
  await settle()
}

/** 다른 곳에서 main에 커밋했다 */
const moveMain = () => gh.moveBranch('me/apco', 'main', { ...files, 'NEW.md': '# new\n' })

async function opened() {
  await openApp({ open: A })
  return editorWith('class A {}\n')
}

/** 브랜치를 읽는 요청을 붙잡는다. 돌려받은 함수를 부르면 답한다 */
function holdTree() {
  const load = gh.loadTree
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  vi.spyOn(gh, 'loadTree').mockImplementationOnce(async (...args): Promise<Tree> => {
    await released
    return load(...args)
  })
  return release
}

test('브랜치가 바뀌었으면 다시 연다', async () => {
  await opened()
  moveMain()
  await comeBack()
  expect(reload).toHaveBeenCalledTimes(1)
})

test('브랜치가 그대로면 아무 일도 하지 않는다', async () => {
  await opened()
  const load = vi.spyOn(gh, 'loadTree')
  await comeBack()
  expect(load).toHaveBeenCalledTimes(1)
  expect(reload).not.toHaveBeenCalled()
  await editorWith('class A {}\n')
})

test('잠깐 다녀오면 브랜치를 읽지도 않는다', async () => {
  await opened()
  moveMain()
  const load = vi.spyOn(gh, 'loadTree')
  await comeBack(29)
  expect(load).not.toHaveBeenCalled()
  expect(reload).not.toHaveBeenCalled()
})

test.each([
  ['인터넷이 끊겼으면', () => gh.failWith(new NetworkError())],
  ['토큰이 만료됐으면', () => gh.failWith(new AuthError())],
])('%s 아무 말 없이 둔다', async (_, breakIt) => {
  await opened()
  breakIt()
  await comeBack()
  expect(reload).not.toHaveBeenCalled()
  expect(alerts()).toEqual([])
  await editorWith('class A {}\n')
})

// 합치고 지운 브랜치다. 다시 열면 다시 골라 달라고 알린다
test('브랜치가 없어졌으면 다시 연다', async () => {
  await opened()
  gh.moveBranch('me/apco', 'main', null)
  await comeBack()
  expect(reload).toHaveBeenCalledTimes(1)
})

test('커밋 안 한 변경이 있으면 다시 열지 않는다', async () => {
  await openApp({ open: A, drafts: [editedA] })
  await editorWith(editedA.text)
  moveMain()
  await comeBack()
  expect(reload).not.toHaveBeenCalled()
})

test.each([
  ['친 글', '// 방금'],
  ['쳤다가 지운 글', ''],
])('브랜치를 읽는 사이에 %s이 있으면 다시 열지 않는다', async (_, added) => {
  const view = await opened()
  moveMain()
  const release = holdTree()
  await comeBack()
  type(view, added || '// 지울 글')
  if (!added) view.dispatch({ changes: { from: 'class A {}\n'.length, to: view.state.doc.length } })
  release()
  await settle()
  expect(reload).not.toHaveBeenCalled()
})

// 읽는 동안 친 글은 입력 수로도 막히므로, 쉬기 전에 저장하지 못한 글로 본다
test('쉬기 전에 저장하지 못한 글이 있으면 다시 열지 않는다', async () => {
  const view = await opened()
  moveMain()
  breakStorage('drafts')
  type(view, '// 저장 못 함')
  await comeBack()
  expect(reload).not.toHaveBeenCalled()
  await editorWith('class A {}\n// 저장 못 함')
})

test('브랜치를 고르는 중이면 다시 열지 않는다', async () => {
  await opened()
  await tap('파일 목록')
  await tap('브랜치 목록')
  moveMain()
  await comeBack()
  expect(reload).not.toHaveBeenCalled()
})

test('연결 화면이 떠 있으면 다시 열지 않는다', async () => {
  await opened()
  await tap('파일 목록')
  gh.failWith(new AuthError())
  await tap('브랜치 목록')
  await waitFor(() => expect(document.body.textContent).toContain('토큰이 맞지 않거나'))
  gh.failWith(null)
  moveMain()
  await comeBack()
  expect(reload).not.toHaveBeenCalled()
})

test('바뀌었는지 읽는 사이에 브랜치를 고르러 가면 다시 열지 않는다', async () => {
  await opened()
  moveMain()
  const release = holdTree()
  await comeBack()
  await tap('파일 목록')
  await tap('브랜치 목록')
  release()
  await settle()
  expect(reload).not.toHaveBeenCalled()
})

test('커밋하는 중이면 다시 열지 않는다', async () => {
  await readyToCommit()
  const release = hold('POST git/trees')
  await user.click(commitButton())
  moveMain()
  await comeBack()
  expect(reload).not.toHaveBeenCalled()
  release()
  await settle()
})

// 손으로 되돌려서 초안은 없고, 보낸 커밋의 기록만 폰에 남았다
test('답을 받지 못한 커밋이 올라갔는지 확인하는 중이면 다시 열지 않는다', async () => {
  await readyToCommit()
  await fill(newBranch(), 'feat/a')
  gh.loseNextAnswer(new NetworkError())
  await user.click(commitButton())
  await screen.findByText(UNCONFIRMED)
  await discard('A.java')
  await screen.findByText('고친 파일이 없어요')
  const release = hold('GET git/ref/heads/feat/a')
  request.mockClear()
  restartApp()
  await editorWith('class A {}\n')
  // 파일보다 늦게 시작할 수도 있다
  await waitFor(() => expect(sent('GET git/ref/heads/feat/a')).toHaveLength(1))
  moveMain()
  await comeBack()
  expect(reload).not.toHaveBeenCalled()

  // 찾아서 정리했다. 결과를 아직 보지 않았다
  release()
  await findButton('커밋 결과')
  gh.moveBranch('me/apco', 'feat/a', files)
  await comeBack()
  expect(reload).not.toHaveBeenCalled()
})

test('만들지 않은 PR이 있으면 다시 열지 않는다', async () => {
  await readyToCommit()
  await user.click(commitButton())
  await waitFor(() => expect(document.body.textContent).toContain('PR 만들기'))
  await closeChanges()
  const branch = (await gh.listBranches('me/apco')).find((name) => name.startsWith('phone/2'))!
  gh.moveBranch('me/apco', branch, files)
  await comeBack()
  expect(reload).not.toHaveBeenCalled()
})

test('아직 보지 않은 결과가 있으면 다시 열지 않고, 본 뒤에는 다시 연다', async () => {
  await openApp({ open: A, drafts: [editedA] })
  await editorWith(editedA.text)
  await openChanges()
  await fill(message(), '고침')
  await user.click(toCurrent())
  const release = hold('PATCH git/refs/heads/main')
  await user.click(commitButton())
  await closeChanges()
  release()
  await waitFor(() => expect(document.body.textContent).toContain('커밋 결과'))
  moveMain()
  await comeBack()
  expect(reload).not.toHaveBeenCalled()

  await openChanges('커밋 결과')
  await committedTo('main')
  await closeChanges()
  // 닫은 화면의 히스토리 항목을 거둔 뒤에 돌아온다
  await settle()
  await comeBack()
  expect(reload).toHaveBeenCalledTimes(1)
})

test('변경 화면이 열려 있으면, 본 결과와 PR 보기가 남아 있으므로 다시 열지 않는다', async () => {
  await readyToCommit()
  await user.click(commitButton())
  await tap('PR 만들기')
  await waitFor(() => expect(document.body.textContent).toContain('PR 보기'))
  const branch = (await gh.listBranches('me/apco')).find((name) => name.startsWith('phone/2'))!
  gh.moveBranch('me/apco', branch, files)
  await comeBack()
  expect(reload).not.toHaveBeenCalled()

  await closeChanges()
  // 닫은 화면의 히스토리 항목을 거둔 뒤에 돌아온다
  await settle()
  await comeBack()
  expect(reload).toHaveBeenCalledTimes(1)
})

// 브라우저는 아직 끝나지 않은 새로고침을 뒤로 가기에 그만둔다
test('취소된 새로고침은 잃을 것이 없으면 다시 한다', async () => {
  await opened()
  moveMain()
  await comeBack()
  await pressBack()
  expect(reload).toHaveBeenCalledTimes(2)
})

test('취소된 사이에 글을 쳤으면 다시 새로고침하지 않는다', async () => {
  const view = await opened()
  moveMain()
  await comeBack()
  type(view, '// 이어서')
  await pressBack()
  expect(reload).toHaveBeenCalledTimes(1)
})
