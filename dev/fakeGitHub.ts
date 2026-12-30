// 토큰도 인터넷도 없이 앱을 돌리는 가짜 깃허브. 테스트와 연습 화면이 함께 쓴다
import { ApiError, type Entry, type GitHub, type Repo, type Tree } from '../src/github/client'

/** Uint8Array는 바이너리 파일이다. mode로 실행 파일(100755), 심볼릭 링크(120000), 서브모듈(160000)을 만든다 */
type FakeFile = string | Uint8Array | { mode: string; content?: string }
export type FakeFiles = Record<string, FakeFile>

export interface FakeGitHub extends GitHub {
  /** 앱 모르게 브랜치를 새 커밋으로 옮긴다. null이면 브랜치를 지운다 */
  moveBranch(repo: string, branch: string, files: FakeFiles | null): void
  /** null로 되돌릴 때까지 모든 요청이 이 오류로 실패한다 */
  failWith(error: Error | null): void
}

const MAX_FILE_SIZE = 1_048_576

/** { 레포: { 브랜치: { 경로: 내용 } } }. 기본 브랜치는 main이고, main이 없으면 첫 브랜치다 */
export function createFakeGitHub(initial: Record<string, Record<string, FakeFiles>>): FakeGitHub {
  const repos = new Map<string, Map<string, Tree>>()
  const blobs = new Map<string, string | Uint8Array>()
  let failure: Error | null = null
  let serial = 0

  function snapshot(files: FakeFiles): Tree {
    const entries: Entry[] = []
    const blocked: string[] = []
    for (const [path, file] of Object.entries(files)) {
      const { mode, content = '' } =
        typeof file === 'string' || file instanceof Uint8Array ? { mode: '100644', content: file } : file
      if (mode === '120000' || mode === '160000') {
        blocked.push(path)
        continue
      }
      const sha = `blob${++serial}`
      blobs.set(sha, content)
      const size = typeof content === 'string' ? new TextEncoder().encode(content).length : content.length
      entries.push({ path, sha, mode, size })
    }
    serial++
    return { headSha: `commit${serial}`, treeSha: `tree${serial}`, entries, blocked, truncated: false }
  }

  function branchesOf(repo: string) {
    const branches = repos.get(repo)
    if (!branches) throw new ApiError(404, 'Not Found')
    return branches
  }

  // 앱이 받은 값을 고쳐도 가짜 깃허브의 것은 바뀌지 않게 복사해서 준다
  async function reply<T>(answer: () => T): Promise<T> {
    if (failure) throw failure
    return structuredClone(answer())
  }

  const gh: FakeGitHub = {
    moveBranch(repo, branch, files) {
      if (files) branchesOf(repo).set(branch, snapshot(files))
      else branchesOf(repo).delete(branch)
    },

    failWith(error) {
      failure = error
    },

    async request() {
      throw new Error('가짜 깃허브가 모르는 요청이다')
    },

    listRepos: () =>
      reply(() =>
        Array.from(repos, ([fullName, branches]): Repo => {
          const names = [...branches.keys()]
          return { fullName, defaultBranch: names.includes('main') ? 'main' : (names[0] ?? 'main'), private: false }
        }),
      ),

    listBranches: (repo) => reply(() => [...branchesOf(repo).keys()]),

    loadTree: (repo, branch) =>
      reply(() => {
        const tree = branchesOf(repo).get(branch)
        if (!tree) throw new ApiError(404, 'Not Found')
        return tree
      }),

    readFile: (_repo, entry) =>
      reply(() => {
        if (entry.size > MAX_FILE_SIZE) return { kind: 'too-large' }
        const content = blobs.get(entry.sha)
        if (content === undefined) throw new ApiError(404, 'Not Found')
        return typeof content === 'string' ? { kind: 'text', text: content } : { kind: 'binary' }
      }),
  }

  for (const [repo, branches] of Object.entries(initial)) {
    repos.set(repo, new Map())
    for (const [branch, files] of Object.entries(branches)) gh.moveBranch(repo, branch, files)
  }
  return gh
}
