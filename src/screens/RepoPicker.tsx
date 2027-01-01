import { useEffect, useRef, useState } from 'react'
import { AuthError, type GitHub, type Repo } from '../github/client'
import { branchesWithDrafts, forgetBranches, type SavedWorkspace } from '../store/db'
import { openWorkspace } from '../store/workspace'
import { Unsynced } from './FileList'
import { errorText, Notice } from './Notice'
import { useBackToClose } from './useBackToClose'
import { useLatestJob } from './useLatestJob'

export type PickedRepo = Pick<Repo, 'fullName' | 'defaultBranch'>

interface RepoPickerProps {
  gh: GitHub
  /** 연결하면서 이미 받은 목록. null이면 여기서 받는다 */
  repos: Repo[] | null
  /** 파일 목록에서 한 단계 올라왔으면 그 레포. 레포가 아니라 브랜치부터 보여준다 */
  branchesOf?: PickedRepo
  /** 마지막 작업 공간을 열지 못한 까닭 */
  message?: string
  onOpen(workspace: SavedWorkspace): void
  onAuthError(): void
  onLogout(): Promise<void>
  /** 아무것도 고르지 않고 하던 편집으로 돌아간다. 돌아갈 편집이 없으면 없다 */
  onClose?(): void
}

export function RepoPicker(props: RepoPickerProps) {
  const { gh, branchesOf, message, onOpen, onAuthError, onLogout, onClose } = props
  const startJob = useLatestJob()
  // 로그아웃하는 동안 누른 것은 하지 않는다. 떠난 뒤에 끝나면 다음 화면을 바꿔 버린다
  const leaving = useRef(false)
  const [repos, setRepos] = useState(props.repos)
  const [query, setQuery] = useState('')
  // 브랜치를 고를 레포. unsynced는 커밋 안 한 글이 폰에 남은 브랜치다
  const [picked, setPicked] = useState<{ repo: PickedRepo; branches: string[]; unsynced: string[] } | null>(
    branchesOf ? { repo: branchesOf, branches: [], unsynced: [] } : null,
  )
  // 답을 기다리는 중. row는 누른 레포나 브랜치다
  const [busy, setBusy] = useState<{ row?: string } | null>(null)
  const [failure, setFailure] = useState<{ text: string; retry?: () => void } | null>(null)

  async function attempt(job: (isStale: () => boolean) => Promise<void>, row?: string) {
    if (leaving.current) return
    const isStale = startJob()
    setBusy({ row })
    setFailure(null)
    try {
      await job(isStale)
    } catch (e) {
      if (isStale()) return
      setBusy(null)
      if (e instanceof AuthError) return onAuthError()
      setFailure({ text: errorText(e), retry: () => void attempt(job, row) })
    }
    if (!isStale()) setBusy(null)
  }

  useEffect(() => {
    if (branchesOf) void showBranches(branchesOf)
    else if (!repos) void loadRepos()
  }, [])

  const loadRepos = () =>
    attempt(async (isStale) => {
      const repos = await gh.listRepos()
      if (!isStale()) setRepos(repos)
    })

  async function open(repo: PickedRepo, branch: string, isStale: () => boolean) {
    const workspace = await openWorkspace(gh, repo, branch)
    if (!isStale()) onOpen(workspace)
  }

  /** 브랜치가 하나면 고를 것이 없다. 레포를 골랐으면 바로 열고, 파일 목록에서 올라왔으면 레포까지 올라간다 */
  const showBranches = (repo: PickedRepo, onlyOne: (branch: string, isStale: () => boolean) => unknown = backToRepos) =>
    attempt(async (isStale) => {
      const onGitHub = await gh.listBranches(repo.fullName)
      // 지워진 브랜치의 파일 목록은 더 쓸 곳이 없다. 지우지 못해도 자리를 차지할 뿐이다
      void forgetBranches(repo.fullName, onGitHub).catch(() => {})
      const unsynced = await branchesWithDrafts(repo.fullName)
      if (isStale()) return
      // 깃허브에서 지워진 브랜치라도 글이 남아 있으면 들어갈 길이 있어야 한다
      const branches = [...new Set([...onGitHub, ...unsynced])]
      if (branches.length === 0) return setFailure({ text: '아직 커밋이 없는 레포예요' })
      if (branches.length === 1) return void (await onlyOne(branches[0], isStale))
      const isDefault = (branch: string) => Number(branch === repo.defaultBranch)
      setPicked({ repo, branches: branches.sort((a, b) => isDefault(b) - isDefault(a)), unsynced })
    }, repo.fullName)

  const pickRepo = (repo: Repo) => showBranches(repo, (branch, isStale) => open(repo, branch, isStale))

  const logout = () =>
    attempt(async () => {
      leaving.current = true
      try {
        await onLogout()
      } catch (e) {
        leaving.current = false
        throw e
      }
    })

  useBackToClose(picked !== null, backToRepos)
  function backToRepos() {
    startJob()
    setBusy(null)
    setFailure(null)
    setPicked(null)
    if (!repos) void loadRepos()
  }

  function backToEditing() {
    // 토큰을 지우는 잠깐은 돌려보내지 않는다. 돌아간 편집기가 곧 사라진다
    if (leaving.current) return
    // 열던 브랜치가 늦게 와서 편집 중인 화면을 바꿔치면 안 된다
    startJob()
    onClose?.()
  }

  const needle = query.trim().toLowerCase()
  const found = repos?.filter((repo) => repo.fullName.toLowerCase().includes(needle))

  return (
    <main className="repo-picker">
      <header>
        {picked && (
          <button type="button" aria-label="레포 목록" onClick={backToRepos}>
            ←
          </button>
        )}
        <div className="repo-picker-title">
          <h1>{picked ? picked.repo.fullName : '레포 고르기'}</h1>
          {picked && <p>브랜치를 골라 주세요</p>}
        </div>
        {!picked && (
          <button type="button" onClick={() => void logout()}>
            로그아웃
          </button>
        )}
        {onClose && (
          <button type="button" onClick={backToEditing}>
            편집으로 돌아가기
          </button>
        )}
      </header>
      {message && !picked && <Notice text={message} />}
      {failure && <Notice text={failure.text} onRetry={failure.retry} />}
      {busy && <p role="status">불러오는 중이에요</p>}
      {picked ? (
        picked.branches.length > 0 && (
          <ul className="branches">
            {picked.branches.map((branch) => (
              <li key={branch}>
                <button
                  type="button"
                  aria-busy={busy?.row === branch || undefined}
                  onClick={() => void attempt((isStale) => open(picked.repo, branch, isStale), branch)}
                >
                  {picked.unsynced.includes(branch) && <Unsynced />}
                  {branch}
                </button>
              </li>
            ))}
          </ul>
        )
      ) : repos?.length === 0 ? (
        <p>토큰으로 열 수 있는 레포가 없어요. 토큰을 만들 때 레포를 골랐는지 확인해 주세요</p>
      ) : (
        found && (
          <>
            <input
              type="search"
              aria-label="레포 이름 검색"
              placeholder="레포 이름 검색"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <ul className="repos">
              {found.map((repo) => (
                <li key={repo.fullName}>
                  <button type="button" aria-busy={busy?.row === repo.fullName || undefined} onClick={() => void pickRepo(repo)}>
                    {repo.fullName}
                  </button>
                </li>
              ))}
            </ul>
            {found.length === 0 && <p>맞는 레포가 없어요</p>}
          </>
        )
      )}
    </main>
  )
}
