// 변경 화면을 닫은 뒤에 되돌리기가 실패하면 작업 공간에서 알린다
import { waitFor } from '@testing-library/react'
import { listDrafts } from '../store/db'
import {
  A,
  alerts,
  button,
  closeChanges,
  discard,
  editedA,
  editorWith,
  leavePage,
  openApp,
  openChanges,
  settle,
  stallDrafts,
  type,
} from './test-changes'

const FAILED = 'A.java 파일을 되돌리지 못했어요. 고친 내용은 그대로 있어요. 변경 화면에서 다시 되돌려 주세요'

function breakDelete() {
  return vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(() => {
    throw new DOMException('실패', 'UnknownError')
  })
}

async function openedWithChanges() {
  await openApp({ open: A, drafts: [editedA] })
  await editorWith(editedA.text)
  await openChanges()
}

/** 되돌리기를 누르고, 끝나기 전에 변경 화면을 닫는다 */
async function discardAndClose(breakIt: () => void) {
  const release = await stallDrafts()
  await discard('A.java')
  await closeChanges()
  breakIt()
  release()
  await settle()
}

test('화면을 닫은 뒤에 지우지 못하면 알리고, 그 자리에서 다시 버리는 버튼은 두지 않는다', async () => {
  await openedWithChanges()
  await discardAndClose(breakDelete)

  expect(alerts()).toEqual([FAILED])
  expect(button('다시 시도')).toBeNull()
  await editorWith(editedA.text)
})

test('그 파일을 손으로 원래대로 고치면 알림이 사라진다', async () => {
  await openedWithChanges()
  let broken!: ReturnType<typeof breakDelete>
  await discardAndClose(() => (broken = breakDelete()))
  broken.mockRestore()
  const view = await editorWith(editedA.text)
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'class A {}\n' } })
  leavePage()

  await waitFor(() => expect(alerts()).toEqual([]))
})

test('손으로 되돌려 사라진 알림은 그 파일을 다시 고쳐도 돌아오지 않는다', async () => {
  await openedWithChanges()
  let broken!: ReturnType<typeof breakDelete>
  await discardAndClose(() => (broken = breakDelete()))
  broken.mockRestore()
  const view = await editorWith(editedA.text)
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'class A {}\n' } })
  leavePage()
  await waitFor(() => expect(alerts()).toEqual([]))

  type(view, '// 새 일')
  leavePage()
  await waitFor(async () => expect(await listDrafts('me/apco', 'main')).toHaveLength(1))
  await settle()
  expect(alerts()).toEqual([])
})

test('화면을 닫은 뒤에 초안을 읽지 못해도 알린다', async () => {
  await openApp({ open: A, drafts: [editedA] })
  const view = await editorWith(editedA.text)
  await openChanges()
  const release = await stallDrafts()
  // 저장이 먼저 줄을 서서, 되돌리기가 초안을 읽기 전에 화면을 닫을 수 있다
  type(view, '// 더')
  leavePage()
  await discard('A.java')
  await closeChanges()
  vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementationOnce(() => {
    throw new DOMException('실패', 'UnknownError')
  })
  release()

  await waitFor(() => expect(alerts()).toEqual([FAILED]))
  await editorWith(`${editedA.text}// 더`)
})

test('알림은 변경 화면을 열면 사라진다. 거기서 다시 되돌린다', async () => {
  await openedWithChanges()
  let broken!: ReturnType<typeof breakDelete>
  await discardAndClose(() => (broken = breakDelete()))
  broken.mockRestore()

  await openChanges()
  expect(alerts()).toEqual([])
  await closeChanges()
  expect(alerts()).toEqual([])
  await openChanges()
  await discard('A.java')
  await editorWith('class A {}\n')
  expect(alerts()).toEqual([])
})

test('변경 화면이 열려 있으면 거기서만 알린다', async () => {
  await openedWithChanges()
  breakDelete()
  await discard('A.java')
  await waitFor(() => expect(alerts()).toEqual(['문제가 생겼어요']))
  await closeChanges()
  expect(alerts()).toEqual([])
})
