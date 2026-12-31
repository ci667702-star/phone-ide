import type { EditorView } from '@codemirror/view'
import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { createAutosave } from '../editor/autosave'
import { Editor } from '../editor/Editor'
import { KeyBar } from '../editor/KeyBar'
import { AuthError, type GitHub } from '../github/client'
import type { Draft, SavedWorkspace } from '../store/db'
import type { DraftSession } from '../store/session'
import { newPathError, rememberOpenFile } from '../store/workspace'
import { Changes, ChangesButton, useCommit } from './Changes'
import { FileList, fileName, Unsynced } from './FileList'
import { errorText, Notice } from './Notice'
import { useBackToClose } from './useBackToClose'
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

interface WorkspaceProps {
  gh: GitHub
  session: DraftSession
  /** 이어서 열 파일. null이면 목록부터 보여준다 */
  initialPath: string | null
  /** 연결 화면이 떠 있는 동안 true. 편집기와 저장 전 글자를 잃지 않게, 없애지 않고 숨긴다 */
  hidden: boolean
  onAuthError(): void
  onChangeRepo(): void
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

export function Workspace({ gh, session, initialPath, hidden, onAuthError, onChangeRepo }: WorkspaceProps) {
  const startJob = useLatestJob()
  const [file, setFile] = useState<OpenFile | null>(null)
  const [view, setView] = useState<EditorView | null>(null)
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [listOpen, setListOpen] = useState(initialPath === null)
  const [opening, setOpening] = useState(false)
  const [failure, setFailure] = useState<{ text: string; retryPath?: string } | null>(null)
  const [saveFailed, setSaveFailed] = useState(false)
  const [changesOpen, setChangesOpen] = useState(false)
  const closeChanges = useBackToClose(changesOpen, () => setChangesOpen(false))
  /** 아직 끝나지 않은 되돌리기. 지우지 못했으면 false가 된다 */
  const undoing = useRef(new Set<Promise<boolean>>())
  const commit = useCommit({ gh, session, flush: flushAfterUndo, onCommitted: refreshDrafts, onAuthError })

  useEffect(() => {
    void refreshDrafts()
    if (initialPath !== null) void openFile(initialPath)
  }, [])

  // 파일을 바꾸거나 화면을 떠나면 그 파일의 자동 저장을 끝낸다
  useEffect(() => () => file?.autosave.dispose(), [file])

  function refreshDrafts(): Promise<void> {
    // 못 읽으면 ●만 늦게 바뀐다. 저장은 이미 끝났다
    return session.drafts().then(setDrafts, () => {})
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

  /** 여는 중이던 것을 그만두고 새 일을 시작한다 */
  function cancelOpening() {
    setOpening(false)
    setFailure(null)
    return startJob()
  }

  function makeOpenFile(path: string, text: string, editorKey = 0): OpenFile {
    const file: OpenFile = { path, text, editorKey, autosave: createAutosave((latest) => save(file, latest)) }
    return file
  }

  function show({ path, text }: Content): OpenFile {
    const next = makeOpenFile(path, text)
    // 저장이 끝난 바로 그때 바꾼다. 미루면 그 틈에 친 글자가 저장에 실패했을 때 남은 곳이 없다
    flushSync(() => {
      setFile(next)
      setOpening(false)
      setListOpen(false)
    })
    rememberOpenFile(session.workspace().repo, path)
    return next
  }

  /** read가 돌려준 내용으로 편집기를 바꾼다. 바꿨으면 새로 열린 파일을, 열 수 없으면 까닭을 돌려준다 */
  async function switchTo(
    read: (workspace: SavedWorkspace, drafts: Draft[]) => Promise<Content | string | null>,
    retryPath?: string,
  ): Promise<OpenFile | string | null> {
    const isStale = cancelOpening()
    setOpening(true)
    try {
      for (;;) {
        const workspace = session.workspace()
        const content = await read(workspace, await session.drafts())
        if (isStale()) return null
        if (content === null || typeof content === 'string') {
          setOpening(false)
          setListOpen(true)
          return content
        }
        const saved = await flush()
        if (isStale()) return null
        if (!saved) {
          setOpening(false)
          setListOpen(false)
          return null
        }
        const { path, mode, baseText } = content
        if (session.open({ path, mode, baseText }, workspace)) return show(content)
        // 그사이 커밋이 정리돼 읽어 둔 내용이 옛것이 됐다. 처음부터 다시 읽는다
      }
    } catch (e) {
      if (isStale()) return null
      setOpening(false)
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
    cancelOpening()
    setListOpen(true)
    // 방금 고친 파일이 목록을 연 뒤에 위로 올라가면 다른 줄을 누르게 되므로, 기다리지 않고 저장한다
    void flush()
  }

  function closeList() {
    cancelOpening()
    setListOpen(false)
  }

  async function changeRepo() {
    const isStale = cancelOpening()
    const saved = await flush()
    if (isStale()) return
    if (saved) onChangeRepo()
    else setListOpen(false)
  }

  async function openChanges() {
    const isStale = cancelOpening()
    const saved = await flush()
    if (isStale()) return
    if (!saved) return setListOpen(false)
    try {
      const drafts = await session.drafts()
      if (isStale()) return
      setDrafts(drafts)
      commit.suggestName()
      setChangesOpen(true)
      // 첫 파일을 여는 중이었으면 닫았을 때 보여줄 것이 목록뿐이다
      if (!file) setListOpen(true)
    } catch (e) {
      if (isStale()) return
      setListOpen(true)
      setFailure({ text: errorText(e) })
    }
  }

  /** 되돌리기를 누르고 바로 커밋해도 버린 내용이 올라가지 않게, 다 지워진 뒤에 저장한다 */
  async function flushAfterUndo(): Promise<boolean> {
    const undone = await Promise.all(undoing.current)
    return undone.every(Boolean) && flush()
  }

  function undo(path: string): Promise<void> {
    const work = discard(path)
    const done = work.then(
      () => true,
      () => false,
    )
    undoing.current.add(done)
    void done.then(() => undoing.current.delete(done))
    return work
  }

  /** 초안을 지운다. 열려 있으면 편집기도 원래 내용으로 바꾸고, 새 파일이면 닫는다 */
  async function discard(path: string) {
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
        // 그사이 다른 파일을 열었으면 그대로 둔다
        setFile((current) => (current === opened ? original : current))
        if (!original) setListOpen(true)
        setSaveFailed(false)
      }
    }
    await refreshDrafts()
  }

  const changesButton = <ChangesButton count={drafts.length} commit={commit} onClick={() => void openChanges()} />
  const loading = opening && <p role="status">불러오는 중이에요</p>

  return (
    <>
      {/* 목록이나 연결 화면에 가려지면 안 되므로 바깥에 둔다 */}
      {saveFailed && <Notice text="폰에 저장하지 못했어요. 이 화면을 닫지 마세요" onRetry={() => void flush()} />}
      <main className="workspace" hidden={hidden}>
        <div className="open-file" inert={listOpen || changesOpen}>
          <header className="topbar">
            <button type="button" aria-label="파일 목록" onClick={openList}>
              ☰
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
            covered={changesOpen}
            uploading={commit.locked}
            changesButton={changesButton}
            onPick={(path) => void openFile(path)}
            onCreate={createFile}
            onChangeRepo={() => void changeRepo()}
            onClose={closeList}
          >
            {loading}
            {failure && (
              <Notice
                text={failure.text}
                onRetry={failure.retryPath === undefined ? undefined : () => void openFile(failure.retryPath!)}
              />
            )}
          </FileList>
        )}
        {changesOpen && (
          <Changes
            branch={session.workspace().branch}
            drafts={drafts}
            commit={commit}
            onUndo={undo}
            onClose={closeChanges}
          />
        )}
      </main>
    </>
  )
}
