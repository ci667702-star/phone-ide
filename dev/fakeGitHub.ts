// 토큰도 인터넷도 없이 앱을 돌리는 가짜 깃허브. 테스트와 연습 화면이 함께 쓴다
import { ApiError, type Entry, type GitHub, type Repo, type Tree } from '../src/github/client'
import { decodeBase64Text } from '../src/lib/text'

/** Uint8Array는 바이너리 파일이다. mode로 실행 파일(100755), 심볼릭 링크(120000), 서브모듈(160000)을 만든다 */
type FakeFile = string | Uint8Array | { mode: string; content?: string }
export type FakeFiles = Record<string, FakeFile>

export interface FakeGitHub extends GitHub {
  /** 앱 모르게 브랜치를 새 커밋으로 옮긴다. null이면 브랜치를 지운다 */
  moveBranch(repo: string, branch: string, files: FakeFiles | null): void
  /** 이 브랜치에 바로 커밋하면 거절한다 */
  protectBranch(repo: string, branch: string): void
  /** null로 되돌릴 때까지 모든 요청이 이 오류로 실패한다 */
  failWith(error: Error | null): void
  /** 다음에 브랜치를 만들거나 옮기는 요청은 그대로 반영되지만, 답 대신 이 오류가 온다. 한 번뿐이다 */
  loseNextAnswer(error: Error): void
}

interface FakeRepo {
  /** 브랜치마다 지금 커밋의 sha */
  heads: Map<string, string>
  protected: Set<string>
  /** 열린 PR의 head 브랜치 */
  pulls: string[]
}

const MAX_FILE_SIZE = 1_048_576

/** 없는 sha를 가리키는 요청은 깃허브도 거절한다 */
function lookUp<T>(objects: Map<string, T>, sha: string): T {
  const found = objects.get(sha)
  if (found === undefined) throw new ApiError(422, 'Object does not exist')
  return found
}

/** { 레포: { 브랜치: { 경로: 내용 } } }. 기본 브랜치는 main이고, main이 없으면 첫 브랜치다 */
export function createFakeGitHub(initial: Record<string, Record<string, FakeFiles>>): FakeGitHub {
  const repos = new Map<string, FakeRepo>()
  const blobs = new Map<string, string | Uint8Array>()
  const trees = new Map<string, Pick<Tree, 'entries' | 'blocked'>>()
  const commits = new Map<string, { tree: string; parents: string[] }>()
  let failure: Error | null = null
  let lostAnswer: Error | null = null
  let serial = 0

  function add<T>(objects: Map<string, T>, kind: string, object: T): string {
    const sha = `${kind}${++serial}`
    objects.set(sha, object)
    return sha
  }

  function entry(path: string, mode: string, sha: string): Entry {
    const content = lookUp(blobs, sha)
    const size = typeof content === 'string' ? new TextEncoder().encode(content).length : content.length
    return { path, sha, mode, size }
  }

  function addTree(files: FakeFiles): string {
    const entries: Entry[] = []
    const blocked: string[] = []
    for (const [path, file] of Object.entries(files)) {
      const { mode, content = '' } =
        typeof file === 'string' || file instanceof Uint8Array ? { mode: '100644', content: file } : file
      if (mode === '120000' || mode === '160000') blocked.push(path)
      else entries.push(entry(path, mode, add(blobs, 'blob', content)))
    }
    return add(trees, 'tree', { entries, blocked })
  }

  function repoOf(name: string): FakeRepo {
    const repo = repos.get(name)
    if (!repo) throw new ApiError(404, 'Not Found')
    return repo
  }

  /** ancestor 위에 쌓은 커밋인지 */
  function descends(sha: string, ancestor: string): boolean {
    return sha === ancestor || lookUp(commits, sha).parents.some((parent) => descends(parent, ancestor))
  }

  /** head가 base에서 얼마나 떨어져 있는지. 깃허브의 compare가 주는 말이다 */
  function compare(base: string, head: string) {
    if (base === head) return 'identical'
    if (descends(head, base)) return 'ahead'
    return descends(base, head) ? 'behind' : 'diverged'
  }

  /** 커밋이 브랜치에 들어 있는지 확인하는 요청. 없으면 깃허브처럼 404다 */
  function read({ heads }: FakeRepo, action: string): unknown {
    const [, branch] = /^git\/ref\/heads\/(.+)$/.exec(action) ?? []
    if (branch) {
      const sha = heads.get(decodeURIComponent(branch))
      if (!sha) throw new ApiError(404, 'Not Found')
      return { ref: `refs/heads/${decodeURIComponent(branch)}`, object: { sha } }
    }
    const [, base, head] = /^compare\/(.+?)\.\.\.(.+?)(?:\?per_page=\d+)?$/.exec(action) ?? []
    if (!base) throw new Error('가짜 깃허브가 모르는 요청이다')
    if (!commits.has(base) || !commits.has(head)) throw new ApiError(404, 'Not Found')
    return { status: compare(base, head) }
  }

  /** 커밋과 PR에 쓰는 요청. 거절하는 때와 문구는 깃허브를 따른다 */
  function answer(method: string, path: string, body: any): unknown {
    const [, name, action] = /^\/repos\/([^/]+\/[^/]+)\/(.+)$/.exec(path) ?? []
    if (!action) throw new Error('가짜 깃허브가 모르는 요청이다')
    const repo = repoOf(name)
    if (method === 'GET') return read(repo, action)

    switch (`${method} ${action}`) {
      case 'POST git/blobs': {
        const bytes = () => Uint8Array.from(atob(body.content), (c) => c.charCodeAt(0))
        return { sha: add(blobs, 'blob', decodeBase64Text(body.content) ?? bytes()) }
      }
      case 'POST git/trees': {
        const { entries, blocked } = lookUp(trees, body.base_tree)
        const merged = new Map(entries.map((e) => [e.path, e]))
        for (const { path, mode, sha } of body.tree) merged.set(path, entry(path, mode, sha))
        return { sha: add(trees, 'tree', { entries: [...merged.values()], blocked }) }
      }
      case 'POST git/commits': {
        lookUp(trees, body.tree)
        for (const parent of body.parents) lookUp(commits, parent)
        return { sha: add(commits, 'commit', { tree: body.tree, parents: body.parents }) }
      }
      case 'POST git/refs': {
        const branch = body.ref.replace('refs/heads/', '')
        if (repo.heads.has(branch)) throw new ApiError(422, 'Reference already exists')
        lookUp(commits, body.sha)
        repo.heads.set(branch, body.sha)
        return { ref: body.ref, object: { sha: body.sha } }
      }
      case 'POST pulls': {
        const known = repo.heads.has(body.head) && repo.heads.has(body.base) && body.head !== body.base
        if (!known || repo.pulls.includes(body.head)) throw new ApiError(422, 'Validation Failed')
        repo.pulls.push(body.head)
        return { html_url: `https://github.com/${name}/pull/${repo.pulls.length}` }
      }
    }

    if (method === 'PATCH' && action.startsWith('git/refs/heads/')) {
      const branch = decodeURIComponent(action.slice('git/refs/heads/'.length))
      const head = repo.heads.get(branch)
      if (!head) throw new ApiError(422, 'Reference does not exist')
      if (repo.protected.has(branch)) throw new ApiError(422, 'Changes must be made through a pull request.')
      if (!body.force && !descends(body.sha, head)) throw new ApiError(422, 'Update is not a fast forward')
      repo.heads.set(branch, body.sha)
      return { ref: `refs/heads/${branch}`, object: { sha: body.sha } }
    }
    throw new Error('가짜 깃허브가 모르는 요청이다')
  }

  // 앱이 받은 값을 고쳐도 가짜 깃허브의 것은 바뀌지 않게 복사해서 준다
  async function reply<T>(answer: () => T): Promise<T> {
    if (failure) throw failure
    return structuredClone(answer())
  }

  const gh: FakeGitHub = {
    moveBranch(name, branch, files) {
      const { heads } = repoOf(name)
      if (!files) return void heads.delete(branch)
      const head = heads.get(branch)
      heads.set(branch, add(commits, 'commit', { tree: addTree(files), parents: head ? [head] : [] }))
    },

    protectBranch(name, branch) {
      repoOf(name).protected.add(branch)
    },

    failWith(error) {
      failure = error
    },

    loseNextAnswer(error) {
      lostAnswer = error
    },

    request: <T>(method: string, path: string, body?: unknown) =>
      reply(() => {
        const answered = answer(method, path, body) as T
        if (!lostAnswer || method === 'GET' || !path.includes('/git/refs')) return answered
        const error = lostAnswer
        lostAnswer = null
        throw error
      }),

    listRepos: () =>
      reply(() =>
        Array.from(repos, ([fullName, { heads }]): Repo => {
          const names = [...heads.keys()]
          return { fullName, defaultBranch: names.includes('main') ? 'main' : (names[0] ?? 'main'), private: false }
        }),
      ),

    listBranches: (repo) => reply(() => [...repoOf(repo).heads.keys()]),

    loadTree: (repo, branch) =>
      reply(() => {
        const headSha = repoOf(repo).heads.get(branch)
        if (!headSha) throw new ApiError(404, 'Not Found')
        const treeSha = lookUp(commits, headSha).tree
        return { headSha, treeSha, ...lookUp(trees, treeSha), truncated: false }
      }),

    readFile: (_repo, entry) =>
      reply(() => {
        if (entry.size > MAX_FILE_SIZE) return { kind: 'too-large' }
        const content = blobs.get(entry.sha)
        if (content === undefined) throw new ApiError(404, 'Not Found')
        return typeof content === 'string' ? { kind: 'text', text: content } : { kind: 'binary' }
      }),
  }

  for (const [name, branches] of Object.entries(initial)) {
    repos.set(name, { heads: new Map(), protected: new Set(), pulls: [] })
    for (const [branch, files] of Object.entries(branches)) gh.moveBranch(name, branch, files)
  }
  return gh
}
