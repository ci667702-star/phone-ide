// 새로고침하거나 다른 탭에 넘기기 전에 부르는 saveEverything. 앱의 진짜 커밋을 거친다
import { screen, waitFor } from '@testing-library/react'
import { NetworkError } from '../github/client'
import {
  A,
  breakStorage,
  changesScreen,
  commitButton,
  committedTo,
  editedA,
  editorWith,
  fill,
  findButton,
  gh,
  hold,
  intercept,
  newBranch,
  openApp,
  openChanges,
  readyToCommit,
  restartApp,
  sent,
  settle,
  tap,
  type,
  UNCONFIRMED,
  user,
} from '../screens/test-changes'
import { getLastWorkspace, listDrafts } from '../store/db'
import { saveEverything, trackJob } from './autosave'

const UNSETTLED = '커밋은 올라갔는데 폰에 저장하지 못했어요. 이 화면을 닫지 마세요'

/** saveEverything을 부른다. 아직 기다리는 중이면 state가 '기다림'이다 */
function startSaving() {
  const saving = { state: '기다림' }
  saveEverything().then(
    () => (saving.state = '끝남'),
    () => (saving.state = '거절됨'),
  )
  return saving
}

const stored = async (branch: string) => (await listDrafts('me/apco', branch)).map(({ baseText, text }) => [baseText, text])

test('하던 일이 없으면 친 글만 저장하고 끝난다', async () => {
  await openApp({ open: A })
  type(await editorWith('class A {}\n'), '// 고침')
  const saving = startSaving()
  await settle()
  expect(saving.state).toBe('끝남')
  expect(await stored('main')).toEqual([['class A {}\n', 'class A {}\n// 고침']])
})

test('올리는 중인 커밋이 폰에 정리되고, 그동안 친 글까지 저장한 뒤에 끝난다', async () => {
  const view = await readyToCommit()
  await fill(newBranch(), 'feat/a')
  const release = hold('POST git/refs')
  await user.click(commitButton())
  const saving = startSaving()
  await settle()
  expect(saving.state).toBe('기다림')

  type(view, '// 올리는 동안')
  release()
  await committedTo('feat/a')
  await waitFor(() => expect(saving.state).toBe('끝남'))
  expect((await getLastWorkspace())?.branch).toBe('feat/a')
  expect(await stored('main')).toEqual([])
  expect(await stored('feat/a')).toEqual([[editedA.text, `${editedA.text}// 올리는 동안`]])
})

test('친 글은 커밋이 끝나기를 기다리지 않고 바로 저장한다. 기다리는 동안 다른 탭에 뺏길 수 있다', async () => {
  const view = await readyToCommit()
  const release = hold('POST git/refs')
  await user.click(commitButton())
  await settle()
  type(view, '// 방금 친 글')
  const saving = startSaving()
  await settle()
  expect(await stored('main')).toEqual([['class A {}\n', `${editedA.text}// 방금 친 글`]])
  expect(saving.state).toBe('기다림')
  release()
  await waitFor(() => expect(saving.state).toBe('끝남'))
})

test('커밋이 실패하거나 올라갔는지 몰라도 기다리기를 끝낸다. 고친 내용은 폰에 있다', async () => {
  await readyToCommit()
  let fail = () => {}
  intercept('POST git/refs', () => new Promise((_, reject) => (fail = () => reject(new NetworkError()))))
  await user.click(commitButton())
  const saving = startSaving()
  await settle()
  expect(saving.state).toBe('기다림')
  fail()
  await screen.findByText(UNCONFIRMED)
  await waitFor(() => expect(saving.state).toBe('끝남'))
  expect(await stored('main')).toEqual([['class A {}\n', editedA.text]])
})

/** 폰의 이 저장소들에는 쓰지 못하게 한 채로 feat/a에 커밋한다 */
async function commitWithBroken(...stores: string[]) {
  await readyToCommit()
  await fill(newBranch(), 'feat/a')
  const broken = stores.map(breakStorage)
  await user.click(commitButton())
  return () => broken.reverse().forEach((spy) => spy.mockRestore())
}

test('올라간 커밋을 정리하지도, 적어 두지도 못했으면 거절된다. 다시 열면 또 커밋하게 된다. 정리한 뒤에는 끝난다', async () => {
  const repair = await commitWithBroken('sent', 'workspaces')
  await screen.findByText(UNSETTLED)
  await expect(saveEverything()).rejects.toThrow()

  repair()
  await tap('다시 시도')
  await committedTo('feat/a')
  await expect(saveEverything()).resolves.toBeUndefined()
})

test('정리하지 못했어도 적어 두었으면 끝난다. 다시 열면 그 커밋을 찾아 정리한다', async () => {
  const repair = await commitWithBroken('workspaces')
  await screen.findByText(UNSETTLED)
  await expect(saveEverything()).resolves.toBeUndefined()

  repair()
  restartApp()
  await openChanges('커밋 결과')
  await committedTo('feat/a')
  expect(sent('POST git/commits')).toHaveLength(1)
})

test('올라갔는지 모르는 커밋을 적어 두지 못했으면 거절된다. 확인하고 나면 끝난다', async () => {
  gh.loseNextAnswer(new NetworkError())
  await commitWithBroken('sent')
  await screen.findByText(UNCONFIRMED)
  await expect(saveEverything()).rejects.toThrow()
  await tap('다시 시도')
  await committedTo('feat/a')
  await expect(saveEverything()).resolves.toBeUndefined()
})

test('지난 커밋을 확인하는 중이면 기다리지 않는다. 다시 열면 또 확인한다', async () => {
  gh.loseNextAnswer(new NetworkError())
  await commitWithBroken()
  await screen.findByText(UNCONFIRMED)
  const release = hold('GET git/ref/heads/feat/a')
  restartApp()
  await editorWith(editedA.text)
  await waitFor(() => expect(sent('GET git/ref/heads/feat/a')).toHaveLength(1))
  await expect(saveEverything()).resolves.toBeUndefined()
  expect(changesScreen()).toBeNull()
  release()
  await findButton('커밋 결과')
})

test('친 글을 저장하지 못하면 커밋을 기다리지 않고 거절된다', async () => {
  const view = await readyToCommit()
  await fill(newBranch(), 'feat/a')
  const release = hold('POST git/refs')
  await user.click(commitButton())
  await settle()
  const broken = breakStorage('drafts')
  type(view, '// 여기에만 있다')
  const saving = startSaving()
  await waitFor(() => expect(saving.state).toBe('거절됨'))
  broken.mockRestore()
  release()
  await committedTo('feat/a')
})

test('PR을 만드는 중이어도 기다린다', async () => {
  await readyToCommit({ branch: 'phone/x' })
  await user.click(commitButton())
  await committedTo('phone/x')
  const release = hold('POST pulls')
  await tap('PR 만들기')
  const saving = startSaving()
  await settle()
  expect(saving.state).toBe('기다림')
  release()
  await screen.findByRole('link', { name: 'PR 보기' })
  await waitFor(() => expect(saving.state).toBe('끝남'))
})

test('기다리는 동안 새로 시작한 일도 기다린다', async () => {
  let failFirst = () => {}
  let finishSecond = () => {}
  let current: Promise<void> | null = new Promise((_, reject) => (failFirst = () => reject(new Error('실패'))))
  onTestFinished(trackJob(() => current))
  const saving = startSaving()
  await settle()
  current = new Promise((resolve) => (finishSecond = resolve))
  // 실패로 끝난 일도 끝난 일이다
  failFirst()
  await settle()
  expect(saving.state).toBe('기다림')
  current = null
  finishSecond()
  await settle()
  expect(saving.state).toBe('끝남')
})
