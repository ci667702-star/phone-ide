import { openDB, type DBSchema, type IDBPDatabase, type IDBPObjectStore, type StoreNames } from 'idb'
import type { Tree } from '../github/client'

export type Draft = {
  repo: string
  branch: string
  path: string
  mode: string
  baseText: string | null // null = 새 파일
  text: string
}
export type SavedWorkspace = {
  repo: string
  branch: string
  defaultBranch: string
  /** 앱이 만든 브랜치가 갈라져 나온 브랜치. PR은 여기로 보낸다 */
  base?: string
  tree: Tree
}

interface Schema extends DBSchema {
  token: { key: string; value: string }
  last: { key: string; value: [repo: string, branch: string] }
  workspaces: { key: [string, string]; value: SavedWorkspace }
  drafts: { key: [string, string, string]; value: Draft }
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
  connection ??= openDB<Schema>('phone-ide', 1, {
    upgrade(db) {
      db.createObjectStore('token')
      db.createObjectStore('last')
      db.createObjectStore('workspaces', { keyPath: ['repo', 'branch'] })
      db.createObjectStore('drafts', { keyPath: ['repo', 'branch', 'path'] })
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

// 배열 키는 어떤 문자열보다 뒤라서, 이 범위는 [repo, branch, 아무 경로]만 담는다
function draftsOf(repo: string, branch: string) {
  return IDBKeyRange.bound([repo, branch], [repo, branch, []])
}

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
  // draftsOf와 같은 방법으로 [repo, 아무 브랜치, 아무 경로]만 담는다
  const keys = await (await open()).getAllKeys('drafts', IDBKeyRange.bound([repo], [repo, []]))
  return [...new Set(keys.map(([, branch]) => branch))]
}

export async function settleCommit(committed: Draft[], next: SavedWorkspace): Promise<void> {
  const { repo, branch } = committed[0]
  // 트랜잭션 안에서는 IndexedDB 요청만 기다린다. 다른 것을 기다리면 트랜잭션이 먼저 닫힌다
  const tx = await openToWrite('drafts', 'workspaces', 'last')
  try {
    const drafts = tx.objectStore('drafts')
    const stored = new Map((await drafts.getAll(draftsOf(repo, branch))).map((d) => [d.path, d]))
    const sent = new Map(committed.map((d) => [d.path, d]))

    for (const draft of stored.values()) {
      const committedText = sent.get(draft.path)?.text
      // 같은 브랜치면 옛 키와 새 키가 같으므로 지우기가 먼저다
      await drafts.delete([repo, branch, draft.path])
      if (draft.text === committedText) continue
      await drafts.put({ ...draft, branch: next.branch, baseText: committedText ?? draft.baseText })
    }

    // 보냈는데 저장소에 없으면, 커밋 중에 원래대로 되돌린 것이다
    for (const d of committed) {
      if (stored.has(d.path) || d.baseText === null) continue
      await drafts.put({ ...d, branch: next.branch, baseText: d.text, text: d.baseText })
    }

    await tx.objectStore('workspaces').put(next)
    await tx.objectStore('last').put([next.repo, next.branch], ONLY)
    await tx.done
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

export async function deleteDraft(repo: string, branch: string, path: string): Promise<void> {
  await writeDraft((drafts) => drafts.delete([repo, branch, path]))
}
