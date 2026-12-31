import { decodeBase64Text } from '../lib/text'

export type Repo = { fullName: string; defaultBranch: string; private: boolean }
export type Entry = { path: string; sha: string; mode: string; size: number }
export type Tree = {
  headSha: string
  treeSha: string
  entries: Entry[]
  /** 심볼릭 링크와 서브모듈의 경로. 편집은 못 하지만 새 파일이 덮어쓰면 안 된다 */
  blocked: string[]
  truncated: boolean
}
export type FileResult = { kind: 'text'; text: string } | { kind: 'binary' } | { kind: 'too-large' }

export class AuthError extends Error {}
export class NetworkError extends Error {}
export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export interface GitHub {
  request<T>(method: string, path: string, body?: unknown): Promise<T>
  listRepos(): Promise<Repo[]>
  listBranches(repo: string): Promise<string[]>
  loadTree(repo: string, branch: string): Promise<Tree>
  readFile(repo: string, entry: Entry): Promise<FileResult>
}

const API = 'https://api.github.com'
const MAX_FILE_SIZE = 1_048_576
/** 멈춘 연결을 이보다 오래 기다리지 않는다. 기다리는 동안에는 커밋하는 칸이 잠겨 있다 */
const TIMEOUT_MS = 60_000

export function refPath(branch: string): string {
  return `heads/${branch.split('/').map(encodeURIComponent).join('/')}`
}

export function createGitHub(token: string, fetchFn: typeof fetch = fetch): GitHub {
  async function send(method: string, url: string, body?: unknown) {
    // 토큰이 다른 호스트로 나가지 않게, 보내기 직전에 확인한다
    if (new URL(url).origin !== API) throw new Error('깃허브가 아닌 주소로는 요청하지 않습니다')
    let res: Response
    let text: string
    try {
      res = await fetchFn(url, {
        method,
        cache: 'no-store',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      text = await res.text()
    } catch {
      // 원래 오류에는 헤더 값(토큰)이 들어 있을 수 있어 넘기지 않는다
      throw new NetworkError('네트워크에 연결할 수 없습니다')
    }
    if (res.status === 401) throw new AuthError('토큰이 올바르지 않거나 만료되었습니다')
    let data: unknown
    try {
      data = JSON.parse(text)
    } catch {
      throw new ApiError(res.status, `깃허브 요청 실패 (${res.status})`)
    }
    if (!res.ok) {
      const message = (data as { message?: string } | null)?.message
      throw new ApiError(res.status, message ?? `깃허브 요청 실패 (${res.status})`)
    }
    return { data, link: res.headers.get('Link') }
  }

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    return (await send(method, API + path, body)).data as T
  }

  async function getAllPages<T>(path: string): Promise<T[]> {
    const items: T[] = []
    let url: string | undefined = API + path
    while (url) {
      const { data, link }: { data: unknown; link: string | null } = await send('GET', url)
      items.push(...(data as T[]))
      url = link?.match(/<([^>]*)>\s*;\s*rel="next"/)?.[1]
    }
    return items
  }

  return {
    request,

    async listRepos() {
      const repos = await getAllPages<{
        full_name: string
        default_branch: string
        private: boolean
        permissions?: { push?: boolean }
      }>('/user/repos?per_page=100&sort=pushed')
      return repos
        .filter((r) => r.permissions?.push)
        .map((r) => ({ fullName: r.full_name, defaultBranch: r.default_branch, private: r.private }))
    },

    async listBranches(repo) {
      const branches = await getAllPages<{ name: string }>(`/repos/${repo}/branches?per_page=100`)
      return branches.map((b) => b.name)
    },

    async loadTree(repo, branch) {
      const ref = await request<{ object: { sha: string } }>('GET', `/repos/${repo}/git/ref/${refPath(branch)}`)
      const headSha = ref.object.sha
      const commit = await request<{ tree: { sha: string } }>('GET', `/repos/${repo}/git/commits/${headSha}`)
      const treeSha = commit.tree.sha
      const tree = await request<{ tree: (Entry & { type: string })[]; truncated: boolean }>(
        'GET',
        `/repos/${repo}/git/trees/${treeSha}?recursive=1`,
      )
      // 폴더(tree), 서브모듈(commit), 심볼릭 링크(120000)는 편집 대상이 아니다
      const entries = tree.tree
        .filter((e) => e.type === 'blob' && e.mode !== '120000')
        .map(({ path, sha, mode, size }) => ({ path, sha, mode, size }))
      const blocked = tree.tree.filter((e) => e.type === 'commit' || e.mode === '120000').map((e) => e.path)
      return { headSha, treeSha, entries, blocked, truncated: tree.truncated }
    },

    async readFile(repo, entry) {
      if (entry.size > MAX_FILE_SIZE) return { kind: 'too-large' }
      const blob = await request<{ content: string }>('GET', `/repos/${repo}/git/blobs/${entry.sha}`)
      const text = decodeBase64Text(blob.content)
      return text === null ? { kind: 'binary' } : { kind: 'text', text }
    },
  }
}
