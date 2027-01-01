import {
  getLastWorkspace,
  getWorkspace,
  listDrafts,
  putDraft,
  saveWorkspace,
  type Draft,
  type SavedWorkspace,
  type SentCommit,
} from './db'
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

afterEach(() => {
  vi.restoreAllMocks()
})

test('만들면 가장 먼저 작업 공간을 적고, 마지막 작업 공간으로 삼는다', async () => {
  await saveWorkspace(next)
  await createDraftSession(main).drafts()
  expect(await getLastWorkspace()).toEqual(main)
})

describe('작업 공간을 적지 못하면', () => {
  const older: SavedWorkspace = { ...main, tree: { ...main.tree, headSha: 'c0', treeSha: 't0' } }

  // 초안은 적을 수 있는데 작업 공간만 적지 못한다
  function breakWorkspaces() {
    const { put } = IDBObjectStore.prototype
    return vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
      if (this.name === 'workspaces') throw new DOMException('가득 찼다', 'QuotaExceededError')
      return put.apply(this, args)
    })
  }

  test.each([
    ['아무 커밋도 없으면', null],
    ['다른 커밋이 있으면', older],
  ])('저장소에 %s 초안을 적지 않고, 적을 수 있게 되면 함께 적는다', async (_, stored) => {
    if (stored) await saveWorkspace(stored)
    const broken = breakWorkspaces()
    const s = start()
    await expect(s.save('A.java', 'b')).rejects.toThrow('가득 찼다')
    expect(await listDrafts('me/app', 'main')).toEqual([])
    expect(await getWorkspace('me/app', 'main')).toEqual(stored)

    broken.mockRestore()
    await s.save('A.java', 'b')
    expect(await listDrafts('me/app', 'main')).toMatchObject([d])
    expect(await getLastWorkspace()).toEqual(main)
  })

  test('같은 커밋이 이미 있으면 초안부터 바로 적는다. 화면이 사라지는 중이면 다음 요청을 보낼 틈이 없다', async () => {
    await saveWorkspace(main)
    const broken = breakWorkspaces()
    const s = start()
    await s.drafts()
    broken.mockClear()
    await s.save('A.java', 'b')
    expect((broken.mock.contexts[0] as IDBObjectStore).name).toBe('drafts')
    expect(await listDrafts('me/app', 'main')).toMatchObject([d])
  })

  test('나중에라도 적을 수 있게 되면 마지막 작업 공간으로 삼는다', async () => {
    await saveWorkspace(main)
    await saveWorkspace(next)
    const broken = breakWorkspaces()
    const s = start()
    await s.save('A.java', 'b')
    expect(await getLastWorkspace()).toEqual(next)

    broken.mockRestore()
    await s.save('A.java', 'bc')
    await s.drafts()
    expect(await getLastWorkspace()).toEqual(main)
  })

  test('원래대로 되돌린 글은 적을 것이 없으니 실패가 아니다', async () => {
    breakWorkspaces()
    await start().save('A.java', 'a')
  })
})

test('작업 공간은 한 번만 적는다', async () => {
  const s = start()
  await s.drafts()
  const put = vi.spyOn(IDBObjectStore.prototype, 'put')
  await s.save('A.java', 'b')
  await s.save('A.java', 'bc')
  await s.drafts()
  expect(put.mock.contexts.map((store) => (store as IDBObjectStore).name)).toEqual(['drafts', 'drafts'])
})

test('정리하는 사이에 온 저장은 새 브랜치에 적힌다', async () => {
  const s = start()
  await s.save('A.java', 'b')
  await Promise.all([s.settle([d], next), s.save('A.java', 'bc')])
  expect(await listDrafts('me/app', 'main')).toEqual([])
  expect(await listDrafts('me/app', 'phone/x')).toMatchObject([{ ...d, branch: 'phone/x', baseText: 'b', text: 'bc' }])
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
  expect(await listDrafts('me/app', 'main')).toMatchObject([d])
  await Promise.all([s.settle([d], next), s.discard('A.java')])
  expect(await listDrafts('me/app', 'phone/x')).toEqual([])
})

test('기준 내용은 부를 때가 아니라 실행될 때 것을 쓴다', async () => {
  const s = start()
  const saved = s.save('A.java', 'z')
  s.open({ ...file, mode: '100755', baseText: 'y' }, main)
  await saved
  expect(await listDrafts('me/app', 'main')).toMatchObject([{ ...d, mode: '100755', baseText: 'y', text: 'z' }])
})

test('앞선 저장이 실패해도 다음 저장은 된다', async () => {
  const s = start()
  s.open({ ...added, mode: (() => {}) as unknown as string }, main)
  const failed = s.save('N.java', 'x')
  const saved = s.save('A.java', 'b')
  await expect(failed).rejects.toThrow()
  await saved
  expect(await listDrafts('me/app', 'main')).toMatchObject([d])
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
  expect(await getLastWorkspace()).toEqual(main)
  await s.save('A.java', 'bc')
  expect(await listDrafts('me/app', 'main')).toMatchObject([{ ...d, text: 'bc' }])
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
  expect(await listDrafts('me/app', 'phone/x')).toMatchObject([
    { path: 'N.java', branch: 'phone/x', baseText: 'x', text: 'xy' },
  ])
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

describe('초안의 id', () => {
  const idOnPhone = async () => (await listDrafts('me/app', 'main'))[0].id

  test('처음 쓸 때 붙고, 이어 쓰는 동안에는 앱을 껐다 켜도 같다. 저장하기 전에 폰을 읽지 않는다', async () => {
    const s = start()
    await s.drafts()
    const reads = (['get', 'getAll'] as const).map((method) => vi.spyOn(IDBObjectStore.prototype, method))
    await s.save('A.java', 'b')
    await s.save('A.java', 'bc')
    for (const read of reads) expect(read).not.toHaveBeenCalled()
    const id = await idOnPhone()
    expect(id).toEqual(expect.any(Number))

    const restarted = createDraftSession(main)
    await restarted.drafts()
    restarted.open(file, main)
    await restarted.save('A.java', 'bcd')
    expect(await idOnPhone()).toBe(id)
  })

  test.each<[string, (s: ReturnType<typeof start>) => Promise<void>]>([
    ['버린', (s) => s.discard('A.java')],
    ['원래대로 고친', (s) => s.save('A.java', 'a')],
  ])('%s 뒤에 다시 쓰면 달라진다', async (_, undo) => {
    const s = start()
    await s.save('A.java', 'b')
    const id = await idOnPhone()
    await undo(s)
    await s.save('A.java', 'b')
    expect(await idOnPhone()).toEqual(expect.any(Number))
    expect(await idOnPhone()).not.toBe(id)
  })

  test('버리지 못했으면 그대로다', async () => {
    const s = start()
    await s.save('A.java', 'b')
    const id = await idOnPhone()
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementationOnce(() => {
      throw new DOMException('지우지 못했다', 'UnknownError')
    })
    await expect(s.discard('A.java')).rejects.toThrow('지우지 못했다')
    await s.save('A.java', 'bc')
    expect(await idOnPhone()).toBe(id)
  })

  test('첫 버전에서 쓰던 초안에는 없다. 이어 써도 붙이지 않는다', async () => {
    await putDraft(d)
    const s = start()
    await s.drafts()
    await s.save('A.java', 'bc')
    expect(await idOnPhone()).toBeUndefined()
  })
})

describe('보낸 커밋', () => {
  const sent: SentCommit = { drafts: [d], next, message: '고침', isNew: true }

  test('적어 두면 이 브랜치를 다시 열었을 때 나온다. 다른 브랜치에서는 나오지 않는다', async () => {
    const s = start()
    expect(await s.sent()).toEqual([])
    await s.save('A.java', 'b')
    await s.remember([sent])
    expect(await createDraftSession(main).sent()).toEqual([sent])
    expect(await createDraftSession({ ...main, branch: 'dev' }).sent()).toEqual([])
  })

  test('적기, 읽기, 잊기, 정리는 부른 순서대로 실행된다', async () => {
    const s = start()
    const [, first, , second] = await Promise.all([s.remember([sent]), s.sent(), s.forget(), s.sent()])
    expect([first, second]).toEqual([[sent], []])
    await Promise.all([s.remember([sent]), s.settle([d], next)])
    expect(await createDraftSession(main).sent()).toEqual([])
  })

  test('적지 못하면 거절되고, 그 뒤의 저장은 된다', async () => {
    const s = start()
    await expect(s.remember([{ ...sent, next: broken }])).rejects.toThrow()
    await s.save('A.java', 'b')
    expect(await s.sent()).toEqual([])
    expect(await listDrafts('me/app', 'main')).toMatchObject([d])
  })

  test('나중에 찾아 정리하면 손으로 되돌린 파일을 닫으라고 알려준다. 그 틈에 친 글은 커밋한 내용을 기준으로 저장된다', async () => {
    const s = start()
    expect(await s.settle([d], next, true)).toEqual(['A.java'])
    expect(s.workspace()).toEqual(next)
    await s.save('A.java', 'a와 더 친 글')
    expect(await listDrafts('me/app', 'phone/x')).toMatchObject([
      { ...d, branch: 'phone/x', baseText: 'b', text: 'a와 더 친 글' },
    ])
  })

  test('지금 하던 커밋을 정리할 때는 닫을 파일이 없다', async () => {
    expect(await start().settle([d], next)).toEqual([])
  })

  test('그 브랜치에 따로 쓴 글이 있으면 이 브랜치에 남는다. 열어 둔 파일도 이 브랜치의 내용이 기준이다', async () => {
    const own = { ...d, branch: 'phone/x', text: '따로 쓴 글' }
    await putDraft(own)
    const s = start()
    await s.save('A.java', 'b')
    expect(await s.settle([d], next, true)).toEqual(['A.java'])
    expect(s.workspace()).toEqual(main)
    expect(await listDrafts('me/app', 'main')).toEqual([])
    // 정리하기 전에 읽어 둔 초안은 이 브랜치에 없는 내용이다
    expect(s.open(file, main)).toBe(false)

    await s.save('A.java', 'b와 더 친 글')
    expect(await listDrafts('me/app', 'main')).toMatchObject([{ ...d, text: 'b와 더 친 글' }])
    expect(await listDrafts('me/app', 'phone/x')).toEqual([own])
  })

  test('그사이 이 브랜치를 깃허브에서 새로 읽었으면 정리할 초안이 없다. 기록만 지우고 새로 읽은 커밋에 남는다', async () => {
    await start().remember([sent])
    const newer: SavedWorkspace = { ...main, tree: { ...main.tree, headSha: 'c5', treeSha: 't5' } }
    const s = createDraftSession(newer)
    expect(await s.sent()).toEqual([{ ...sent, drafts: [] }])

    s.open({ ...file, baseText: 'a5' }, newer)
    await s.save('A.java', '새로 쓴 글')
    expect(await s.settle([], next, true)).toEqual([])
    expect(s.workspace()).toBe(newer)
    expect(await getLastWorkspace()).toEqual(newer)
    expect(await listDrafts('me/app', 'main')).toMatchObject([{ ...d, baseText: 'a5', text: '새로 쓴 글' }])
    expect(await s.sent()).toEqual([])
  })

  test('새로 읽은 뒤에 또 보내면 앞선 커밋도 함께 남는다. 그 커밋으로는 여전히 정리할 초안이 없다', async () => {
    await start().remember([sent])
    const newer: SavedWorkspace = { ...main, tree: { ...main.tree, headSha: 'c5', treeSha: 't5' } }
    const s = createDraftSession(newer)
    const again: SentCommit = { ...sent, drafts: [{ ...d, baseText: 'a5' }] }
    await s.remember([again, ...(await s.sent())])
    expect(await createDraftSession(newer).sent()).toEqual([again, { ...sent, drafts: [] }])
  })
})

test('drafts는 기다리지 않은 저장까지 담는다', async () => {
  const s = start()
  const saved = s.save('A.java', 'b')
  expect(await s.drafts()).toMatchObject([d])
  await saved
})

test('drafts는 실행되는 순간의 브랜치를 읽는다', async () => {
  const s = start()
  await s.save('A.java', 'bc')
  const settled = s.settle([d], next)
  expect(await s.drafts()).toMatchObject([{ ...d, branch: 'phone/x', baseText: 'b', text: 'bc' }])
  await settled
})
