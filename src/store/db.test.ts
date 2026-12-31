import { forceCloseDatabase } from 'fake-indexeddb'
import {
  branchesWithDrafts,
  clearToken,
  deleteDraft,
  getLastWorkspace,
  getToken,
  getWorkspace,
  listDrafts,
  putDraft,
  saveWorkspace,
  setToken,
  settleCommit,
  type Draft,
  type SavedWorkspace,
} from './db'

const d: Draft = { repo: 'me/app', branch: 'main', path: 'A.java', mode: '100644', baseText: 'a', text: 'b' }
const next: SavedWorkspace = {
  repo: 'me/app',
  branch: 'phone/x',
  defaultBranch: 'main',
  tree: { headSha: 'c2', treeSha: 't2', entries: [], blocked: [], truncated: false },
}
// 지금 브랜치에 바로 커밋한 경우
const same: SavedWorkspace = { ...next, branch: 'main' }

test('저장한 것이 없으면 비어 있다', async () => {
  expect(await getToken()).toBeNull()
  expect(await getWorkspace('me/app', 'main')).toBeNull()
  expect(await getLastWorkspace()).toBeNull()
  expect(await listDrafts('me/app', 'main')).toEqual([])
})

test('작업 공간은 레포와 브랜치마다 남고, 마지막으로 저장한 것을 기억한다', async () => {
  await saveWorkspace(same)
  await saveWorkspace(next)
  expect(await getWorkspace('me/app', 'main')).toEqual(same)
  expect(await getWorkspace('me/app', 'phone/x')).toEqual(next)
  expect(await getLastWorkspace()).toEqual(next)
  await saveWorkspace(same)
  expect(await getLastWorkspace()).toEqual(same)
})

test('원래 내용으로 되돌리면 초안이 사라진다', async () => {
  await putDraft(d)
  await putDraft({ ...d, text: 'a' })
  expect(await listDrafts('me/app', 'main')).toEqual([])
})

test('빈 새 파일도 초안으로 남는다', async () => {
  const empty = { ...d, baseText: null, text: '' }
  await putDraft(empty)
  expect(await listDrafts('me/app', 'main')).toEqual([empty])
})

test('초안은 경로순으로 나온다', async () => {
  for (const path of ['src/b.ts', '한글.md', 'README.md', 'src/a.ts']) await putDraft({ ...d, path })
  expect((await listDrafts('me/app', 'main')).map((x) => x.path)).toEqual([
    'README.md',
    'src/a.ts',
    'src/b.ts',
    '한글.md',
  ])
})

test('이름이 앞부분만 같은 레포나 브랜치의 초안은 섞이지 않는다', async () => {
  const all = [d, { ...d, branch: 'main2' }, { ...d, repo: 'me/app2' }]
  for (const draft of all) await putDraft(draft)
  for (const draft of all) expect(await listDrafts(draft.repo, draft.branch)).toEqual([draft])
  expect(await listDrafts('me/ap', 'main')).toEqual([])
  expect(await listDrafts('me/app', 'mai')).toEqual([])
})

test('초안이 있는 이 레포의 브랜치만, 한 번씩 알려준다', async () => {
  const all = [
    d,
    { ...d, path: 'B.java' },
    { ...d, branch: '기능/할인' },
    { ...d, branch: '되돌림', text: 'a' },
    { ...d, repo: 'me/ap', branch: 'x' },
    { ...d, repo: 'me/app2', branch: 'y' },
  ]
  for (const draft of all) await putDraft(draft)
  expect(await branchesWithDrafts('me/app')).toEqual(['main', '기능/할인'])
  expect(await branchesWithDrafts('me/ap2')).toEqual([])
})

test('커밋한 초안은 지워진다', async () => {
  await putDraft(d)
  await settleCommit([d], next)
  expect(await listDrafts('me/app', 'main')).toEqual([])
  expect(await listDrafts('me/app', 'phone/x')).toEqual([])
  expect(await getWorkspace('me/app', 'phone/x')).toEqual(next)
  expect(await getLastWorkspace()).toEqual(next)
})

test('커밋 중에 더 쓴 내용은 새 브랜치로 옮겨진다', async () => {
  await putDraft({ ...d, text: 'bc' })
  await settleCommit([d], next)
  expect(await listDrafts('me/app', 'main')).toEqual([])
  expect(await listDrafts('me/app', 'phone/x')).toEqual([{ ...d, branch: 'phone/x', baseText: 'b', text: 'bc' }])
})

test('커밋 중에 새로 고친 다른 파일은 그대로 새 브랜치로 옮겨진다', async () => {
  const other = { ...d, path: 'B.java', baseText: 'x', text: 'y' }
  const added = { ...d, path: 'C.java', baseText: null, text: '' }
  await putDraft(d)
  await putDraft(other)
  await putDraft(added)
  await settleCommit([d], next)
  expect(await listDrafts('me/app', 'main')).toEqual([])
  expect(await listDrafts('me/app', 'phone/x')).toEqual([
    { ...other, branch: 'phone/x' },
    { ...added, branch: 'phone/x' },
  ])
})

test('커밋 중에 원래대로 되돌린 파일은 되돌리는 초안이 된다', async () => {
  await putDraft(d)
  await putDraft({ ...d, text: 'a' })
  await settleCommit([d], next)
  expect(await listDrafts('me/app', 'main')).toEqual([])
  expect(await listDrafts('me/app', 'phone/x')).toEqual([{ ...d, branch: 'phone/x', baseText: 'b', text: 'a' }])
})

test('커밋 중에 버린 새 파일은 아무것도 남기지 않는다', async () => {
  await settleCommit([{ ...d, baseText: null }], next)
  expect(await listDrafts('me/app', 'main')).toEqual([])
  expect(await listDrafts('me/app', 'phone/x')).toEqual([])
})

test('지금 브랜치에 커밋해도 경우마다 똑같이 정리된다', async () => {
  const sent = ['done', 'more', 'reverted', 'dropped'].map((path) => ({
    ...d,
    path,
    baseText: path === 'dropped' ? null : 'a',
  }))
  const [done, more, reverted] = sent
  const other = { ...d, path: 'other' }
  await putDraft(done)
  await putDraft({ ...more, text: 'bc' })
  await putDraft(other)
  await settleCommit(sent, same)
  expect(await listDrafts('me/app', 'main')).toEqual([
    { ...more, baseText: 'b', text: 'bc' },
    other,
    { ...reverted, baseText: 'b', text: 'a' },
  ])
  expect(await getLastWorkspace()).toEqual(same)
})

test('커밋 정리는 다른 레포와 브랜치의 초안을 건드리지 않는다', async () => {
  const others = [
    { ...d, branch: 'main2' },
    { ...d, repo: 'me/app2' },
  ]
  for (const draft of [d, ...others]) await putDraft(draft)
  await settleCommit([d], next)
  for (const draft of others) expect(await listDrafts(draft.repo, draft.branch)).toEqual([draft])
})

test('커밋 정리와 동시에 시작한 입력도 사라지지 않는다', async () => {
  await putDraft(d)
  const settled = settleCommit([d], same)
  const typed = putDraft({ ...d, baseText: 'b', text: 'bc' })
  await Promise.all([settled, typed])
  expect(await listDrafts('me/app', 'main')).toEqual([{ ...d, baseText: 'b', text: 'bc' }])
})

test('저장에 실패하면 오류를 낸다', async () => {
  await expect(putDraft({ ...d, extra: () => {} } as Draft)).rejects.toThrow()
})

test('커밋 정리가 중간에 실패하면 아무것도 바뀌지 않는다', async () => {
  const other = { ...d, path: 'B.java' }
  await saveWorkspace(same)
  await putDraft(d)
  await putDraft(other)
  const broken = { ...next, extra: () => {} } as SavedWorkspace
  await expect(settleCommit([d], broken)).rejects.toThrow()
  expect(await listDrafts('me/app', 'main')).toEqual([d, other])
  expect(await listDrafts('me/app', 'phone/x')).toEqual([])
  expect(await getLastWorkspace()).toEqual(same)
})

test('로그아웃해도 초안은 남는다', async () => {
  await setToken('t')
  expect(await getToken()).toBe('t')
  await putDraft(d)
  await clearToken()
  expect(await getToken()).toBeNull()
  expect(await listDrafts('me/app', 'main')).toHaveLength(1)
})

test('초안 하나만 지운다. 없는 초안을 지워도 괜찮다', async () => {
  const added = { ...d, path: 'B.java', baseText: null, text: '' }
  const others = [
    { ...added, branch: 'main2' },
    { ...added, repo: 'me/app2' },
  ]
  for (const draft of [d, added, ...others]) await putDraft(draft)
  await deleteDraft('me/app', 'main', 'B.java')
  await deleteDraft('me/app', 'main', 'B.java')
  expect(await listDrafts('me/app', 'main')).toEqual([d])
  for (const draft of others) expect(await listDrafts(draft.repo, draft.branch)).toEqual([draft])
})

afterEach(() => {
  vi.restoreAllMocks()
})

// 새로고침하면 끝나지 않은 트랜잭션은 버려지므로, 요청한 자리에서 바로 commit해야 한다
test.each([
  ['초안 저장', 'put', () => putDraft(d)],
  ['되돌린 초안 저장', 'delete', () => putDraft({ ...d, text: 'a' })],
  ['초안 지우기', 'delete', () => deleteDraft('me/app', 'main', 'A.java')],
] as const)('%s는 요청이 끝나기를 기다리지 않고 commit한다', async (_, method, write) => {
  const request = vi.spyOn(IDBObjectStore.prototype, method)
  let stateAtCommit: string | undefined
  const commit = IDBTransaction.prototype.commit
  vi.spyOn(IDBTransaction.prototype, 'commit').mockImplementation(function (this: IDBTransaction) {
    stateAtCommit = (request.mock.results[0]?.value as IDBRequest | undefined)?.readyState
    commit.call(this)
  })
  await write()
  expect(stateAtCommit).toBe('pending')
})

test('작업 공간 저장 요청이 실패하면 거절만 하고 남는 거절이 없다', async () => {
  await saveWorkspace(next)
  // 같은 키에 add하면 요청이 나중에 실패한다
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (this: IDBObjectStore, value) {
    return this.add(value)
  })
  await expect(saveWorkspace(next)).rejects.toThrow()
  await new Promise((resolve) => setTimeout(resolve, 10))
})

function upgradeElsewhere() {
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('phone-ide', 2)
    request.onblocked = () => reject(new Error('예전 연결이 새 버전을 막고 있다'))
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      request.result.close()
      resolve()
    }
  })
}

function deleteDatabase() {
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase('phone-ide')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve()
  })
}

test('브라우저가 연결을 끊으면 다시 연다', async () => {
  const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction')
  await setToken('t')
  forceCloseDatabase(transaction.mock.contexts[0] as Parameters<typeof forceCloseDatabase>[0])
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(await getToken()).toBe('t')
})

test('새 버전이 열리면 연결을 내주고, 열기에 실패한 뒤에는 다시 연다', async () => {
  await setToken('t')
  await upgradeElsewhere()
  // 이 코드는 예전 버전이라 열지 못한다
  await expect(getToken()).rejects.toMatchObject({ name: 'VersionError' })
  await deleteDatabase()
  expect(await getToken()).toBeNull()
})
