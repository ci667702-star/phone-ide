import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { hangingIndent } from '../editor/wrapIndent'
import type { Draft } from '../store/db'
import './changes.css'
import { diffRows, type DiffRow } from './diffRows'
import { fileName, lastFolders } from './FileList'
import { errorText, Notice } from './Notice'
import type { Commit } from './useCommit'

const MAX_UNFOLDED = 200
const MAX_ROWS = 1000
/** 파일 목록에서도 알린다 */
export const CHECKING = '지난 커밋이 올라갔는지 확인하는 중이에요'

/** 변경 화면을 여는 버튼. 볼 것이 없으면 나오지 않는다 */
export function ChangesButton({ count, commit, onClick }: { count: number; commit: Commit; onClick(): void }) {
  const uploading = commit.busy === 'commit' || commit.busy === 'pr'
  const hasResult =
    commit.unseen || commit.outcome?.kind === 'unsettled' || (count === 0 && commit.awaitsPullRequest)
  // 깃허브에 없는 것이 있다는 주황은 고친 파일 수에만 쓴다
  if (uploading || hasResult) {
    return (
      <button type="button" className="changes-button" onClick={onClick}>
        {uploading ? '올리는 중' : '커밋 결과'}
      </button>
    )
  }
  if (count === 0) return null
  return (
    <button type="button" className="changes-button uncommitted" onClick={onClick}>
      {`변경 ${count}`}
    </button>
  )
}

interface ChangesProps {
  /** 지금 브랜치 */
  branch: string
  drafts: Draft[]
  commit: Commit
  /** 이 파일의 초안을 지운다. 지우지 못하면 거절된다 */
  onUndo(path: string): Promise<void>
  onClose(): void
}

export function Changes({ branch, drafts, commit, onUndo, onClose }: ChangesProps) {
  const root = useRef<HTMLElement>(null)
  const diffs = useMemo(() => new Map(drafts.map((draft) => [draft.path, diffRows(draft)])), [drafts])
  // 길면 모두 접어 두어야 커밋하는 칸이 멀어지지 않는다
  const [unfolded] = useState(() => {
    const total = Array.from(diffs.values(), (rows) => rows?.length ?? 0).reduce((sum, length) => sum + length, 0)
    return total <= MAX_UNFOLDED
  })
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set())

  // 결과는 맨 아래, 커밋 버튼 밑에 나온다
  useLayoutEffect(() => {
    if (!commit.unseen) return
    root.current!.scrollTop = root.current!.scrollHeight
    commit.markSeen()
  }, [commit.unseen])

  function toggle(path: string) {
    const next = new Set(toggled)
    if (!next.delete(path)) next.add(path)
    setToggled(next)
  }

  return (
    <section className="changes" aria-label="변경" ref={root}>
      <header>
        <button type="button" aria-label="닫기" onClick={onClose}>
          ✕
        </button>
        <h2>{drafts.length > 0 ? `변경 ${drafts.length}` : '변경'}</h2>
      </header>
      {drafts.length === 0 ? (
        <p className="no-changes">고친 파일이 없어요</p>
      ) : (
        <ul>
          {drafts.map((draft) => (
            <ChangedFile
              key={draft.path}
              draft={draft}
              rows={diffs.get(draft.path)!}
              unfolded={unfolded !== toggled.has(draft.path)}
              locked={commit.locked}
              onToggle={() => toggle(draft.path)}
              onUndo={() => onUndo(draft.path)}
            />
          ))}
        </ul>
      )}
      <CommitForm branch={branch} hasChanges={drafts.length > 0} commit={commit} />
    </section>
  )
}

interface ChangedFileProps {
  draft: Draft
  rows: DiffRow[] | null
  unfolded: boolean
  locked: boolean
  onToggle(): void
  onUndo(): Promise<void>
}

function ChangedFile({ draft, rows, unfolded, locked, onToggle, onUndo }: ChangedFileProps) {
  const [asking, setAsking] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const isNew = draft.baseText === null
  const count = (sign: string) => rows?.filter((row) => row.sign === sign).length

  async function undo() {
    setFailure(null)
    try {
      await onUndo()
    } catch (e) {
      setFailure(errorText(e))
    }
  }

  return (
    <li>
      <div className="change-head">
        <button type="button" className="change-name" aria-expanded={unfolded} onClick={onToggle}>
          <span className="file-name">{fileName(draft.path)}</span> <span className="file-folder">{lastFolders(draft.path)}</span>
        </button>
        {isNew && <span className="change-size">새 파일</span>}
        {!isNew && rows && <span className="change-size">{`+${count('+')} -${count('-')}`}</span>}
        {/* 묻는 동안 자리를 비워 둔다. 줄이 밀리거나 확인 버튼이 여기 오면 빠른 두 번째 누름이 그것을 누른다 */}
        <button
          type="button"
          className="quiet"
          style={{ visibility: asking ? 'hidden' : undefined }}
          disabled={locked}
          onClick={() => setAsking(true)}
        >
          되돌리기
        </button>
      </div>
      {asking && (
        <div className="undo-check">
          <p>{isNew ? '파일이 사라져요' : '고친 내용이 사라져요'}</p>
          <button type="button" className="danger" disabled={locked} onClick={undo}>
            되돌리기
          </button>
          <button type="button" className="quiet" disabled={locked} onClick={() => setAsking(false)}>
            취소
          </button>
          {failure && <p role="alert">{failure}</p>}
        </div>
      )}
      {unfolded && <Diff rows={rows} />}
    </li>
  )
}

function Diff({ rows }: { rows: DiffRow[] | null }) {
  if (!rows) return <p className="no-diff">바뀐 곳이 너무 많아 보여줄 수 없어요. 커밋은 할 수 있어요</p>
  // 내용이 같은 초안은 저장되지 않으므로, 바뀐 줄이 없으면 빈 새 파일이다
  if (rows.length === 0) return <p className="no-diff">빈 파일이에요</p>
  return (
    <>
      <div className="diff">
        <table>
          <tbody>
            {rows.slice(0, MAX_ROWS).map(({ sign, number, text, afterGap }, i) => (
              <tr key={i} className={[rowClass[sign], afterGap && 'after-gap'].filter(Boolean).join(' ') || undefined}>
                <td>{number}</td>
                <td style={hangStyle(text)}>{sign + text}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > MAX_ROWS && <p className="no-diff">{`${rows.length - MAX_ROWS}줄 더 있어요`}</p>}
    </>
  )
}

const rowClass = { '+': 'added', '-': 'removed', ' ': '', '': 'note' }

/** 꺾인 줄을 편집기와 같은 자리에 잇는다. 맨 앞의 +나 -가 한 칸을 더 쓴다 */
function hangStyle(text: string) {
  const hang = hangingIndent(text)
  return { '--hang': hang > 0 ? hang + 1 : 0 } as CSSProperties
}

function CommitForm({ branch, hasChanges, commit }: { branch: string; hasChanges: boolean; commit: Commit }) {
  const id = useId()
  const status = useRef<HTMLDivElement>(null)
  const { busy, locked, outcome, offer } = commit
  const canCommit = !locked && hasChanges && commit.message.trim() !== ''
  const badName = outcome?.kind === 'bad-name' && !busy ? outcome.text : null

  // 누른 커밋하기가 사라지면 초점도 사라져, 화면 낭독기가 있던 자리를 잃는다. 결과에서 이어 가게 한다
  useLayoutEffect(() => {
    if (!hasChanges && document.activeElement === document.body) status.current!.focus()
  }, [hasChanges])

  return (
    <div className="commit-form">
      {/* 보낼 것이 없으면 커밋의 결과가 맨 앞에 온다 */}
      {hasChanges && (
        <>
          <label htmlFor={`${id}-message`}>커밋 메시지</label>
          <textarea
            id={`${id}-message`}
            rows={3}
            // 지난 커밋을 확인하는 동안에도 다음 메시지는 적을 수 있다. 브랜치는 그 결과에 따라 바뀐다
            disabled={locked && busy !== 'check'}
            value={commit.message}
            onChange={(event) => commit.setMessage(event.target.value)}
          />
          <div role="radiogroup" aria-labelledby={`${id}-branch`}>
            <p id={`${id}-branch`}>커밋할 브랜치</p>
            <label>
              <input
                type="radio"
                name={`${id}-target`}
                disabled={locked}
                checked={commit.target === 'new'}
                onChange={() => commit.setTarget('new')}
              />
              새 브랜치
            </label>
            <input
              type="text"
              aria-label="새 브랜치 이름"
              aria-describedby={badName ? `${id}-bad-name` : undefined}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              disabled={locked}
              value={commit.newBranch}
              onChange={(event) => commit.setNewBranch(event.target.value)}
            />
            {badName && (
              <p id={`${id}-bad-name`} role="alert">
                {badName}
              </p>
            )}
            <label>
              <input
                type="radio"
                name={`${id}-target`}
                disabled={locked}
                checked={commit.target === 'current'}
                onChange={() => commit.setTarget('current')}
              />
              {`지금 브랜치에 바로 (${branch})`}
            </label>
          </div>
          <button type="button" className="commit" disabled={!canCommit} onClick={commit.commit}>
            커밋하기
          </button>
        </>
      )}
      <div role="status" tabIndex={-1} ref={status}>
        {busy === 'commit' && <p>올리는 중이에요</p>}
        {busy === 'pr' && <p>PR을 만드는 중이에요</p>}
        {busy === 'check' && <p>{CHECKING}</p>}
        {!busy && outcome?.kind === 'committed' && (
          <p>
            {/* 나중에 찾은 커밋에는 그 뒤에 쓴 것이 없다. 이번에 커밋한 것처럼 보이면 안 된다 */}
            {outcome.foundLater && hasChanges
              ? `지난 커밋은 ${outcome.branch} 브랜치에 올라가 있었어요. 지금 변경은 아직 커밋하지 않았어요`
              : `${outcome.branch} 브랜치에 커밋했어요`}
          </p>
        )}
      </div>
      {!busy && outcome?.kind === 'failed' && (
        <Notice text={outcome.text} onRetry={outcome.canRetry && canCommit ? commit.commit : undefined} />
      )}
      {!busy && outcome?.kind === 'unsettled' && (
        <Notice text="커밋은 올라갔는데 폰에 저장하지 못했어요. 이 화면을 닫지 마세요" onRetry={commit.commit} />
      )}
      {/* 올라간 커밋이 정리될 때까지는 offer가 그 앞의 커밋 것이다 */}
      {offer && busy !== 'commit' && outcome?.kind !== 'unsettled' && (
        <div className="pull-request">
          {/* 그 뒤의 커밋이 실패했으면, 어느 커밋의 PR인지 알 수 있어야 한다 */}
          {outcome?.kind !== 'committed' && <p>{`지난 커밋은 ${offer.head} 브랜치에 있어요`}</p>}
          {offer.url ? (
            <a href={offer.url} target="_blank" rel="noreferrer">
              PR 보기
            </a>
          ) : (
            <>
              {/* PR은 만들자마자 남에게 보이므로, 어디로 가는지 누르기 전에 알 수 있어야 한다 */}
              <p className="pull-request-target">{`${offer.head} → ${offer.base}`}</p>
              <button type="button" className="primary" disabled={locked} onClick={() => commit.openPullRequest(offer)}>
                PR 만들기
              </button>
            </>
          )}
          {offer.failure && !busy && (
            <Notice
              text={offer.failure.text}
              onRetry={offer.failure.canRetry ? () => commit.openPullRequest(offer) : undefined}
            />
          )}
        </div>
      )}
    </div>
  )
}
