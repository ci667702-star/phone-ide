import { getLastWorkspace, listDrafts, putDraft, type Draft, type SavedWorkspace } from './db'
import { createDraftSession } from './session'

const d: Draft = { repo: 'me/app', branch: 'main', path: 'A.java', mode: '100644', baseText: 'a', text: 'b' }
const main: SavedWorkspace = {
  repo: 'me/app',
  branch: 'main',
  defaultBranch: 'main',
  tree: { headSha: 'c1', treeSha: 't1', entries: [], blocked: [], truncated: false },
}
const next: SavedWorkspace = { ...main, branch: 'phone/x', tree: { ...main.tree, headSha: 'c2', treeSha: 't2' } }
// 저장할 수 없는 값이라 settleCommit이 실패한다
const broken = { ...next, extra: () => {} } as SavedWorkspace

const file = { path: 'A.java', mode: '100644', baseText: 'a' }
const added = { path: 'N.java', mode: '100644', baseText: null }

function start() {
  const s = createDraftSession(main)
  s.open(file, main)
  return s
}

test('정리하는 사이에 온 저장은 새 브랜치에 적힌다', async () => {
  const s = start()
  await s.save('A.java', 'b')
  await Promise.all([s.settle([d], next), s.save('A.java', 'bc')])
  expect(await listDrafts('me/app', 'main')).toEqual([])
  expect(await listDrafts('me/app', 'phone/x')).toEqual([{ ...d, branch: 'phone/x', baseText: 'b', text: 'bc' }])
  expect(s.workspace()).toEqual(next)
})

test('정리 뒤 커밋한 내용 그대로 저장하면 초안이 없다', async () => {
  const s = start()
  await s.save('A.java', 'b')
  await s.settle([d], next)
  await s.save('A.java', 'b')
  expect(await listDrafts('me/app', 'phone/x')).toEqual([])
})

test('저장, 버리기, 정리는 부른 순서대로 실행된다', async () => {
  const s = start()
  await Promise.all([s.save('A.java', 'b'), s.discard('A.java')])
  expect(await listDrafts('me/app', 'main')).toEqual([])
  await Promise.all([s.discard('A.java'), s.save('A.java', 'b')])
  expect(await listDrafts('me/app', 'main')).toEqual([d])
  await Promise.all([s.settle([d], next), s.discard('A.java')])
  expect(await listDrafts('me/app', 'phone/x')).toEqual([])
})

test('기준 내용은 부를 때가 아니라 실행될 때 것을 쓴다', async () => {
  const s = start()
  const saved = s.save('A.java', 'z')
  s.open({ ...file, mode: '100755', baseText: 'y' }, main)
  await saved
  expect(await listDrafts('me/app', 'main')).toEqual([{ ...d, mode: '100755', baseText: 'y', text: 'z' }])
})

test('앞선 저장이 실패해도 다음 저장은 된다', async () => {
  const s = start()
  s.open({ ...added, mode: (() => {}) as unknown as string }, main)
  const failed = s.save('N.java', 'x')
  const saved = s.save('A.java', 'b')
  await expect(failed).rejects.toThrow()
  await saved
  expect(await listDrafts('me/app', 'main')).toEqual([d])
})

test('실패를 받지 않아도 처리 안 된 거절이 남지 않는다', async () => {
  const s = start()
  s.save('none', 'x')
  await s.save('A.java', 'b')
  // 처리 안 된 거절이 있으면 vitest가 이 틈에 알아채고 실패시킨다
  await new Promise((resolve) => setTimeout(resolve, 10))
})

test('정리에 실패하면 작업 공간과 기준 내용이 그대로다', async () => {
  const s = start()
  await s.save('A.java', 'b')
  await expect(s.settle([d], broken)).rejects.toThrow()
  expect(s.workspace()).toEqual(main)
  expect(await getLastWorkspace()).toBeNull()
  await s.save('A.java', 'bc')
  expect(await listDrafts('me/app', 'main')).toEqual([{ ...d, text: 'bc' }])
  await s.save('A.java', 'a')
  expect(await listDrafts('me/app', 'main')).toEqual([])
})

test('새 파일을 버리면 초안이 사라진다', async () => {
  const s = start()
  s.open(added, main)
  await s.save('N.java', 'x')
  await s.discard('N.java')
  await expect(s.save('N.java', 'xy')).rejects.toThrow(Error)
  expect(await listDrafts('me/app', 'main')).toEqual([])
})

test('새 파일을 버리자마자 다시 만들면 저장된다', async () => {
  const s = start()
  s.open(added, main)
  const discarded = s.discard('N.java')
  s.open(added, main)
  await discarded
  await s.save('N.java', 'x')
  expect(await listDrafts('me/app', 'main')).toHaveLength(1)
})

test('커밋된 새 파일은 버려도 계속 고칠 수 있다', async () => {
  const s = start()
  s.open(added, main)
  await s.save('N.java', 'x')
  const sent = await listDrafts('me/app', 'main')
  await Promise.all([s.settle(sent, next), s.discard('N.java')])
  await s.save('N.java', 'xy')
  expect(await listDrafts('me/app', 'phone/x')).toEqual([{ ...sent[0], branch: 'phone/x', baseText: 'x', text: 'xy' }])
})

test('열지 않은 파일을 저장하면 오류를 낸다', async () => {
  const s = createDraftSession(main)
  await expect(s.save('A.java', 'b')).rejects.toThrow(Error)
  expect(await listDrafts('me/app', 'main')).toEqual([])
})

test('열지 않은 파일의 초안도 버릴 수 있다', async () => {
  await putDraft(d)
  await createDraftSession(main).discard('A.java')
  expect(await listDrafts('me/app', 'main')).toEqual([])
})

test('정리 전에 읽은 내용으로는 열 수 없다', async () => {
  const s = start()
  await s.settle([d], next)
  expect(s.open({ ...file, baseText: '옛 내용' }, main)).toBe(false)
  // 거절한 내용은 기준이 되지 않고, 처음 보는 파일도 등록되지 않는다
  await s.save('A.java', 'b')
  expect(await listDrafts('me/app', 'phone/x')).toEqual([])
  expect(s.open(added, main)).toBe(false)
  await expect(s.save('N.java', 'x')).rejects.toThrow(Error)
  expect(s.open(added, s.workspace())).toBe(true)
})

test('내용이 같아도 workspace()가 주는 객체가 아니면 열지 않는다', () => {
  expect(createDraftSession(main).open(file, { ...main })).toBe(false)
})

test('정리가 끝나기 전에는 열 수 있고, 정리가 기준 내용을 바꾼다', async () => {
  const s = createDraftSession(main)
  const settled = s.settle([d], next)
  expect(s.open(file, main)).toBe(true)
  await settled
  await s.save('A.java', 'b')
  expect(await listDrafts('me/app', 'phone/x')).toEqual([])
})

test('drafts는 기다리지 않은 저장까지 담는다', async () => {
  const s = start()
  const saved = s.save('A.java', 'b')
  expect(await s.drafts()).toEqual([d])
  await saved
})

test('drafts는 실행되는 순간의 브랜치를 읽는다', async () => {
  const s = start()
  await s.save('A.java', 'bc')
  const settled = s.settle([d], next)
  expect(await s.drafts()).toEqual([{ ...d, branch: 'phone/x', baseText: 'b', text: 'bc' }])
  await settled
})
