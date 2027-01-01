import type { EditorView } from '@codemirror/view'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { createAutosave, saveEverything } from '../editor/autosave'
import { Editor } from '../editor/Editor'
import { KeyBar } from '../editor/KeyBar'
import { ApiError, AuthError, type GitHub } from '../github/client'
import { reloadPage } from '../reload'
import type { Draft, SavedWorkspace } from '../store/db'
import type { DraftSession } from '../store/session'
import { newPathError, rememberOpenFile } from '../store/workspace'
import { Changes, ChangesButton, CHECKING } from './Changes'
import { FileList, fileName, Unsynced } from './FileList'
import { errorText, Notice } from './Notice'
import { useAfterBreak } from './useAfterBreak'
import { useBackToClose } from './useBackToClose'
import { useCommit } from './useCommit'
import { useLatestJob } from './useLatestJob'

type Content = { path: string; mode: string; baseText: string | null; text: string }

/** 편집기에 열린 파일. 자동 저장을 파일마다 따로 두어, 늦게 온 입력도 제 파일에 저장된다 */
type OpenFile = {
  path: string
  text: string
  autosave: ReturnType<typeof createAutosave>
  /** 같은 파일이어도 되돌린 뒤에는 편집기를 새로 만든다 */
  editorKey: number
  /** 되돌리는 중이거나 되돌린 파일이다. 되돌렸으면 true가 된다 */
  undone?: Promise<boolean>
}

/** 파일 목록보다 위에 있는 화면. 브랜치 위에 레포가 있다 */
export type Above = 'branches' | 'repos'

interface WorkspaceProps {
  gh: GitHub
  session: DraftSession
  /** 이어서 열 파일. null이면 목록부터 보여준다 */
  initialPath: string | null
  /** 연결 화면이나 레포 화면이 떠 있는 동안 true. 편집기와 저장 전 글자를 잃지 않게, 없애지 않고 숨긴다 */
  hidden: boolean
  /** 브랜치나 레포를 고르러 올라가 있는 동안 true. 연결 화면은 이 위에 잠깐 뜬 것이라 아니다 */
  left: boolean
  onAuthError(): void
  onLeave(to: Above): void
}

/** 쓰던 초안이 있으면 초안을, 없으면 깃허브에서 읽는다. 열 수 없으면 까닭을, 없는 파일이면 null을 돌려준다 */
async function readContent(
  gh: GitHub,
  workspace: SavedWorkspace,
  drafts: Draft[],
  path: string,
): Promise<Content | string | null> {
  const draft = drafts.find((d) => d.path === path)
  if (draft) return draft
  const entry = workspace.tree.entries.find((e) => e.path === path)
  if (!entry) return null
  const file = await gh.readFile(workspace.repo, entry)
  if (file.kind === 'binary') return '편집할 수 없는 파일이에요'
  if (file.kind === 'too-large') return '1MB가 넘어 열 수 없어요'
  return { path, mode: entry.mode, baseText: file.text, text: file.text }
}

export function Workspace({ gh, session, initialPath, hidden, left, onAuthError, onLeave }: WorkspaceProps) {
  const startJob = useLatestJob()
  const [file, setFile] = useState<OpenFile | null>(null)
  const [view, setView] = useState<EditorView | null>(null)
  const [drafts, setDrafts] = useState<Draft[]>([])
  // 초안을 읽지 못한 까닭. 그동안은 목록에 ●와 새 파일이 빠져 있을 수 있다
  const [draftsError, setDraftsError] = useState<unknown>(null)
  const [listOpen, setListOpen] = useState(initialPath === null)
  // 파일을 여는 중. path는 목록에서 누른 파일이다
  const [opening, setOpening] = useState<{ path?: string } | null>(null)
  const [failure, setFailure] = useState<{ text: string; retryPath?: string } | null>(null)
  // 저장이 끝나기를 기다렸다가 갈 화면
  const [leavingFor, setLeavingFor] = useState<Above | null>(null)
  const [saveFailed, setSaveFailed] = useState(false)
  const [changesOpen, setChangesOpen] = useState(false)
  // 폰의 뒤로 가기가 한 단계씩 되짚는 길이다: 변경 → 편집기 → 파일 목록 → 브랜치 → 레포.
  // 브랜치의 항목도 여기서 미리 쌓는다. 뒤로 가서 브랜치 화면이 뜬 다음에 쌓으면, 누르지 않고 쌓은 항목이라 크롬의 다음 뒤로 가기가 앱을 나간다
  useBackToClose(!left && leavingFor !== 'repos', () => void leave('repos'))
  useBackToClose(!left && leavingFor === null, () => void leave('branches'))
  useBackToClose(!left && !listOpen, openList)
  const closeChanges = useBackToClose(changesOpen, () => setChangesOpen(false))
  // 변경 화면이 닫힌 뒤에 되돌리지 못한 파일. 화면이 열려 있으면 거기서 알린다
  const [undoFailed, setUndoFailed] = useState<string | null>(null)
  const commit = useCommit({ gh, session, flush, onCommitted: closeOutdated, onAuthError })

  useAfterBreak(() => void refreshAfterBreak().catch(() => {}))
  /** 편집기와 새 파일에 들어온 입력의 수 */
  const inputs = useRef(0)
  // 다시 열어도 되는지는 읽고 저장하는 동안에도 바뀐다. 화면이 사라졌으면 null이다
  const latest = useRef<{ hidden: boolean; changesOpen: boolean; commit: typeof commit } | null>(null)
  useLayoutEffect(() => {
    latest.current = { hidden, changesOpen, commit }
    return () => {
      latest.current = null
    }
  })

  useEffect(() => {
    if (initialPath === null) void refreshDrafts()
    else void openFile(initialPath)
  }, [])

  // 파일을 바꾸거나 화면을 떠나면 그 파일의 자동 저장을 끝낸다
  useEffect(() => () => file?.autosave.dispose(), [file])

  /** 초안을 읽고, 화면의 ●와 새 파일도 그에 맞춘다 */
  async function readDrafts(): Promise<Draft[]> {
    try {
      const drafts = await session.drafts()
      setDrafts(drafts)
      setDraftsError(null)
      // 손으로 되돌린 파일은 알릴 것이 없다. 남겨 두면 다시 고칠 때 알림이 돌아온다
      setUndoFailed((path) => (drafts.some((draft) => draft.path === path) ? path : null))
      return drafts
    } catch (e) {
      setDraftsError(e)
      throw e
    }
  }

  async function refreshDrafts() {
    // 못 읽었으면 목록이 알린다
    await readDrafts().catch(() => {})
  }

  async function save(file: OpenFile, text: string) {
    // 되돌린 뒤에 온 저장은 버린 글이다. 되돌리지 못했으면 그대로 저장한다
    if (file.undone && (await file.undone)) return
    try {
      await session.save(file.path, text)
    } catch (e) {
      setSaveFailed(true)
      throw e
    }
    setSaveFailed(false)
    void refreshDrafts()
  }

  /** 열린 파일을 저장한다. false면 그 내용은 편집기에만 있으므로 파일을 떠나면 안 된다 */
  async function flush(): Promise<boolean> {
    try {
      await file?.autosave.flush()
      return true
    } catch {
      return false
    }
  }

  /** 커밋을 정리한 뒤에 부른다. 이제 틀린 내용이 열려 있으면 닫는다. 그 틈에 친 글을 저장하지 못했으면 닫지 않는다 */
  async function closeOutdated(outdated: string[]) {
    if (file && outdated.includes(file.path) && (await flush())) {
      flushSync(() => {
        setFile((now) => (now === file ? null : now))
        setListOpen(true)
      })
    }
    await refreshDrafts()
  }

  /** 파일을 여는 중이거나 저장이 끝나면 떠나려던 것을 그만두고, 새 일을 시작한다 */
  function cancelPending() {
    setOpening(null)
    setLeavingFor(null)
    setFailure(null)
    return startJob()
  }

  function makeOpenFile(path: string, text: string, editorKey = 0): OpenFile {
    const autosave = createAutosave((latest) => save(file, latest))
    const change = (text: string) => {
      inputs.current++
      autosave.change(text)
    }
    const file: OpenFile = { path, text, editorKey, autosave: { ...autosave, change } }
    return file
  }

  function show({ path, text }: Content): OpenFile {
    const next = makeOpenFile(path, text)
    // 편집기를 그리다가 죽으면 CrashScreen이 지우므로, 그리기 전에 적어야 한다
    rememberOpenFile(session.workspace().repo, path)
    // 저장이 끝난 바로 그때 바꾼다. 미루면 그 틈에 친 글자가 저장에 실패했을 때 남은 곳이 없다
    flushSync(() => {
      setFile(next)
      setOpening(null)
      setListOpen(false)
    })
    return next
  }

  /** read가 돌려준 내용으로 편집기를 바꾼다. 바꿨으면 새로 열린 파일을, 열 수 없으면 까닭을 돌려준다 */
  async function switchTo(
    read: (workspace: SavedWorkspace, drafts: Draft[]) => Promise<Content | string | null>,
    retryPath?: string,
  ): Promise<OpenFile | string | null> {
    const isStale = cancelPending()
    setOpening({ path: retryPath })
    try {
      for (;;) {
        const workspace = session.workspace()
        const content = await read(workspace, await readDrafts())
        if (isStale()) return null
        if (content === null || typeof content === 'string') {
          setOpening(null)
          setListOpen(true)
          return content
        }
        const saved = await flush()
        if (isStale()) return null
        if (!saved) {
          setOpening(null)
          setListOpen(false)
          return null
        }
        const { path, mode, baseText } = content
        if (session.open({ path, mode, baseText }, workspace)) return show(content)
        // 그사이 커밋이 정리돼 읽어 둔 내용이 옛것이 됐다. 처음부터 다시 읽는다
      }
    } catch (e) {
      if (isStale()) return null
      setOpening(null)
      if (e instanceof AuthError) {
        // 새 토큰을 받으면 열려 있던 파일로 돌아온다
        setListOpen(file === null)
        onAuthError()
      } else {
        setListOpen(true)
        setFailure({ text: errorText(e), retryPath })
      }
      return null
    }
  }

  async function openFile(path: string) {
    if (path === file?.path) return closeList()
    const result = await switchTo((workspace, drafts) => readContent(gh, workspace, drafts, path), path)
    if (typeof result === 'string') setFailure({ text: result })
  }

  async function createFile(path: string): Promise<string | null> {
    const result = await switchTo(async ({ tree }, drafts) => {
      // 화면의 목록이 아니라 방금 읽은 초안으로 확인한다. 이미 있는 초안을 빈 파일로 덮으면 되살릴 수 없다
      const existing = [...tree.entries.map((e) => e.path), ...drafts.map((d) => d.path), ...tree.blocked]
      // 저장에 실패한 새 파일은 초안에도 없고 편집기에만 있다
      if (file) existing.push(file.path)
      return newPathError(path, existing) ?? { path, mode: '100644', baseText: null, text: '' }
    })
    if (result === null || typeof result === 'string') return result
    // 한 글자도 치기 전에 앱이 꺼져도 새 파일이 남게 한다
    result.autosave.change('')
    result.autosave.flush().catch(() => {})
    return null
  }

  function openList() {
    cancelPending()
    setListOpen(true)
    // 방금 고친 파일이 목록을 연 뒤에 위로 올라가면 다른 줄을 누르게 되므로, 기다리지 않고 저장한다
    void flush()
  }

  /** 열려 있던 파일로 돌아간다 */
  function closeList() {
    cancelPending()
    setListOpen(false)
  }

  /** 위의 화면으로 간다. 다른 브랜치를 열면 편집기가 사라지므로, 거기에만 있는 글이 없을 때만 떠난다 */
  async function leave(to: Above) {
    // 올리던 커밋은 여기서 정리해야 하고, 되돌리던 글은 다 지우기 전에 다시 열면 되살아난다
    if (commit.locked || commit.busy === 'undo') return
    const isStale = cancelPending()
    setLeavingFor(to)
    const saved = await flush()
    if (isStale()) return
    setLeavingFor(null)
    // 저장하지 못했거나 아무것도 고르지 않고 돌아오면, 열려 있던 파일을 보여준다
    setListOpen(file === null)
    if (saved) onLeave(to)
  }

  async function openChanges() {
    const isStale = cancelPending()
    const saved = await flush()
    if (isStale()) return
    if (!saved) return setListOpen(false)
    try {
      await readDrafts()
      if (isStale()) return
      commit.suggestName()
      setUndoFailed(null)
      setChangesOpen(true)
      // 첫 파일을 여는 중이었으면 닫았을 때 보여줄 것이 목록뿐이다
      if (!file) setListOpen(true)
    } catch (e) {
      if (isStale()) return
      setListOpen(true)
      setFailure({ text: errorText(e) })
    }
  }

  /** 초안을 지운다. 열려 있으면 편집기도 원래 내용으로 바꾸고, 새 파일이면 닫는다 */
  async function undo(path: string) {
    const draft = (await session.drafts()).find((d) => d.path === path)
    if (draft) {
      const discarded = session.discard(path)
      const opened = file?.path === path ? file : null
      if (opened) {
        opened.undone = discarded.then(
          () => true,
          () => false,
        )
      }
      await discarded
      if (opened) {
        const original = draft.baseText === null ? null : makeOpenFile(path, draft.baseText, opened.editorKey + 1)
        setFile(original)
        if (!original) setListOpen(true)
        setSaveFailed(false)
      }
    }
    await refreshDrafts()
  }

  async function undoFile(path: string) {
    try {
      await commit.undo(() => undo(path))
    } catch (e) {
      // 변경 화면이 닫혔으면 알릴 곳이 여기뿐이다. 되돌리는 동안에는 다시 열 수 없다
      // 되돌리기가 끝났을 때의 것을 봐야 한다
      if (!latest.current?.changesOpen) setUndoFailed(path)
      throw e
    }
  }

  /** 오래 쉬었다 돌아왔으면, 브랜치가 바뀌었고 잃을 것이 없을 때만 새로 연다. 같으면 보던 자리를 둔다 */
  async function refreshAfterBreak() {
    const typed = inputs.current
    // 초안을 읽은 뒤의 것을 봐야 하므로 순서를 바꾸지 않는다
    const somethingToLose = async () => {
      if ((await session.drafts()).length > 0 || inputs.current !== typed) return true
      const now = latest.current
      // 열린 변경 화면에는 본 결과, PR 보기, 적던 커밋 메시지가 있을 수 있다
      if (!now || now.hidden || now.changesOpen) return true
      const { locked, unseen, awaitsPullRequest } = now.commit
      // locked는 올리는 중이거나 올린 커밋이 정리되지 않은 때다
      return locked || unseen || awaitsPullRequest
    }

    if (await somethingToLose()) return
    const { repo, branch, tree } = session.workspace()
    const moved = await gh.loadTree(repo, branch).then(
      (now) => now.headSha !== tree.headSha,
      (e) => {
        // 404는 합치고 지운 브랜치다. 다시 열면 다시 골라 달라고 알린다
        if (e instanceof ApiError && e.status === 404) return true
        throw e
      },
    )
    if (!moved) return
    // 새로고침이 취소되면 저장부터 다시 한다. 그사이에 잃을 것이 생겼으면 그만둔다
    const reloadIfNothingToLose = async () => {
      await saveEverything()
      if (await somethingToLose()) return
      reloadPage(() => reloadIfNothingToLose().catch(() => {}))
    }
    await reloadIfNothingToLose()
  }

  // 되돌리는 동안 버린 글을 다시 열거나 이어 쓰면, 그 글이 되살아나거나 새로 친 글자까지 버려진다
  const covered = changesOpen || commit.busy === 'undo'
  const changesButton = <ChangesButton count={drafts.length} commit={commit} onClick={() => void openChanges()} />
  const loading = opening && <p role="status">불러오는 중이에요</p>

  return (
    <>
      {/* 목록이나 연결 화면에 가려지면 안 되므로 바깥에 둔다 */}
      {saveFailed && <Notice text="폰에 저장하지 못했어요. 이 화면을 닫지 마세요" onRetry={() => void flush()} />}
      {/* 여기서 다시 버리면 그 뒤에 친 글까지 묻지 않고 사라지므로, 확인을 거치는 변경 화면으로 보낸다 */}
      {!hidden && undoFailed !== null && (
        <Notice
          text={`${fileName(undoFailed)} 파일을 되돌리지 못했어요. 고친 내용은 그대로 있어요. 변경 화면에서 다시 되돌려 주세요`}
        />
      )}
      <main className="workspace" hidden={hidden}>
        <div className="open-file" inert={listOpen || covered}>
          <header className="topbar">
            <button type="button" aria-label="파일 목록" onClick={openList}>
              ←
            </button>
            {file && <h1>{fileName(file.path)}</h1>}
            {drafts.some((draft) => draft.path === file?.path) && <Unsynced />}
            {changesButton}
          </header>
          {file && (
            <>
              <Editor
                key={file.editorKey}
                path={file.path}
                text={file.text}
                onChange={file.autosave.change}
                onView={setView}
              />
              <KeyBar view={view} />
            </>
          )}
          {!listOpen && loading}
        </div>
        {listOpen && (
          <FileList
            workspace={session.workspace()}
            drafts={drafts}
            openPath={file?.path ?? null}
            openingPath={opening?.path}
            covered={covered}
            uploading={commit.locked}
            changesButton={changesButton}
            onPick={(path) => void openFile(path)}
            onCreate={createFile}
            onUp={() => void leave('branches')}
            onClose={closeList}
          >
            {loading}
            {/* 그동안 ←가 꺼져 있는 까닭이다 */}
            {commit.busy === 'check' && <p role="status">{CHECKING}</p>}
            {failure ? (
              <Notice
                text={failure.text}
                onRetry={failure.retryPath === undefined ? undefined : () => void openFile(failure.retryPath!)}
              />
            ) : (
              draftsError !== null && <Notice text={errorText(draftsError)} onRetry={refreshDrafts} />
            )}
          </FileList>
        )}
        {changesOpen && (
          <Changes
            branch={session.workspace().branch}
            drafts={drafts}
            commit={commit}
            onUndo={undoFile}
            onClose={closeChanges}
          />
        )}
      </main>
    </>
  )
}
