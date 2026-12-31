import { useEffect, useRef, useState } from 'react'
import { trackJob } from '../editor/autosave'
import { ApiError, AuthError, NetworkError, type GitHub } from '../github/client'
import {
  BranchExistsError,
  BranchRejectedError,
  commitDrafts,
  ConflictError,
  createPullRequest,
  suggestBranch,
} from '../github/commit'
import { listDrafts, write, type Draft, type SavedWorkspace } from '../store/db'
import type { DraftSession } from '../store/session'
import { lastMessage, rememberMessage } from '../store/workspace'
import { errorText } from './Notice'

const NAME_TAKEN = '이미 있는 브랜치예요. 다른 이름을 써 주세요'
const NAME_REFUSED = '깃허브가 이 브랜치를 받지 않았어요. 이름을 바꾸거나 레포의 규칙을 확인해 주세요'
const MAYBE_LANDED =
  '조금 전 커밋이 이미 올라갔을 수 있어요. 깃허브에서 확인하거나 새 브랜치 이름으로 커밋해 주세요'

/** 깃이 받아 주는 브랜치 이름인지 */
export const isBranchName = (name: string) =>
  !/^(HEAD)?$|[\s\x00-\x1f\x7f~^:?*[\\]|\.\.|@\{|\/\/|^[/-]|[/.]$|\.lock(\/|$)|(^|\/)\./.test(name)

/** 깃허브에 올라간 커밋. 폰에도 정리해야 끝난다 */
type Landed = {
  drafts: Draft[]
  next: SavedWorkspace
  title: string
  /** 브랜치도 이 커밋이 만들었다 */
  isNew: boolean
}

type Outcome =
  | { kind: 'committed'; branch: string }
  | { kind: 'failed'; text: string; canRetry: boolean }
  | { kind: 'bad-name'; text: string }
  | { kind: 'unsettled' }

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
  const [message, setMessage] = useState(() => lastMessage(session.workspace().repo))
  // 고르거나 적기 전에는 null이고, 지금 브랜치와 시각에 맞는 것을 보여준다
  const [picked, setPicked] = useState<'new' | 'current' | null>(null)
  const [typedName, setTypedName] = useState<string | null>(null)
  const [suggestedName, setSuggestedName] = useState('')
  const [busy, setBusy] = useState<Job | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [offer, setOffer] = useState<Offer | null>(null)
  const [unseen, setUnseen] = useState(false)
  // 화면이 다시 그려지기 전에 온 두 번째 누름도 막아야 하므로 state로는 늦다
  const running = useRef<Promise<void> | null>(null)
  /** 깃허브에 올라갔지만 폰에는 아직 정리하지 못한 커밋 */
  const landed = useRef<Landed | null>(null)
  /** 올라갔는지 모르는 채로 끝난 브랜치 */
  const unconfirmed = useRef(new Set<string>())

  useEffect(
    () =>
      trackJob(() => {
        // 정리하지 못한 채 새로고침하면 올라간 줄 모르고 또 커밋하게 된다
        if (landed.current && !running.current) throw new Error('올라간 커밋을 폰에 정리하지 못했습니다')
        return running.current
      }),
    [],
  )

  const target = picked ?? (session.workspace().branch.startsWith('phone/') ? 'current' : 'new')
  const newBranch = typedName ?? suggestedName

  /** 폰의 브라우저는 뒤로 보낸 페이지를 쉽게 버린다. 적던 메시지도 폰에 적어 둔다 */
  function writeMessage(text: string) {
    setMessage(text)
    rememberMessage(session.workspace().repo, text)
  }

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
    setBusy(job)
    try {
      await (running.current = work())
    } finally {
      running.current = null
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
    // 멈춘 탭은 이어서 올리지 않는다. 올라가도 폰에 적을 수 없어, 넘겨받은 탭에서 같은 변경을 또 커밋하게 된다
    const uploader: GitHub = { ...gh, request: (method, path, body) => write(() => gh.request(method, path, body)) }
    let next: SavedWorkspace
    try {
      next = await commitDrafts(uploader, workspace, drafts, text, isNew ? { kind: 'new', branch } : { kind: 'current' })
    } catch (e) {
      return explain(e, branch, isNew)
    }
    // 깃허브는 256자가 넘는 PR 제목을 거절한다
    landed.current = { drafts, next, title: text.split('\n', 1)[0].trim().slice(0, 256), isNew }
    await settle(landed.current)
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
  async function settle({ drafts, next, title, isNew }: Landed) {
    try {
      await session.settle(drafts, next)
    } catch {
      return finish({ kind: 'unsettled' })
    }
    landed.current = null
    const { repo, branch, defaultBranch } = next
    // 목록을 다시 읽는 사이에 페이지가 꺼져도, 끝난 커밋의 메시지가 다음 커밋에 나오지 않게 먼저 지운다
    rememberMessage(repo, '')
    await onCommitted(next)
    // 어디서 갈라져 나왔는지 모르거나 그 이름으로 다시 만든 브랜치면 기본 브랜치로 보낸다
    const base = next.base && next.base !== branch ? next.base : defaultBranch
    unconfirmed.current.clear()
    writeMessage('')
    setPicked(null)
    setTypedName(null)
    suggestName()
    setOffer((last) => {
      if (branch === base) return null
      // 같은 브랜치에 이어서 올린 커밋은 그 브랜치의 PR에 들어간다. 새로 만든 브랜치는 이름이 같아도 다른 브랜치다
      const same = !isNew && last?.head === branch ? last : null
      return { repo, head: branch, base, title, url: same?.url, refused: same?.refused }
    })
    finish({ kind: 'committed', branch })
  }

  const commit = () =>
    run('commit', async () => {
      try {
        // 이미 올라간 커밋은 다시 보내지 않고 정리만 한다
        await (landed.current ? settle(landed.current) : send())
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
          ? `PR을 만들지 못했어요. 이 브랜치의 PR이 이미 있는지, ${offer.base} 브랜치가 아직 있는지 확인해 주세요`
          : errorText(e)
        setOffer({ ...offer, refused: refused || offer.refused, failure: { text, canRetry: !refused } })
      }
      setUnseen(true)
    })

  return {
    message,
    setMessage: writeMessage,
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

export type Commit = ReturnType<typeof useCommit>
