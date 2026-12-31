import {
  deleteDraft,
  deleteSent,
  getSent,
  getWorkspace,
  listDrafts,
  putDraft,
  putSent,
  saveWorkspace,
  settleCommit,
  type Draft,
  type SavedWorkspace,
  type SentCommit,
} from './db'

type OpenedFile = { path: string; mode: string; baseText: string | null }

export interface DraftSession {
  workspace(): SavedWorkspace
  open(file: OpenedFile, readFrom: SavedWorkspace): boolean
  drafts(): Promise<Draft[]>
  save(path: string, text: string): Promise<void>
  discard(path: string): Promise<void>
  /** 올라간 커밋을 폰에 정리한다. 편집기에 열려 있으면 닫아야 하는 파일을 돌려준다. foundLater는 sent()로 찾은 커밋이다 */
  settle(committed: Draft[], next: SavedWorkspace, foundLater?: boolean): Promise<string[]>
  /** 브랜치에 올리기 직전에, 답을 받지 못한 앞선 커밋과 함께 적어 둔다. 나중에 보낸 것이 앞에 온다 */
  remember(commits: SentCommit[]): Promise<void>
  /** 답을 받지 못한 커밋. 그 뒤에 이 브랜치를 새로 읽어 정리할 초안이 없으면 drafts가 비어 있다 */
  sent(): Promise<SentCommit[]>
  forget(): Promise<void>
}

/** 만들자마자 작업 공간을 폰에 적으므로, 정말로 여는 작업 공간에만 만든다 */
export function createDraftSession(workspace: SavedWorkspace): DraftSession {
  let current = workspace
  // 폰에 적힌 이 브랜치의 커밋이 current의 커밋인지. 다른 커밋에 초안이 붙으면 그사이 남이 고친 것을 되돌리게 된다
  let pinned = false
  // 마지막 작업 공간으로 적었는지
  let recorded = false
  const files = new Map<string, OpenedFile>()
  // 폰에 있는 초안의 id. 저장하기 전에 폰에서 읽으면, 화면이 사라지는 중에는 저장이 늦는다
  let ids = new Map<string, number | undefined>()
  let tail: Promise<unknown> = Promise.resolve()

  // 앞의 일이 끝난 뒤에 실행한다. 실패는 부른 쪽에만 알리고 줄은 계속 간다
  function enqueue<T>(job: () => Promise<T>): Promise<T> {
    const result = tail.then(job)
    tail = result.catch(() => {})
    return result
  }

  async function record() {
    try {
      await saveWorkspace(current)
      pinned = recorded = true
    } catch (e) {
      // 다시 적지 못했을 뿐 같은 커밋이 이미 있으면, 초안은 적어도 된다
      const stored = await getWorkspace(current.repo, current.branch)
      pinned = stored?.tree.headSha === current.tree.headSha
      if (!pinned) throw e
    }
  }

  // 적지 못해도 읽을 수는 있다. 초안을 저장할 때 다시 적어 본다
  void enqueue(record)

  return {
    workspace: () => current,

    open(file, readFrom) {
      // 그사이 커밋이 정리됐으면 읽어 둔 내용은 옛 기준이다
      if (readFrom !== current) return false
      files.set(file.path, { ...file })
      return true
    },

    drafts: () =>
      enqueue(async () => {
        const drafts = await listDrafts(current.repo, current.branch)
        ids = new Map(drafts.map(({ path, id }) => [path, id]))
        return drafts
      }),

    save(path, text) {
      return enqueue(async () => {
        const file = files.get(path)
        if (!file) throw new Error(`열지 않은 파일은 저장할 수 없습니다: ${path}`)
        if (!pinned && text !== file.baseText) await record()
        const { repo, branch } = current
        const id = ids.has(path) ? ids.get(path) : Math.random()
        await putDraft({ repo, branch, path, mode: file.mode, baseText: file.baseText, text, id })
        if (text === file.baseText) ids.delete(path)
        else ids.set(path, id)
        // 화면이 사라지는 중일 수 있으니 급한 초안부터 적고 나서 다시 적어 본다
        if (!recorded) void enqueue(record)
      })
    },

    discard(path) {
      const atCall = files.get(path)
      return enqueue(async () => {
        await deleteDraft(current.repo, current.branch, path)
        ids.delete(path)
        // 버린 새 파일은 잊는다. 부른 뒤에 다시 연 파일은 남긴다
        const file = files.get(path)
        if (file === atCall && file?.baseText === null) files.delete(path)
      })
    },

    settle(committed, next, foundLater) {
      return enqueue(async () => {
        if (committed.length === 0) {
          await deleteSent(current)
          return []
        }
        const { moved, outdated } = await settleCommit(committed, next, foundLater)
        if (!moved) {
          // 방금 지운 초안을 먼저 읽어 둔 쪽이 그대로 열지 못하게 한다
          current = { ...current }
          return outdated
        }
        current = next
        for (const { path, text } of committed) {
          const file = files.get(path)
          if (file) file.baseText = text
        }
        return outdated
      })
    },

    remember: (commits) => enqueue(() => putSent(current, commits)),
    sent: () => enqueue(() => getSent(current)),
    forget: () => enqueue(() => deleteSent(current)),
  }
}
