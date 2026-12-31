import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { trackJob } from '../editor/autosave'
import { ApiError, AuthError, NetworkError, type GitHub } from '../github/client'
import {
  BranchExistsError,
  BranchRejectedError,
  commitDrafts,
  ConflictError,
  createPullRequest,
  isOnBranch,
  suggestBranch,
  type Target,
} from '../github/commit'
import { listDrafts, write, type SavedWorkspace, type SentCommit } from '../store/db'
import type { DraftSession } from '../store/session'
import { lastMessage, rememberMessage } from '../store/workspace'
import { errorText } from './Notice'

const NAME_TAKEN = '이미 있는 브랜치예요. 다른 이름을 써 주세요'
const NAME_REFUSED = '깃허브가 이 브랜치를 받지 않았어요. 이름을 바꾸거나 레포의 규칙을 확인해 주세요'
const NO_PR_PERMISSION =
  '토큰에 PR을 만들 권한이 없어요. 토큰의 Pull requests 권한을 Read and write로 바꾼 뒤 다시 시도해 주세요'

/** 깃이 받아 주는 브랜치 이름인지 */
export const isBranchName = (name: string) =>
  !/^(HEAD)?$|[\s\x00-\x1f\x7f~^:?*[\\]|\.\.|@\{|\/\/|^[/-]|[/.]$|\.lock(\/|$)|(^|\/)\./.test(name)

/** 깃허브가 분명히 거절했는지(4xx). 그 밖에는 올라갔는데 답만 받지 못했을 수 있다 */
const isRefused = (e: unknown) =>
  [AuthError, BranchExistsError, BranchRejectedError, ConflictError].some((refusal) => e instanceof refusal) ||
  (e instanceof ApiError && e.status >= 400 && e.status < 500)

/** 토큰에 이 일을 할 권한이 없다는 답인지. 요청이 너무 많아도 403이라 문구까지 본다 */
const lacksPermission = ({ status, message }: ApiError) =>
  status === 404 || (status === 403 && message === 'Resource not accessible by personal access token')

/** 깃허브에 올라간 커밋. 폰에도 정리해야 끝난다 */
type Landed = SentCommit & {
  /** 답을 받지 못했다가 나중에야 올라간 줄 알았다. 그사이 폰의 변경이 달라졌을 수 있다 */
  foundLater: boolean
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
  /** 깃허브가 거절한 적이 있다. 이미 만든 PR이 있거나 토큰에 권한이 없어, 남은 일로 치지 않는다 */
  refused?: boolean
  failure?: { text: string; canRetry: boolean }
}

/** check는 답을 받지 못한 커밋이 올라갔는지 뒤에서 확인하는 일이다 */
type Job = 'commit' | 'pr' | 'undo' | 'check'

interface CommitOptions {
  gh: GitHub
  session: DraftSession
  /** 열린 파일을 저장한다. 저장하지 못했으면 false */
  flush(): Promise<boolean>
  /** 폰에 정리까지 끝난 뒤 부른다. outdated는 편집기에 열려 있으면 닫아야 하는 파일이다 */
  onCommitted(outdated: string[]): Promise<void>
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
  const running = useRef<{ job: Job; done: Promise<void> } | null>(null)
  /** 깃허브에 올라갔지만 폰에는 아직 정리하지 못한 커밋 */
  const landed = useRef<Landed | null>(null)
  /** 보냈지만 올라갔는지 모르는 커밋. 나중에 보낸 것부터 있고, 폰에는 맨 앞의 것만 적혀 있다 */
  const unanswered = useRef<SentCommit[]>([])
  /** 맨 앞의 것을 폰에 적지 못했다 */
  const unrecorded = useRef(false)
  /** 깃허브를 기다리는 사이에 다른 파일을 열 수 있어, 그때의 것을 부른다. 화면을 떠났으면 null이다 */
  const latest = useRef<Pick<CommitOptions, 'flush' | 'onCommitted'> | null>(null)
  useLayoutEffect(() => {
    latest.current = { flush, onCommitted }
    return () => {
      latest.current = null
    }
  })

  useEffect(
    () =>
      trackJob(() => {
        // 확인은 끊겨도 된다. 다시 열면 또 확인한다
        if (running.current && running.current.job !== 'check') return running.current.done
        // 폰에 적혀 있지 않으면 다시 열었을 때 찾지 못하고, 올라간 줄 모르고 또 커밋하게 된다
        if (unrecorded.current) throw new Error('보낸 커밋을 폰에 적지 못했습니다')
        return null
      }),
    [],
  )

  useEffect(() => {
    // 알아내지 못해도 알리지 않는다. 기록이 남아 커밋할 때 또 확인한다
    checkEarlier().catch(() => {})
  }, [])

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
      const done = work()
      running.current = { job, done }
      await done
    } finally {
      running.current = null
      setBusy(null)
    }
  }

  /** 앱을 끄기 전에 답을 받지 못한 커밋이 있으면, 올라갔는지 보고 정리한다 */
  async function checkEarlier() {
    const sent = await session.sent()
    if (!sent || !latest.current) return
    if (sent.isNew) {
      // 앞선 요청이 이제야 올라갈 수도 있다. 이름이 바뀌면 같은 변경이 두 브랜치에 올라간다
      setPicked('new')
      setTypedName(sent.next.branch)
    }
    await run('check', async () => {
      const found = await findLanded()
      if (found) await settle(found)
    })
  }

  /** 답을 받지 못한 커밋 가운데 깃허브에 올라가 있는 것. mine은 지금 보내던 커밋이다. 확인하지 못하면 던진다 */
  async function findLanded(mine?: SentCommit): Promise<Landed | null> {
    if (unanswered.current.length === 0) {
      const sent = await session.sent()
      if (sent) unanswered.current = [sent]
    }
    for (const sent of unanswered.current) {
      const { repo, branch, tree } = sent.next
      if (!(await isOnBranch(gh, repo, branch, tree.headSha))) continue
      if (sent !== unanswered.current[0]) {
        // 나중에 보낸 것은 올라가지 않았다. 정리하지 못한 채 꺼져도 다음에 이것을 찾게 한다
        unanswered.current = [sent]
        await keepRecord()
      }
      return { ...sent, foundLater: sent !== mine }
    }
    return null
  }

  /** 답을 받지 못한 커밋부터 찾아 정리한다. 찾았거나 확인하지 못해서 새로 보내면 안 되면 true */
  async function resolveUnanswered(mine?: SentCommit): Promise<boolean> {
    try {
      const found = await findLanded(mine)
      if (!found) return false
      await settle(found)
    } catch (e) {
      explain(e)
    }
    return true
  }

  /** 폰의 기록을 unanswered에 맞춘다. 저장 공간이 없어 적지 못해도, 코드를 폰 밖으로 꺼낼 길은 막지 않는다 */
  async function keepRecord() {
    const [sent] = unanswered.current
    try {
      await (sent ? session.remember(sent) : session.forget())
      unrecorded.current = false
    } catch {
      unrecorded.current = sent !== undefined
    }
  }

  async function send() {
    forgetResults()
    if (await resolveUnanswered()) return
    const isNew = target === 'new'
    const name = newBranch.trim()
    if (isNew && !isBranchName(name)) return finish({ kind: 'bad-name', text: '쓸 수 없는 브랜치 이름이에요' })

    // 저장하지 못한 글자가 있으면 보내지 않는다. 그 글자만 빠진 커밋이 된다
    if (!(await latest.current?.flush())) return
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
    const earlier = unanswered.current
    let mine: SentCommit | undefined
    const beforeRef = (next: SavedWorkspace) => {
      mine = { drafts, next, message: text, isNew }
      unanswered.current = [mine, ...earlier]
      return keepRecord()
    }
    let next: SavedWorkspace
    try {
      const to: Target = isNew ? { kind: 'new', branch } : { kind: 'current' }
      next = await commitDrafts(uploader, workspace, drafts, text, to, beforeRef)
    } catch (e) {
      // 답이 끊기면 브라우저가 스스로 다시 보내기도 한다. 그러면 이 커밋이나 앞선 커밋이 이미 올라가 있어서 거절당한다
      if ((e instanceof BranchExistsError || e instanceof ConflictError) && (await resolveUnanswered(mine))) return
      if (isRefused(e) && mine) {
        unanswered.current = earlier
        await keepRecord()
      }
      return explain(e, isNew)
    }
    await settle({ drafts, next, message: text, isNew, foundLater: false })
  }

  /** 올리지 못했거나, 올라갔는지 확인하지 못한 까닭을 알린다 */
  function explain(e: unknown, isNew = false) {
    if (e instanceof AuthError) return onAuthError()
    if (e instanceof BranchExistsError) return finish({ kind: 'bad-name', text: NAME_TAKEN })
    if (e instanceof ConflictError) {
      setPicked('new')
      return fail('그사이 브랜치가 바뀌었어요. 새 브랜치에 커밋해 주세요')
    }
    if (e instanceof BranchRejectedError) {
      // 회사 규칙에 걸렸거나, 이미 있는 phone 브랜치 때문에 phone/…을 만들 수 없는 이름이다
      if (isNew) return finish({ kind: 'bad-name', text: NAME_REFUSED })
      setPicked('new')
      return fail('이 브랜치에는 바로 커밋할 수 없어요. 새 브랜치에 커밋해 주세요')
    }
    const text =
      e instanceof NetworkError
        ? '인터넷이 끊겨 커밋됐는지 확인하지 못했어요. 코드는 폰에 남아 있어요'
        : errorText(e)
    fail(text, true)
  }

  /** 올라간 커밋을 폰에도 정리한다 */
  async function settle(commit: Landed) {
    const { drafts, next, isNew, foundLater } = commit
    if (foundLater) {
      // 그사이 되돌린 파일은 저장된 글로 가리므로, 친 글부터 저장한다.
      // 저장하지 못했거나 화면을 떠났으면 그만둔다. 기록이 남아 다음에 또 찾는다
      const saved = await latest.current?.flush()
      if (!saved || !latest.current) return
    }
    landed.current = commit
    let outdated: string[]
    try {
      outdated = await session.settle(drafts, next, foundLater)
    } catch {
      return finish({ kind: 'unsettled' })
    }
    landed.current = null
    unanswered.current = []
    unrecorded.current = false
    const { repo, branch, defaultBranch } = next
    // 그사이 다르게 적은 메시지는 다음 커밋의 것이다
    const isSent = (text: string) => text.trim() === commit.message
    // 목록을 다시 읽는 사이에 페이지가 꺼져도, 끝난 커밋의 메시지가 다음 커밋에 나오지 않게 먼저 지운다
    if (isSent(lastMessage(repo))) rememberMessage(repo, '')
    await latest.current?.onCommitted(outdated)
    // 어디서 갈라져 나왔는지 모르거나 그 이름으로 다시 만든 브랜치면 기본 브랜치로 보낸다
    const base = next.base && next.base !== branch ? next.base : defaultBranch
    // 깃허브는 256자가 넘는 PR 제목을 거절한다
    const title = commit.message.split('\n', 1)[0].trim().slice(0, 256)
    setMessage((text) => (isSent(text) ? '' : text))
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
        const forbidden = e instanceof ApiError && lacksPermission(e)
        const refused = e instanceof ApiError && e.status === 422
        let text = errorText(e)
        if (forbidden) text = NO_PR_PERMISSION
        if (refused) {
          text = `PR을 만들지 못했어요. 이 브랜치의 PR이 이미 있는지, ${offer.base} 브랜치가 아직 있는지 확인해 주세요`
        }
        setOffer({ ...offer, refused: forbidden || refused || offer.refused, failure: { text, canRetry: !refused } })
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
