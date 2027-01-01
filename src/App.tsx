import { useEffect, useState } from 'react'
import { ApiError, AuthError, createGitHub, type GitHub, type Repo } from './github/client'
import { OnlyTab, Opening } from './OnlyTab'
import { Connect } from './screens/Connect'
import { errorText, Notice } from './screens/Notice'
import { RepoPicker, type PickedRepo } from './screens/RepoPicker'
import { useAppHeight } from './screens/useAppHeight'
import { useLatestJob } from './screens/useLatestJob'
import { Workspace, type Above } from './screens/Workspace'
import { clearToken, getLastWorkspace, getToken, type SavedWorkspace } from './store/db'
import { keepInstalledStorage } from './store/keepStorage'
import { createDraftSession, type DraftSession } from './store/session'
import { lastOpenFile, openWorkspace } from './store/workspace'

type Place =
  | { at: 'start'; error?: unknown }
  | { at: 'repos'; repos: Repo[] | null; branchesOf?: PickedRepo; message?: string }
  | { at: 'workspace' }

/** 열어 둔 작업 공간. 새로 열면 key가 바뀌어, 앞의 화면이 이어지지 않는다 */
type Opened = { key: number; session: DraftSession; initialPath: string | null }

/** 마지막 작업 공간을 연다. 연 적이 없으면 null을, 브랜치가 없어졌으면 사용자에게 알릴 말을 돌려준다 */
async function openLast(gh: GitHub): Promise<SavedWorkspace | string | null> {
  const last = await getLastWorkspace()
  if (!last) return null
  const { repo, branch, defaultBranch } = last
  try {
    return await openWorkspace(gh, { fullName: repo, defaultBranch }, branch)
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e
    return `${branch} 브랜치를 찾을 수 없어요. 다시 골라 주세요`
  }
}

export function App({ makeGitHub = createGitHub }: { makeGitHub?: (token: string) => GitHub }) {
  useAppHeight()
  return (
    <OnlyTab>
      <Screens makeGitHub={makeGitHub} />
    </OnlyTab>
  )
}

function Screens({ makeGitHub }: { makeGitHub: (token: string) => GitHub }) {
  const startJob = useLatestJob()
  const [gh, setGh] = useState<GitHub | null>(null)
  const [place, setPlace] = useState<Place>({ at: 'start' })
  // 레포를 바꾸는 동안에도 남겨 둔다. 바꾸지 않으면 하던 편집으로 돌아간다
  const [opened, setOpened] = useState<Opened | null>(null)
  // 연결 화면은 하던 곳 위에 띄운다. 새 토큰을 받으면 하던 곳으로 돌아간다
  const [asking, setAsking] = useState<'first' | 'expired' | null>(null)

  useEffect(() => {
    void start()
  }, [])

  /** 이미 연결됐으면 그 연결을 쓴다. 폰에 저장하지 못한 토큰은 거기에만 있다 */
  async function start(connected = gh, repos: Repo[] | null = null) {
    const isStale = startJob()
    setPlace({ at: 'start' })
    try {
      if (!connected) {
        const token = await getToken()
        if (token === null) return setAsking('first')
        connected = makeGitHub(token)
        if (!isStale()) void keepInstalledStorage()
      }
      setGh(connected)
      const last = await openLast(connected)
      if (isStale()) return
      if (last === null || typeof last === 'string') setPlace({ at: 'repos', repos, message: last ?? undefined })
      else enter(last, lastOpenFile(last.repo))
    } catch (e) {
      if (isStale()) return
      if (e instanceof AuthError) setAsking('expired')
      else setPlace({ at: 'start', error: e })
    }
  }

  function enter(workspace: SavedWorkspace, initialPath: string | null) {
    const session = createDraftSession(workspace)
    setOpened((last) => ({ key: (last?.key ?? 0) + 1, session, initialPath }))
    setPlace({ at: 'workspace' })
  }

  function onConnected(gh: GitHub, repos: Repo[]) {
    setGh(gh)
    setAsking(null)
    if (place.at === 'start') void start(gh, repos)
    if (place.at === 'repos') setPlace({ at: 'repos', repos })
  }

  async function logout() {
    await clearToken()
    setGh(null)
    setOpened(null)
    setAsking('first')
  }

  function backToEditing() {
    setAsking(null)
    setPlace({ at: 'workspace' })
  }

  const pickRepo = () => setPlace({ at: 'repos', repos: null })
  function leaveWorkspace(opened: Opened, to: Above) {
    const { repo: fullName, defaultBranch } = opened.session.workspace()
    setPlace({ at: 'repos', repos: null, branchesOf: to === 'branches' ? { fullName, defaultBranch } : undefined })
  }
  const onAuthError = () => setAsking('expired')
  const onClose = opened ? backToEditing : undefined

  return (
    <>
      {gh && opened && (
        <Workspace
          key={opened.key}
          gh={gh}
          session={opened.session}
          initialPath={opened.initialPath}
          hidden={asking !== null || place.at !== 'workspace'}
          left={place.at !== 'workspace'}
          onAuthError={onAuthError}
          onLeave={(to) => leaveWorkspace(opened, to)}
        />
      )}
      {asking && (
        <Connect makeGitHub={makeGitHub} expired={asking === 'expired'} onConnected={onConnected} onClose={onClose} />
      )}
      {!asking && gh && place.at === 'repos' && (
        <RepoPicker
          // 빨리 두 번 뒤로 가면, 브랜치 화면이 뜬 뒤에 레포로 가라는 말이 온다
          key={place.branchesOf ? 'branches' : 'repos'}
          gh={gh}
          repos={place.repos}
          branchesOf={place.branchesOf}
          message={place.message}
          onOpen={(workspace) => enter(workspace, null)}
          onAuthError={onAuthError}
          onLogout={logout}
          onClose={onClose}
        />
      )}
      {!asking && place.at === 'start' && place.error === undefined && <Opening />}
      {!asking && place.at === 'start' && place.error !== undefined && (
        <main className="start">
          <Notice text={errorText(place.error)} onRetry={() => void start()} />
          {gh && (
            <button type="button" onClick={pickRepo}>
              레포 바꾸기
            </button>
          )}
        </main>
      )}
    </>
  )
}
