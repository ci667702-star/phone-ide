import { useId, useMemo, useState, type ReactNode } from 'react'
import type { Draft, SavedWorkspace } from '../store/db'

const MAX_ROWS = 200

export const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** 이름이 같은 파일을 구별해 주는 마지막 두 폴더 */
export function lastFolders(path: string): string {
  const folders = path.split('/').slice(0, -1)
  return (folders.length > 2 ? '…/' : '') + folders.slice(-2).join('/')
}

export function Unsynced() {
  return (
    <span className="unsynced" role="img" aria-label="커밋 안 됨">
      ●
    </span>
  )
}

interface FileListProps {
  workspace: SavedWorkspace
  drafts: Draft[]
  /** 열려 있는 파일. 없으면 돌아갈 편집기가 없다 */
  openPath: string | null
  /** 눌러서 여는 중인 파일 */
  openingPath?: string
  /** 변경 화면이 위를 덮고 있거나, 되돌리는 중이라 쓸 수 없다 */
  covered: boolean
  /** 커밋이 올라가 정리될 때까지는 레포를 떠날 수 없다 */
  uploading: boolean
  changesButton: ReactNode
  /** 파일을 여는 중이라는 표시나 열지 못한 까닭 */
  children: ReactNode
  onPick(path: string): void
  /** 만들 수 없으면 까닭을 돌려준다 */
  onCreate(path: string): Promise<string | null>
  /** 한 단계 위인 브랜치로 간다 */
  onUp(): void
  /** 열려 있는 파일로 돌아간다 */
  onClose(): void
}

export function FileList(props: FileListProps) {
  const { repo, branch, tree } = props.workspace
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)

  const paths = useMemo(() => tree.entries.map((entry) => entry.path).sort(), [tree])
  const changed = new Set(props.drafts.map((draft) => draft.path))
  const needle = query.trim().toLowerCase()
  const found = [...changed, ...paths.filter((path) => !changed.has(path))].filter((path) =>
    path.toLowerCase().includes(needle),
  )

  return (
    <section className="file-list" aria-label="파일 목록" inert={props.covered}>
      <header>
        <button type="button" aria-label="브랜치 목록" disabled={props.uploading} onClick={props.onUp}>
          ←
        </button>
        <div className="file-list-title">
          <h2>{repo}</h2>
          <p>{branch}</p>
        </div>
        {props.openPath !== null && (
          <button type="button" onClick={props.onClose}>
            편집으로 돌아가기
          </button>
        )}
      </header>
      {props.children}
      <input
        type="search"
        aria-label="파일 이름이나 경로 검색"
        placeholder="파일 이름이나 경로 검색"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="file-actions">
        <button type="button" disabled={tree.truncated} aria-expanded={creating} onClick={() => setCreating(!creating)}>
          ＋ 새 파일
        </button>
        {props.changesButton}
      </div>
      {tree.truncated && (
        <>
          <p>파일이 너무 많아 새 파일은 만들 수 없어요</p>
          <p>파일이 너무 많아 일부만 보여요</p>
        </>
      )}
      {creating && <NewFileForm openPath={props.openPath} onCreate={props.onCreate} />}
      <div className="file-rows">
        <ul>
          {found.slice(0, MAX_ROWS).map((path) => (
            <li key={path}>
              <button
                type="button"
                className="file-row"
                aria-busy={path === props.openingPath || undefined}
                onClick={() => props.onPick(path)}
              >
                {changed.has(path) && <Unsynced />}
                <span className="file-name">{fileName(path)}</span>
                <span className="file-folder">{lastFolders(path)}</span>
              </button>
            </li>
          ))}
        </ul>
        {found.length > MAX_ROWS && <p>{`${found.length - MAX_ROWS}개 더 있어요. 검색해서 찾아 주세요`}</p>}
        {found.length === 0 && <p>맞는 파일이 없어요</p>}
      </div>
    </section>
  )
}

function NewFileForm({ openPath, onCreate }: Pick<FileListProps, 'openPath' | 'onCreate'>) {
  const fieldId = useId()
  const errorId = useId()
  // 폰에서 긴 패키지 경로를 치지 않게, 열린 파일의 폴더를 채워 둔다
  const [path, setPath] = useState(() => openPath?.slice(0, openPath.lastIndexOf('/') + 1) ?? '')
  const [error, setError] = useState<string | null>(null)

  return (
    <form
      className="new-file"
      onSubmit={async (event) => {
        event.preventDefault()
        setError(await onCreate(path.trim()))
      }}
    >
      <label htmlFor={fieldId}>새 파일 경로</label>
      <input
        id={fieldId}
        autoFocus
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        aria-describedby={error ? errorId : undefined}
        value={path}
        onChange={(event) => setPath(event.target.value)}
      />
      {error && (
        <p id={errorId} role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="primary">
        만들기
      </button>
    </form>
  )
}
