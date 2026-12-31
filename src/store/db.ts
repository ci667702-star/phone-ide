import {
  openDB,
  type DBSchema,
  type IDBPDatabase,
  type IDBPObjectStore,
  type IDBPTransaction,
  type StoreNames,
} from 'idb'
import type { Tree } from '../github/client'

export type Draft = {
  repo: string
  branch: string
  path: string
  mode: string
  baseText: string | null // null = 새 파일
  text: string
  /** 초안이 생길 때 붙는다. 되돌려서 지워진 뒤에 새로 쓰면 달라진다. 버전 1에서 쓴 초안에는 없다 */
  id?: number
}
export type SavedWorkspace = {
  repo: string
  branch: string
  defaultBranch: string
  /** 앱이 만든 브랜치가 갈라져 나온 브랜치. PR은 여기로 보낸다 */
  base?: string
  tree: Tree
}
/** 브랜치에 올리기 직전에 적어 두는 커밋. 답을 받지 못했으면 다음에 깃허브와 맞춰 본다 */
export type SentCommit = { drafts: Draft[]; next: SavedWorkspace; message: string; isNew: boolean }

interface Schema extends DBSchema {
  token: { key: string; value: string }
  last: { key: string; value: [repo: string, branch: string] }
  workspaces: { key: [string, string]; value: SavedWorkspace }
  drafts: { key: [string, string, string]; value: Draft }
  // 키는 초안이 있는 브랜치, parent는 그 초안을 쓴 커밋이다. commits에는 나중에 보낸 것부터 있다
  sent: { key: [string, string]; value: { parent: string; commits: SentCommit[] } }
}

// token, last 저장소는 값이 하나뿐이다
const ONLY = 'only'

// 다른 탭에 편집을 넘겼다. 새로고침해야 풀린다
let stopped = false
const watchers = new Set<() => void>()

/** 이제부터 이 페이지는 아무것도 쓰지 않는다. 여기에 남은 옛 글이 다른 탭에서 쓴 글을 덮으면 안 된다 */
export function stopWriting(): void {
  stopped = true
  watchers.forEach((notify) => notify())
}

export const isStopped = () => stopped

/** 멈추면 알려준다. 돌려받은 함수를 부르면 더는 알리지 않는다 */
export function onStop(notify: () => void): () => void {
  watchers.add(notify)
  return () => void watchers.delete(notify)
}

/** 폰에 쓰는 일은 IndexedDB든 localStorage든 모두 여기를 지난다. 커밋을 올리는 요청도 그렇다. 쓰기 시작하는 바로 그때 불러야 한다 */
export function write<T>(start: () => T): T {
  if (stopped) throw new Error('다른 탭에서 편집하고 있어 저장하지 않습니다')
  return start()
}

let connection: Promise<IDBPDatabase<Schema>> | undefined

function connect() {
  connection ??= openDB<Schema>('phone-ide', 2, {
    upgrade(db, oldVersion) {
      // 버전 1을 쓰던 폰에는 이 넷이 있고, 토큰과 커밋 안 한 글이 들어 있다
      if (oldVersion < 1) {
        db.createObjectStore('token')
        db.createObjectStore('last')
        db.createObjectStore('workspaces', { keyPath: ['repo', 'branch'] })
        db.createObjectStore('drafts', { keyPath: ['repo', 'branch', 'path'] })
      }
      db.createObjectStore('sent')
    },
    // 새 버전을 여는 탭을 막으면 그쪽 저장이 말없이 멈추므로 연결을 내준다
    blocking(_current, _blocked, event) {
      ;(event.target as IDBDatabase).close()
      connection = undefined
    },
    // 브라우저가 연결을 끊었거나 열지 못했으면 다음에 다시 연다
    terminated() {
      connection = undefined
    },
  }).catch((e: unknown) => {
    connection = undefined
    throw e
  })
  return connection
}

/** 읽을 때 쓴다. 이 연결로는 쓸 수 없다 */
const open = (): Promise<Pick<IDBPDatabase<Schema>, 'get' | 'getAll' | 'getAllKeys'>> => connect()

/** 쓰는 트랜잭션을 연다 */
async function openToWrite<Stores extends StoreNames<Schema>[]>(...stores: Stores) {
  const db = await connect()
  return write(() => db.transaction(stores, 'readwrite'))
}

/**
 * 한 트랜잭션에서 읽고 고친다. 도중에 실패하면 아무것도 바뀌지 않는다.
 * work에서는 IndexedDB 요청만 기다린다. 다른 것을 기다리면 트랜잭션이 먼저 닫힌다
 */
async function transact<Stores extends StoreNames<Schema>[], T>(
  stores: Stores,
  work: (tx: IDBPTransaction<Schema, Stores, 'readwrite'>) => Promise<T>,
): Promise<T> {
  const tx = await openToWrite(...stores)
  try {
    const result = await work(tx)
    await tx.done
    return result
  } catch (e) {
    // put이 바로 던지면(DataCloneError 등) 트랜잭션이 저절로 취소되지 않아 앞의 변경이 남는다
    tx.done.catch(() => {})
    try {
      tx.abort()
    } catch {
      // 이미 끝난 트랜잭션
    }
    throw e
  }
}

// 배열 키는 어떤 문자열보다 뒤라서, 이 범위는 [repo, branch, 아무 경로]만 담는다
function draftsOf(repo: string, branch: string) {
  return IDBKeyRange.bound([repo, branch], [repo, branch, []])
}

/** draftsOf와 같은 방법으로, 이 레포의 모든 브랜치를 담는다 */
const branchesOf = (repo: string) => IDBKeyRange.bound([repo], [repo, []])

export async function getToken(): Promise<string | null> {
  return (await (await open()).get('token', ONLY)) ?? null
}

export async function setToken(t: string): Promise<void> {
  const tx = await openToWrite('token')
  await Promise.all([tx.store.put(t, ONLY), tx.done])
}

export async function clearToken(): Promise<void> {
  const tx = await openToWrite('token')
  await Promise.all([tx.store.delete(ONLY), tx.done])
}

export async function saveWorkspace(w: SavedWorkspace): Promise<void> {
  const tx = await openToWrite('workspaces', 'last')
  await Promise.all([
    tx.objectStore('workspaces').put(w),
    tx.objectStore('last').put([w.repo, w.branch], ONLY),
    tx.done,
  ])
}

export async function getWorkspace(repo: string, branch: string): Promise<SavedWorkspace | null> {
  return (await (await open()).get('workspaces', [repo, branch])) ?? null
}

export async function getLastWorkspace(): Promise<SavedWorkspace | null> {
  const last = await (await open()).get('last', ONLY)
  return last ? getWorkspace(...last) : null
}

// 화면이 사라지는 중(pagehide)에 온 저장도 남도록, 요청하자마자 commit한다
async function writeDraft(request: (drafts: IDBPObjectStore<Schema, ['drafts'], 'drafts', 'readwrite'>) => Promise<unknown>) {
  const tx = await openToWrite('drafts')
  const written = request(tx.store)
  tx.commit()
  await Promise.all([written, tx.done])
}

export async function putDraft(d: Draft): Promise<void> {
  if (d.text === d.baseText) await deleteDraft(d.repo, d.branch, d.path)
  else await writeDraft((drafts) => drafts.put(d))
}

export async function listDrafts(repo: string, branch: string): Promise<Draft[]> {
  return (await open()).getAll('drafts', draftsOf(repo, branch))
}

/** 커밋 안 한 변경이 이 폰에 남아 있는 브랜치 */
export async function branchesWithDrafts(repo: string): Promise<string[]> {
  const keys = await (await open()).getAllKeys('drafts', branchesOf(repo))
  return [...new Set(keys.map(([, branch]) => branch))]
}

/** 깃허브에 없는 브랜치의 작업 공간을 지운다. 초안이나 기록이 있거나 마지막에 연 것은 남긴다 */
export async function forgetBranches(repo: string, onGitHub: string[]): Promise<void> {
  await transact(['workspaces', 'drafts', 'sent', 'last'], async (tx) => {
    const workspaces = tx.objectStore('workspaces')
    const inUse = [
      ...(await tx.objectStore('drafts').getAllKeys(branchesOf(repo))),
      ...(await tx.objectStore('sent').getAllKeys(branchesOf(repo))),
    ]
    const last = await tx.objectStore('last').get(ONLY)
    const kept = new Set([...onGitHub, ...inUse.map(([, branch]) => branch)])
    if (last?.[0] === repo) kept.add(last[1])
    for (const key of await workspaces.getAllKeys(branchesOf(repo))) {
      if (!kept.has(key[1])) await workspaces.delete(key)
    }
  })
}

/** 이 브랜치에서 보내고 답을 받지 못한 커밋을 나중에 보낸 것부터 모두 적는다. 앞서 적은 것은 덮는다 */
export async function putSent({ repo, branch, tree }: SavedWorkspace, commits: SentCommit[]): Promise<void> {
  const tx = await openToWrite('sent')
  await Promise.all([tx.store.put({ parent: tree.headSha, commits }, [repo, branch]), tx.done])
}

/** putSent로 적은 커밋. 그 뒤에 브랜치를 새로 읽었으면 drafts가 비어 있다 */
export async function getSent({ repo, branch, tree }: SavedWorkspace): Promise<SentCommit[]> {
  const stored = await (await open()).get('sent', [repo, branch])
  if (!stored) return []
  // 지금 있는 초안은 다른 커밋을 고친 것이다. 이 커밋들로 정리하면 기준이 달라진다
  return stored.parent === tree.headSha ? stored.commits : stored.commits.map((sent) => ({ ...sent, drafts: [] }))
}

export async function deleteSent({ repo, branch }: SavedWorkspace): Promise<void> {
  const tx = await openToWrite('sent')
  await Promise.all([tx.store.delete([repo, branch]), tx.done])
}

/**
 * 깃허브에 올라간 커밋의 초안과 기록을 지우고, 그 뒤에 더 고친 글과 함께 next로 옮긴다.
 * foundLater는 답을 받지 못했다가 나중에야 올라간 줄 안 커밋이다. 옮길 수 없어 지금 커밋에 남으면 moved가 false다.
 * outdated는 편집기에 열려 있으면 이제 틀린 내용이 보이는 파일이다
 */
export async function settleCommit(
  committed: Draft[],
  next: SavedWorkspace,
  foundLater = false,
): Promise<{ moved: boolean; outdated: string[] }> {
  const { repo, branch } = committed[0]
  return transact(['drafts', 'workspaces', 'last', 'sent'], async (tx) => {
    const drafts = tx.objectStore('drafts')
    const workspaces = tx.objectStore('workspaces')
    const stored = new Map((await drafts.getAll(draftsOf(repo, branch))).map((d) => [d.path, d]))
    const sent = new Map(committed.map((d) => [d.path, d]))
    await tx.objectStore('sent').delete([repo, branch])

    const elsewhere = next.branch !== branch
    // 그 브랜치를 열어 따로 쓴 글이 있다. 옮기면 그 글을 덮거나 기준을 바꾼다
    const isTaken = elsewhere && (await drafts.count(draftsOf(repo, next.branch))) > 0
    // 폰이 그 브랜치의 다른 커밋을 안다. 거기서 이어 커밋했으면, 옛것으로 바꿀 때 그 변경이 폰에서 사라진다
    const known = elsewhere ? await workspaces.get([repo, next.branch]) : undefined
    const isSuperseded = known !== undefined && known.tree.headSha !== next.tree.headSha
    // 되돌린 뒤에 새로 쓴 글이 있다. 올라간 내용을 기준으로 삼으면 다음 커밋이 올라간 변경을 되돌린다
    const isRewritten = committed.some(({ path, id, text }) => {
      const now = stored.get(path)
      return now && now.id !== id && now.text !== text
    })
    if (isTaken || (foundLater && (isSuperseded || isRewritten))) {
      // 올라간 그대로인 초안만 지운다
      const done = committed.filter(({ path, text }) => stored.get(path)?.text === text).map(({ path }) => path)
      for (const path of done) await drafts.delete([repo, branch, path])
      return { moved: false, outdated: done }
    }

    for (const draft of stored.values()) {
      const committedText = sent.get(draft.path)?.text
      // 같은 브랜치면 옛 키와 새 키가 같으므로 지우기가 먼저다
      await drafts.delete([repo, branch, draft.path])
      if (draft.text === committedText) continue
      await drafts.put({ ...draft, branch: next.branch, baseText: committedText ?? draft.baseText })
    }

    // 보냈는데 저장소에 없으면, 그사이 원래대로 되돌린 것이다
    const outdated: string[] = []
    for (const d of committed) {
      if (stored.has(d.path) || d.baseText === null) continue
      // 깃허브에서 커밋을 확인하고 폰의 변경을 지웠을 수 있다. 거꾸로 된 변경을 만들면 다음 커밋이 그 일을 되돌린다
      if (foundLater) outdated.push(d.path)
      else await drafts.put({ ...d, branch: next.branch, baseText: d.text, text: d.baseText })
    }

    await workspaces.put(next)
    await tx.objectStore('last').put([next.repo, next.branch], ONLY)
    return { moved: true, outdated }
  })
}

export async function deleteDraft(repo: string, branch: string, path: string): Promise<void> {
  await writeDraft((drafts) => drafts.delete([repo, branch, path]))
}
