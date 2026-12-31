import { useRef } from 'react'
import type { GitHub } from '../github/client'
import { isOnBranch } from '../github/commit'
import type { SentCommit } from '../store/db'
import type { DraftSession } from '../store/session'

/** 깃허브에 올라간 커밋. 폰에도 정리해야 끝난다 */
export type Landed = SentCommit & {
  /** 답을 받지 못했다가 나중에야 올라간 줄 알았다. 그사이 폰의 변경이 달라졌을 수 있다 */
  foundLater: boolean
}

/** 답을 받지 못한 커밋을 폰에 적어 두고, 깃허브에 올라갔는지 찾는다. 폰에 정리하는 일은 useCommit이 한다 */
export function useUnanswered(gh: GitHub, session: DraftSession) {
  /** 보냈지만 올라갔는지 모르는 커밋. 나중에 보낸 것부터 있다 */
  const unanswered = useRef<SentCommit[]>([])
  /** 그것을 폰에 적지 못했다 */
  const unrecorded = useRef(false)

  /** 답을 받지 못한 커밋 가운데 깃허브에 올라가 있는 것. mine은 지금 보내던 커밋이다. 확인하지 못하면 던진다 */
  async function findLanded(mine?: SentCommit): Promise<Landed | null> {
    if (unanswered.current.length === 0) unanswered.current = await session.sent()
    for (const sent of unanswered.current) {
      const { repo, branch, tree } = sent.next
      if (await isOnBranch(gh, repo, branch, tree.headSha)) return { ...sent, foundLater: sent !== mine }
    }
    return null
  }

  /** 폰의 기록을 unanswered에 맞춘다. 저장 공간이 없어 적지 못해도, 코드를 폰 밖으로 꺼낼 길은 막지 않는다 */
  async function keepRecord() {
    const commits = unanswered.current
    try {
      await (commits.length > 0 ? session.remember(commits) : session.forget())
      unrecorded.current = false
    } catch {
      unrecorded.current = commits.length > 0
    }
  }

  return { unanswered, unrecorded, findLanded, keepRecord }
}
