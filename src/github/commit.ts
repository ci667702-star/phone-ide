import type { Draft, SavedWorkspace } from '../store/db'
import { encodeBase64Text } from '../lib/text'
import { ApiError, refPath, type GitHub } from './client'

export type Target = { kind: 'new'; branch: string } | { kind: 'current' }

export class ConflictError extends Error {} // 현재 브랜치가 앞서 나감
export class BranchRejectedError extends Error {} // 보호됐거나 지워진 브랜치거나, 깃허브가 받지 않는 새 이름
export class BranchExistsError extends Error {}

/** beforeRef는 브랜치를 만들거나 옮기는 마지막 요청 바로 앞에서 기다린다. 그 요청의 답을 잃으면 올라갔는지 알 수 없다 */
export async function commitDrafts(
  gh: GitHub,
  ws: SavedWorkspace,
  drafts: Draft[],
  message: string,
  target: Target,
  beforeRef?: (next: SavedWorkspace) => Promise<void>,
): Promise<SavedWorkspace> {
  const git = `/repos/${ws.repo}/git`
  const post = (path: string, body: unknown) => gh.request<{ sha: string }>('POST', `${git}/${path}`, body)

  // 깃허브는 쓰기 요청을 동시에 보내지 말라고 하므로 하나씩 올린다
  const files: { path: string; mode: string; sha: string; size: number }[] = []
  for (const { path, mode, text } of drafts) {
    const { sha } = await post('blobs', { content: encodeBase64Text(text), encoding: 'base64' })
    files.push({ path, mode, sha, size: new TextEncoder().encode(text).length })
  }

  const tree = await post('trees', {
    base_tree: ws.tree.treeSha,
    tree: files.map(({ path, mode, sha }) => ({ path, mode, type: 'blob', sha })),
  })
  // 처음 연 커밋 위에 쌓아야, 그 뒤의 남의 변경을 덮어쓰지 않고 ref 갱신이 거절된다
  const commit = await post('commits', { message, tree: tree.sha, parents: [ws.tree.headSha] })

  const branch = target.kind === 'new' ? target.branch : ws.branch
  const entries = new Map([...ws.tree.entries, ...files].map((e) => [e.path, e]))
  const next: SavedWorkspace = {
    ...ws,
    branch,
    // 앱이 만든 브랜치는 그때쯤 합쳐지고 지워졌을 수 있어, 거기서 또 만든 브랜치는 처음 갈라져 나온 곳을 이어받는다
    base: target.kind === 'new' ? (ws.base ?? ws.branch) : ws.base,
    tree: {
      ...ws.tree,
      headSha: commit.sha,
      treeSha: tree.sha,
      entries: [...entries.values()].sort((a, b) => (a.path < b.path ? -1 : 1)),
    },
  }
  await beforeRef?.(next)
  if (target.kind === 'new') await createRef(gh, git, branch, commit.sha)
  else await updateRef(gh, git, branch, commit.sha)
  return next
}

/** 그 커밋이 브랜치에 들어 있는지. 그 위에 남이 더 올렸어도 true다 */
export async function isOnBranch(gh: GitHub, repo: string, branch: string, sha: string): Promise<boolean> {
  try {
    const ref = await gh.request<{ object: { sha: string } }>('GET', `/repos/${repo}/git/ref/${refPath(branch)}`)
    const head = ref.object.sha
    if (head === sha) return true
    const { status } = await gh.request<{ status: string }>('GET', `/repos/${repo}/compare/${sha}...${head}?per_page=1`)
    return status === 'ahead' || status === 'identical'
  } catch (e) {
    // 브랜치가 없거나, 깃허브가 그 커밋을 모른다
    if (e instanceof ApiError && e.status === 404) return false
    throw e
  }
}

/** ref를 만들거나 옮기기를 깃허브가 거절했는지. 문서에는 409도 있다 */
const isRefusal = (e: unknown): e is ApiError => e instanceof ApiError && [409, 422].includes(e.status)

async function createRef(gh: GitHub, git: string, branch: string, sha: string) {
  try {
    await gh.request('POST', `${git}/refs`, { ref: `refs/heads/${branch}`, sha })
  } catch (e) {
    if (isRefusal(e)) {
      if (e.message === 'Reference already exists') throw new BranchExistsError(e.message)
      throw new BranchRejectedError(e.message)
    }
    throw e
  }
}

async function updateRef(gh: GitHub, git: string, branch: string, sha: string) {
  try {
    await gh.request('PATCH', `${git}/refs/${refPath(branch)}`, { sha, force: false })
  } catch (e) {
    if (isRefusal(e)) {
      if (e.message === 'Update is not a fast forward') throw new ConflictError(e.message)
      throw new BranchRejectedError(e.message)
    }
    throw e
  }
}

export async function createPullRequest(
  gh: GitHub,
  p: { repo: string; head: string; base: string; title: string },
): Promise<string> {
  const { title, head, base } = p
  const pr = await gh.request<{ html_url: string }>('POST', `/repos/${p.repo}/pulls`, { title, head, base })
  return pr.html_url
}

/** 'phone/20261230-1405', 폰의 현지 시각 */
export function suggestBranch(now: Date): string {
  const two = (n: number) => String(n).padStart(2, '0')
  const date = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`
  return `phone/${date}-${two(now.getHours())}${two(now.getMinutes())}`
}
