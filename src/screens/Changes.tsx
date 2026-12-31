import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ApiError, AuthError, NetworkError, type GitHub } from '../github/client'
import {
  BranchExistsError,
  BranchRejectedError,
  commitDrafts,
  ConflictError,
  createPullRequest,
  suggestBranch,
} from '../github/commit'
import { listDrafts, type Draft, type SavedWorkspace } from '../store/db'
import type { DraftSession } from '../store/session'
import './changes.css'
import { diffRows, type DiffRow } from './diffRows'
import { fileName, lastFolders } from './FileList'
import { errorText, Notice } from './Notice'

const MAX_UNFOLDED = 200
const MAX_ROWS = 1000

const NAME_TAKEN = '이미 있는 브랜치예요. 다른 이름을 써 주세요'
const NAME_REFUSED = '깃허브가 이 브랜치 이름을 받지 않았어요. 다른 이름을 써 주세요'
const MAYBE_LANDED =
  '조금 전 커밋이 이미 올라갔을 수 있어요. 깃허브에서 확인하거나 새 브랜치 이름으로 커밋해 주세요'

/** 깃이 받아 주는 브랜치 이름인지 */
export const isBranchName = (name: string) =>
  !/^(HEAD)?$|[\s\x00-\x1f\x7f~^:?*[\\]|\.\.|@\{|\/\/|^[/-]|[/.]$|\.lock(\/|$)|(^|\/)\./.test(name)

/** 깃허브에 올라간 커밋. 폰에도 정리해야 끝난다 */
type Landed = { drafts: Draft[]; next: SavedWorkspace; title: string }

type Outcome =
  | { kind: 'committed'; branch: string }
  | { kind: 'failed'; text: string; canRetry: boolean }
  | { kind: 'bad-name'; text: string }
  | { kind: 'unsettled'; landed: Landed }

/** 마지막 커밋으로 만들 PR. 만들었으면 url이 있다 */
type Offer = {
  repo: string
  head: string
  base: string
  title: string
  url?: string
  /** 깃허브가 거절한 적이 있다. 앱을 다시 켜기 전에 만든 PR이 이미 있을 수 있다 */
  refused?: boolean
  failure?: { text: string; canRetry: boolean }
}

type Job = 'commit' | 'pr' | 'undo'

interface CommitOptions {
  gh: GitHub
  session: DraftSession
  /** 열린 파일을 저장한다. 저장하지 못했으면 false */
  flush(): Promise<boolean>
  /** 폰에 정리까지 끝난 뒤 부른다 */
  onCommitted(next: SavedWorkspace): Promise<void>
  onAuthError(): void
}

/** 커밋과 PR. 변경 화면을 닫아도 적던 메시지와 올리는 중인 커밋이 남게, 작업 공간이 들고 있는다 */
export function useCommit({ gh, session, flush, onCommitted, onAuthError }: CommitOptions) {
  const [message, setMessage] = useState('')
  // 고르거나 적기 전에는 null이고, 지금 브랜치와 시각에 맞는 것을 보여준다
  const [picked, setPicked] = useState<'new' | 'current' | null>(null)
  const [typedName, setTypedName] = useState<string | null>(null)
  const [suggestedName, setSuggestedName] = useState('')
  const [busy, setBusy] = useState<Job | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [offer, setOffer] = useState<Offer | null>(null)
  const [unseen, setUnseen] = useState(false)
  // 화면이 다시 그려지기 전에 온 두 번째 누름도 막아야 하므로 state로는 늦다
  const running = useRef(false)
  /** 올라갔는지 모르는 채로 끝난 브랜치 */
  const unconfirmed = useRef(new Set<string>())

  const target = picked ?? (session.workspace().branch.startsWith('phone/') ? 'current' : 'new')
  const newBranch = typedName ?? suggestedName

  function suggestName() {
    const name = suggestBranch(new Date())
    // 같은 분에 방금 만든 브랜치와 겹치지 않게 한다
    setSuggestedName(name === session.workspace().branch ? `${name}-2` : name)
  }

  function setTarget(target: 'new' | 'current') {
    setPicked(target)
    if (outcome?.kind === 'bad-name') setOutcome(null)
  }

  function finish(outcome: Outcome) {
    setOutcome(outcome)
    setUnseen(true)
  }

  const fail = (text: string, canRetry = false) => finish({ kind: 'failed', text, canRetry })

  /** 앞선 결과를 지운다. 보내지 못하고 끝나면 이번에 누른 것의 결과처럼 보인다 */
  function forgetResults() {
    setOutcome(null)
    setOffer((offer) => offer && { ...offer, failure: undefined })
  }

  /** 깃허브에 쓰는 일과 되돌리기는 한 번에 하나만 한다. 되돌리는 중에 커밋하면 버린 내용이 올라간다 */
  async function run(job: Job, work: () => Promise<void>) {
    if (running.current) return
    running.current = true
    setBusy(job)
    try {
      await work()
    } finally {
      running.current = false
      setBusy(null)
    }
  }

  async function send() {
    forgetResults()
    const isNew = target === 'new'
    const name = newBranch.trim()
    if (isNew && !isBranchName(name)) return finish({ kind: 'bad-name', text: '쓸 수 없는 브랜치 이름이에요' })

    // 저장하지 못한 글자가 있으면 보내지 않는다. 그 글자만 빠진 커밋이 된다
    if (!(await flush())) return
    const workspace = session.workspace()
    const drafts = await session.drafts()
    if (drafts.length === 0) return
    // 그 이름으로 남은 초안에 이 커밋의 정리가 섞이면 안 된다
    if (isNew && (await listDrafts(workspace.repo, name)).length > 0) {
      return finish({ kind: 'bad-name', text: NAME_TAKEN })
    }

    const branch = isNew ? name : workspace.branch
    const text = message.trim()
    // 다시 시도할 때 이름이 바뀌면 같은 커밋이 두 브랜치에 올라갈 수 있다
    if (isNew) setTypedName(name)
    let next: SavedWorkspace
    try {
      next = await commitDrafts(gh, workspace, drafts, text, isNew ? { kind: 'new', branch } : { kind: 'current' })
    } catch (e) {
      return explain(e, branch, isNew)
    }
    // 깃허브는 256자가 넘는 PR 제목을 거절한다
    await settle({ drafts, next, title: text.split('\n', 1)[0].trim().slice(0, 256) })
  }

  /** 올리지 못한 까닭을 알린다 */
  function explain(e: unknown, branch: string, isNew: boolean) {
    if (e instanceof AuthError) return onAuthError()
    const maybeLanded = unconfirmed.current.has(branch)
    if (e instanceof BranchExistsError) {
      return maybeLanded ? fail(MAYBE_LANDED) : finish({ kind: 'bad-name', text: NAME_TAKEN })
    }
    if (e instanceof ConflictError) {
      setPicked('new')
      return fail(maybeLanded ? MAYBE_LANDED : '그사이 브랜치가 바뀌었어요. 새 브랜치에 커밋해 주세요')
    }
    if (e instanceof BranchRejectedError) {
      // 회사 규칙에 걸렸거나, 이미 있는 phone 브랜치 때문에 phone/…을 만들 수 없는 이름이다
      if (isNew) return finish({ kind: 'bad-name', text: NAME_REFUSED })
      setPicked('new')
      return fail('이 브랜치에는 바로 커밋할 수 없어요. 새 브랜치에 커밋해 주세요')
    }
    // 4xx는 확실한 거절이다. 그 밖에는 올라갔는데 답만 받지 못했을 수 있다
    if (!(e instanceof ApiError && e.status >= 400 && e.status < 500)) unconfirmed.current.add(branch)
    const text =
      e instanceof NetworkError
        ? '인터넷이 끊겨 커밋됐는지 확인하지 못했어요. 코드는 폰에 남아 있어요'
        : errorText(e)
    fail(text, true)
  }

  /** 올라간 커밋을 폰에도 정리한다 */
  async function settle(landed: Landed) {
    const { drafts, next, title } = landed
    try {
      await session.settle(drafts, next)
    } catch {
      return finish({ kind: 'unsettled', landed })
    }
    await onCommitted(next)
    const { repo, branch, defaultBranch } = next
    unconfirmed.current.clear()
    setMessage('')
    setPicked(null)
    setTypedName(null)
    suggestName()
    setOffer((last) => {
      if (branch === defaultBranch) return null
      // 같은 브랜치에 이어서 올린 커밋은 그 브랜치의 PR에 들어간다
      const same = last?.head === branch ? last : null
      return { repo, head: branch, base: defaultBranch, title, url: same?.url, refused: same?.refused }
    })
    finish({ kind: 'committed', branch })
  }

  const commit = () =>
    run('commit', async () => {
      try {
        // 이미 올라간 커밋은 다시 보내지 않고 정리만 한다
        await (outcome?.kind === 'unsettled' ? settle(outcome.landed) : send())
      } catch (e) {
        // 폰의 저장소를 읽지 못했다. 보낸 것은 없다
        fail(errorText(e), true)
      }
    })

  const openPullRequest = (offer: Offer) =>
    run('pr', async () => {
      try {
        setOffer({ ...offer, url: await createPullRequest(gh, offer), failure: undefined })
      } catch (e) {
        if (e instanceof AuthError) return onAuthError()
        const refused = e instanceof ApiError && e.status === 422
        const text = refused
          ? 'PR을 만들지 못했어요. 이 브랜치의 PR이 이미 있는지 확인해 주세요'
          : errorText(e)
        setOffer({ ...offer, refused: refused || offer.refused, failure: { text, canRetry: !refused } })
      }
      setUnseen(true)
    })

  return {
    message,
    setMessage,
    target,
    setTarget,
    newBranch,
    setNewBranch(name: string) {
      setTypedName(name)
      setTarget('new')
    },
    suggestName,
    busy,
    /** 하던 일이 끝나지 않았거나 올린 커밋이 정리되지 않아, 변경을 고치거나 레포를 떠나면 안 된다 */
    locked: busy !== null || outcome?.kind === 'unsettled',
    outcome,
    offer,
    /** 마지막 커밋의 PR을 만들 일이 남아 있다 */
    awaitsPullRequest: offer !== null && !offer.url && !offer.refused,
    /** 변경 화면이 닫힌 사이에 끝나 아직 보여주지 못한 결과가 있다 */
    unseen,
    markSeen: () => setUnseen(false),
    commit: () => void commit(),
    openPullRequest: (offer: Offer) => void openPullRequest(offer),
    /** work로 초안을 지운다. 지우지 못하면 거절된다 */
    undo: (work: () => Promise<void>) =>
      run('undo', () => {
        forgetResults()
        return work()
      }),
  }
}

type Commit = ReturnType<typeof useCommit>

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
                <td>{sign + text}</td>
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

function CommitForm({ branch, hasChanges, commit }: { branch: string; hasChanges: boolean; commit: Commit }) {
  const id = useId()
  const { busy, locked, outcome, offer } = commit
  const canCommit = !locked && hasChanges && commit.message.trim() !== ''
  const badName = outcome?.kind === 'bad-name' && !busy ? outcome.text : null

  return (
    <div className="commit-form">
      <label htmlFor={`${id}-message`}>커밋 메시지</label>
      <textarea
        id={`${id}-message`}
        rows={3}
        disabled={locked}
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
      <div role="status">
        {busy === 'commit' && <p>올리는 중이에요</p>}
        {busy === 'pr' && <p>PR을 만드는 중이에요</p>}
        {!busy && outcome?.kind === 'committed' && <p>{`${outcome.branch} 브랜치에 커밋했어요`}</p>}
      </div>
      {!busy && outcome?.kind === 'failed' && (
        <Notice text={outcome.text} onRetry={outcome.canRetry && canCommit ? commit.commit : undefined} />
      )}
      {!busy && outcome?.kind === 'unsettled' && (
        <Notice text="커밋은 올라갔는데 폰에 저장하지 못했어요. 이 화면을 닫지 마세요" onRetry={commit.commit} />
      )}
      {offer && busy !== 'commit' && (
        <div className="pull-request">
          {/* 그 뒤의 커밋이 실패했으면, 어느 커밋의 PR인지 알 수 있어야 한다 */}
          {outcome?.kind !== 'committed' && <p>{`지난 커밋은 ${offer.head} 브랜치에 있어요`}</p>}
          {offer.url ? (
            <a href={offer.url} target="_blank" rel="noreferrer">
              PR 보기
            </a>
          ) : (
            <button type="button" className="primary" disabled={locked} onClick={() => commit.openPullRequest(offer)}>
              PR 만들기
            </button>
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
