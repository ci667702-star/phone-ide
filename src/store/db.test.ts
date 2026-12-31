import { forceCloseDatabase } from 'fake-indexeddb'
import {
  branchesWithDrafts,
  clearToken,
  deleteDraft,
  deleteSent,
  forgetBranches,
  getLastWorkspace,
  getSent,
  getToken,
  getWorkspace,
  listDrafts,
  putDraft,
  putSent,
  saveWorkspace,
  setToken,
  settleCommit,
  type Draft,
  type SavedWorkspace,
  type SentCommit,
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
// 커밋하기 전의 작업 공간
const main: SavedWorkspace = { ...same, tree: { ...same.tree, headSha: 'c1', treeSha: 't1' } }
const sentCommit: SentCommit = { drafts: [d], next, message: '고침', isNew: true }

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

test('새로 만든 브랜치와 이름이 같은 옛 작업 공간이 폰에 있으면 바꾼다', async () => {
  await saveWorkspace({ ...next, tree: { ...next.tree, headSha: 'c0', treeSha: 't0' } })
  await putDraft(d)
  expect(await settleCommit([d], next)).toEqual({ moved: true, outdated: [] })
  expect(await getWorkspace('me/app', 'phone/x')).toEqual(next)
})

test('커밋 중에 더 쓴 내용은 새 브랜치로 옮겨진다', async () => {
  await putDraft({ ...d, text: 'bc' })
  await settleCommit([d], next)
  expect(await listDrafts('me/app', 'main')).toEqual([])
  expect(await listDrafts('me/app', 'phone/x')).toEqual([{ ...d, branch: 'phone/x', baseText: 'b', text: 'bc' }])
})

test('커밋 중에 되돌리고 새로 쓴 내용도 커밋한 내용이 기준이 된다', async () => {
  await putDraft({ ...d, id: 2, text: 'bc' })
  expect(await settleCommit([{ ...d, id: 1 }], next)).toEqual({ moved: true, outdated: [] })
  expect(await listDrafts('me/app', 'phone/x')).toEqual([
    { ...d, id: 2, branch: 'phone/x', baseText: 'b', text: 'bc' },
  ])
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

test('답을 받지 못한 커밋은 초안이 있던 브랜치마다, 나중에 보낸 것부터 모두 남는다', async () => {
  const later = { ...sentCommit, message: '다시 보냄' }
  const dev = { ...main, branch: 'dev' }
  await putSent(main, [sentCommit])
  await putSent(main, [later, sentCommit])
  await putSent(dev, [sentCommit])
  expect(await getSent(main)).toEqual([later, sentCommit])
  await deleteSent(main)
  expect(await getSent(main)).toEqual([])
  expect(await getSent(dev)).toEqual([sentCommit])
  expect(await getSent({ ...dev, repo: 'me/app2' })).toEqual([])
})

test('커밋을 정리하면 그 기록도 함께 지워진다. 정리하지 못하면 남는다', async () => {
  const dev = { ...main, branch: 'dev' }
  await putDraft(d)
  await putSent(main, [sentCommit])
  await putSent(dev, [sentCommit])
  await expect(settleCommit([d], { ...next, extra: () => {} } as SavedWorkspace)).rejects.toThrow()
  expect(await getSent(main)).toEqual([sentCommit])

  await settleCommit([d], next)
  expect(await getSent(main)).toEqual([])
  expect(await getSent(dev)).toEqual([sentCommit])
})

describe('나중에 찾은 커밋을 정리하면', () => {
  test('그사이 손으로 되돌린 파일은 변경으로 만들지 않고, 옛 내용이 보이지 않게 닫으라고 알려준다', async () => {
    const more = { ...d, path: 'B.java' }
    const dropped = { ...d, path: 'C.java', baseText: null }
    await putDraft({ ...more, text: 'bc' })
    expect(await settleCommit([d, more, dropped], next, true)).toEqual({ moved: true, outdated: ['A.java'] })
    expect(await listDrafts('me/app', 'main')).toEqual([])
    expect(await listDrafts('me/app', 'phone/x')).toEqual([{ ...more, branch: 'phone/x', baseText: 'b', text: 'bc' }])
    expect(await getLastWorkspace()).toEqual(next)
  })

  test('지금 브랜치에 올라간 커밋이면, 폰도 그 커밋으로 옮긴다', async () => {
    await saveWorkspace(main)
    await putDraft({ ...d, text: 'bc' })
    expect(await settleCommit([d], same, true)).toEqual({ moved: true, outdated: [] })
    expect(await getLastWorkspace()).toEqual(same)
    expect(await listDrafts('me/app', 'main')).toEqual([{ ...d, baseText: 'b', text: 'bc' }])
  })

  test('그 브랜치에 따로 쓴 글이 있으면 옮기지 않는다. 올라간 그대로인 초안만 지운다', async () => {
    const theirs = { ...next, tree: { ...next.tree, headSha: 'c3', treeSha: 't3' } }
    const own = { ...d, branch: 'phone/x', baseText: 'x', text: '따로 쓴 글' }
    await saveWorkspace(theirs)
    await putDraft(own)
    await saveWorkspace(main)
    const more = { ...d, path: 'B.java' }
    const undone = { ...d, path: 'C.java' }
    const other = { ...d, path: 'D.java' }
    for (const draft of [d, { ...more, text: 'bc' }, other]) await putDraft(draft)
    await putSent(main, [sentCommit])

    expect(await settleCommit([d, more, undone], next, true)).toEqual({ moved: false, outdated: ['A.java'] })
    expect(await listDrafts('me/app', 'phone/x')).toEqual([own])
    expect(await getWorkspace('me/app', 'phone/x')).toEqual(theirs)
    expect(await listDrafts('me/app', 'main')).toEqual([{ ...more, text: 'bc' }, other])
    expect(await getLastWorkspace()).toEqual(main)
    expect(await getSent(main)).toEqual([])
  })

  test.each([
    ['새 브랜치', next],
    ['지금 브랜치', same],
  ])('되돌린 뒤에 새로 쓴 글이 있으면 옮기지 않고, 그 글의 기준도 바꾸지 않는다: %s에 올라간 커밋', async (_, to) => {
    const undone = { ...d, id: 1 }
    const rewritten = { ...d, id: 2, text: '새로 쓴 글' }
    const more = { ...d, id: 3, path: 'B.java' }
    const done = { ...d, id: 4, path: 'C.java' }
    await saveWorkspace(main)
    for (const draft of [rewritten, { ...more, text: 'bc' }, done]) await putDraft(draft)
    await putSent(main, [sentCommit])

    expect(await settleCommit([undone, more, done], to, true)).toEqual({ moved: false, outdated: ['C.java'] })
    expect(await listDrafts('me/app', 'main')).toEqual([rewritten, { ...more, text: 'bc' }])
    expect(await listDrafts('me/app', 'phone/x')).toEqual([])
    expect(await getLastWorkspace()).toEqual(main)
    expect(await getSent(main)).toEqual([])
  })

  test.each([
    ['다른 커밋이면 옮기지 않는다. 그쪽이 더 새것이다', 'c3', false],
    ['바로 이 커밋이면 옮긴다', 'c2', true],
  ])('폰이 아는 그 브랜치의 커밋이 %s', async (_, headSha, moved) => {
    const known = { ...next, tree: { ...next.tree, headSha } }
    await saveWorkspace(known)
    await saveWorkspace(main)
    await putDraft(d)
    await putSent(main, [sentCommit])
    expect(await settleCommit([d], next, true)).toEqual({ moved, outdated: moved ? [] : ['A.java'] })
    expect(await getWorkspace('me/app', 'phone/x')).toEqual(known)
    expect(await getLastWorkspace()).toEqual(moved ? next : main)
    expect(await listDrafts('me/app', 'main')).toEqual([])
    expect(await getSent(main)).toEqual([])
  })

  test.each([
    ['첫 버전에서 쓰던 초안을 되돌리고 새로 썼으면 옮기지 않는다', d, { ...d, id: 1, text: '새로 쓴 글' }, false],
    ['첫 버전에서 쓰던 초안을 이어 썼으면 옮긴다', d, { ...d, text: 'bc' }, true],
    ['되돌렸다가 올라간 그대로 다시 썼으면 옮긴다', { ...d, id: 1 }, { ...d, id: 2 }, true],
  ])('%s', async (_, committed, now, moved) => {
    await putDraft(now)
    expect(await settleCommit([committed], next, true)).toEqual({ moved, outdated: [] })
  })
})

describe('깃허브에 없는 브랜치의 작업 공간', () => {
  const at = (branch: string, repo = 'me/app'): SavedWorkspace => ({ ...main, repo, branch })
  /** 이 가운데 폰에 남은 것. '레포 브랜치'로 적는다 */
  async function remaining(all: SavedWorkspace[]) {
    const found = await Promise.all(all.map(({ repo, branch }) => getWorkspace(repo, branch)))
    return found.flatMap((saved) => (saved ? [`${saved.repo} ${saved.branch}`] : []))
  }

  test('초안이나 보낸 커밋이 있거나 마지막에 연 것은 남기고 지운다. 다른 레포는 건드리지 않는다', async () => {
    const all = [
      ...['alive', 'gone', '없어진/것', 'written', 'sent'].map((branch) => at(branch)),
      at('gone', 'me/ap'),
      at('gone', 'me/app2'),
      at('last'),
    ]
    for (const workspace of all) await saveWorkspace(workspace)
    await putDraft({ ...d, branch: 'written' })
    await putSent(at('sent'), [sentCommit])
    await forgetBranches('me/app', ['alive', 'never opened'])
    expect(await remaining(all)).toEqual([
      'me/app alive',
      'me/app written',
      'me/app sent',
      'me/ap gone',
      'me/app2 gone',
      'me/app last',
    ])
    expect(await getLastWorkspace()).toEqual(at('last'))
    expect(await listDrafts('me/app', 'written')).toHaveLength(1)
    expect(await getSent(at('sent'))).toEqual([sentCommit])
  })

  test('다른 레포의 초안, 보낸 커밋, 마지막에 연 브랜치는 이름이 같아도 이 레포의 것이 아니다', async () => {
    const all = [at('written'), at('sent'), at('last'), at('last', 'me/app2')]
    for (const workspace of all) await saveWorkspace(workspace)
    await putDraft({ ...d, repo: 'me/app2', branch: 'written' })
    await putSent(at('sent', 'me/app2'), [sentCommit])
    await forgetBranches('me/app', [])
    expect(await remaining(all)).toEqual(['me/app2 last'])
  })

  test('연 적이 없는 레포여도 괜찮다', async () => {
    await forgetBranches('me/app', ['main'])
    expect(await getLastWorkspace()).toBeNull()
  })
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
    const request = indexedDB.open('phone-ide', 3)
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

/** 첫 버전의 앱이 쓰던 저장소 */
async function useVersion1() {
  await deleteDatabase()
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('phone-ide', 1)
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore('token').put('t', 'only')
      db.createObjectStore('last').put(['me/app', 'main'], 'only')
      db.createObjectStore('workspaces', { keyPath: ['repo', 'branch'] }).put(main)
      db.createObjectStore('drafts', { keyPath: ['repo', 'branch', 'path'] }).put(d)
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      request.result.close()
      resolve()
    }
  })
}

test('첫 버전에서 쓰던 토큰, 작업 공간, 초안은 그대로고, 보낸 커밋도 적을 수 있다', async () => {
  await useVersion1()
  expect(await getToken()).toBe('t')
  expect(await getLastWorkspace()).toEqual(main)
  expect(await listDrafts('me/app', 'main')).toEqual([d])
  await putSent(main, [sentCommit])
  expect(await getSent(main)).toEqual([sentCommit])
  await settleCommit([d], next)
  expect(await getLastWorkspace()).toEqual(next)
  expect(await listDrafts('me/app', 'main')).toEqual([])
})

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
