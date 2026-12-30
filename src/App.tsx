import { useEffect, useState } from 'react'
import { ApiError, AuthError, createGitHub, type GitHub, type Repo } from './github/client'
import { Connect } from './screens/Connect'
import { errorText, Notice } from './screens/Notice'
import { RepoPicker } from './screens/RepoPicker'
import { useLatestJob } from './screens/useLatestJob'
import { Workspace } from './screens/Workspace'
import { clearToken, getLastWorkspace, getToken } from './store/db'
import { createDraftSession, type DraftSession } from './store/session'
import { lastOpenFile, openWorkspace } from './store/workspace'

type Place =
  | { at: 'start'; error?: unknown }
  | { at: 'repos'; repos: Repo[] | null; message?: string }
  | { at: 'workspace'; session: DraftSession; initialPath: string | null }

/** 마지막 작업 공간을 이어서 연다. 없으면 레포를 고르게 한다 */
async function findPlace(gh: GitHub, repos: Repo[] | null): Promise<Place> {
  const last = await getLastWorkspace()
  if (!last) return { at: 'repos', repos }
  const { repo, branch, defaultBranch } = last
  try {
    const workspace = await openWorkspace(gh, { fullName: repo, defaultBranch }, branch)
    return { at: 'workspace', session: createDraftSession(workspace), initialPath: lastOpenFile(repo) }
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e
    return { at: 'repos', repos, message: `${branch} 브랜치를 찾을 수 없어요. 다시 골라 주세요` }
  }
}

export function App({ makeGitHub = createGitHub }: { makeGitHub?: (token: string) => GitHub }) {
  const startJob = useLatestJob()
  const [gh, setGh] = useState<GitHub | null>(null)
  const [place, setPlace] = useState<Place>({ at: 'start' })
  // 연결 화면은 하던 곳 위에 띄운다. 새 토큰을 받으면 하던 곳으로 돌아간다
  const [asking, setAsking] = useState<'first' | 'expired' | null>(null)

  useEffect(() => {
    void start()
  }, [])

  async function start(connected?: { gh: GitHub; repos: Repo[] }) {
    const isStale = startJob()
    setPlace({ at: 'start' })
    try {
      const token = connected ? null : await getToken()
      const gh = connected?.gh ?? (token === null ? null : makeGitHub(token))
      if (!gh) return setAsking('first')
      setGh(gh)
      const next = await findPlace(gh, connected?.repos ?? null)
      if (!isStale()) setPlace(next)
    } catch (e) {
      if (isStale()) return
      if (e instanceof AuthError) setAsking('expired')
      else setPlace({ at: 'start', error: e })
    }
  }

  function onConnected(gh: GitHub, repos: Repo[]) {
    setGh(gh)
    setAsking(null)
    if (place.at === 'start') void start({ gh, repos })
    if (place.at === 'repos') setPlace({ at: 'repos', repos })
  }

  async function logout() {
    await clearToken()
    setGh(null)
    setAsking('first')
  }

  const pickRepo = () => setPlace({ at: 'repos', repos: null })
  const onAuthError = () => setAsking('expired')

  return (
    <>
      {gh && place.at === 'workspace' && (
        <Workspace
          gh={gh}
          session={place.session}
          initialPath={place.initialPath}
          hidden={asking !== null}
          onAuthError={onAuthError}
          onChangeRepo={pickRepo}
        />
      )}
      {asking && <Connect makeGitHub={makeGitHub} expired={asking === 'expired'} onConnected={onConnected} />}
      {!asking && gh && place.at === 'repos' && (
        <RepoPicker
          gh={gh}
          repos={place.repos}
          message={place.message}
          onOpen={(workspace) =>
            setPlace({ at: 'workspace', session: createDraftSession(workspace), initialPath: null })
          }
          onAuthError={onAuthError}
          onLogout={logout}
        />
      )}
      {!asking && place.at === 'start' && (
        <main className="start">
          {place.error === undefined ? (
            <p role="status">여는 중이에요</p>
          ) : (
            <>
              <Notice text={errorText(place.error)} onRetry={() => void start()} />
              {gh && (
                <button type="button" onClick={pickRepo}>
                  레포 바꾸기
                </button>
              )}
            </>
          )}
        </main>
      )}
    </>
  )
}
