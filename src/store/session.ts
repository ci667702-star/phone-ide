import { deleteDraft, listDrafts, putDraft, settleCommit, type Draft, type SavedWorkspace } from './db'

type OpenedFile = { path: string; mode: string; baseText: string | null }

export interface DraftSession {
  workspace(): SavedWorkspace
  open(file: OpenedFile, readFrom: SavedWorkspace): boolean
  drafts(): Promise<Draft[]>
  save(path: string, text: string): Promise<void>
  discard(path: string): Promise<void>
  settle(committed: Draft[], next: SavedWorkspace): Promise<void>
}

export function createDraftSession(workspace: SavedWorkspace): DraftSession {
  let current = workspace
  const files = new Map<string, OpenedFile>()
  let tail: Promise<unknown> = Promise.resolve()

  // 앞의 일이 끝난 뒤에 실행한다. 실패는 부른 쪽에만 알리고 줄은 계속 간다
  function enqueue<T>(job: () => Promise<T>): Promise<T> {
    const result = tail.then(job)
    tail = result.catch(() => {})
    return result
  }

  return {
    workspace: () => current,

    open(file, readFrom) {
      // 그사이 커밋이 정리됐으면 읽어 둔 내용은 옛 기준이다
      if (readFrom !== current) return false
      files.set(file.path, { ...file })
      return true
    },

    drafts: () => enqueue(() => listDrafts(current.repo, current.branch)),

    save(path, text) {
      return enqueue(async () => {
        const file = files.get(path)
        if (!file) throw new Error(`열지 않은 파일은 저장할 수 없습니다: ${path}`)
        const { repo, branch } = current
        await putDraft({ repo, branch, path, mode: file.mode, baseText: file.baseText, text })
      })
    },

    discard(path) {
      const atCall = files.get(path)
      return enqueue(async () => {
        await deleteDraft(current.repo, current.branch, path)
        // 버린 새 파일은 잊는다. 부른 뒤에 다시 연 파일은 남긴다
        const file = files.get(path)
        if (file === atCall && file?.baseText === null) files.delete(path)
      })
    },

    settle(committed, next) {
      return enqueue(async () => {
        await settleCommit(committed, next)
        current = next
        for (const { path, text } of committed) {
          const file = files.get(path)
          if (file) file.baseText = text
        }
      })
    },
  }
}
