import { NetworkError, type GitHub, type Repo } from '../github/client'
import { getWorkspace, listDrafts, saveWorkspace, type SavedWorkspace } from './db'

let lastTurn = 0

/** 커밋 안 한 변경이 있으면 처음 연 커밋을 그대로, 없으면 브랜치의 지금 커밋을 연다 */
export async function openWorkspace(
  gh: GitHub,
  { fullName: repo, defaultBranch }: Pick<Repo, 'fullName' | 'defaultBranch'>,
  branch: string,
): Promise<SavedWorkspace> {
  const turn = ++lastTurn
  const saved = await getWorkspace(repo, branch)

  async function load(): Promise<SavedWorkspace> {
    if (saved && (await listDrafts(repo, branch)).length > 0) return saved
    try {
      return { repo, branch, defaultBranch, tree: await gh.loadTree(repo, branch) }
    } catch (e) {
      if (saved && e instanceof NetworkError) return saved
      throw e
    }
  }

  const workspace = await load()
  // 그사이 다른 것을 열었으면 마지막 작업 공간은 그쪽이다. 덮으면 다음에 엉뚱한 브랜치가 열린다
  if (turn === lastTurn) await saveWorkspace(workspace)
  return workspace
}

function isMalformed(segment: string): boolean {
  return ['', '.', '..', '.git'].includes(segment.toLowerCase()) || segment !== segment.trim()
}

/** 새 파일로 만들 수 있는 경로면 null. existing은 이미 있거나 가려진 모든 경로 */
export function newPathError(path: string, existing: string[]): string | null {
  if (path === '') return '파일 경로를 입력해 주세요'
  // \p{Cc}는 탭과 줄바꿈을 포함한 제어 문자
  if (/[\\\p{Cc}]/u.test(path) || path.split('/').some(isMalformed)) return '쓸 수 없는 경로예요'
  if (existing.includes(path)) return '이미 있는 파일이에요'
  if (existing.some((other) => other.startsWith(`${path}/`) || path.startsWith(`${other}/`))) {
    return '같은 이름의 파일이나 폴더가 있어요'
  }
  return null
}

const OPEN_FILE = 'phone-ide:open'

export function rememberOpenFile(repo: string, path: string): void {
  try {
    localStorage.setItem(OPEN_FILE, JSON.stringify([repo, path]))
  } catch {
    // 못 적으면 다음에 파일 대신 목록이 열릴 뿐이다
  }
}

/** 이 레포에서 마지막에 열었던 파일의 경로 */
export function lastOpenFile(repo: string): string | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(OPEN_FILE) ?? 'null')
    return Array.isArray(saved) && saved[0] === repo && typeof saved[1] === 'string' ? saved[1] : null
  } catch {
    return null
  }
}
