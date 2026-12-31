import { NetworkError, type GitHub, type Repo } from '../github/client'
import { getWorkspace, listDrafts, write, type SavedWorkspace } from './db'

/**
 * 커밋 안 한 변경이 있으면 처음 연 커밋을 그대로, 없으면 브랜치의 지금 커밋을 연다.
 * 읽기만 한다. 열다가 그만둘 수 있으므로 폰에 적는 일은 세션이 한다
 */
export async function openWorkspace(
  gh: GitHub,
  { fullName: repo, defaultBranch }: Pick<Repo, 'fullName' | 'defaultBranch'>,
  branch: string,
): Promise<SavedWorkspace> {
  const saved = await getWorkspace(repo, branch)
  if (saved && (await listDrafts(repo, branch)).length > 0) return saved
  try {
    return { repo, branch, defaultBranch, base: saved?.base, tree: await gh.loadTree(repo, branch) }
  } catch (e) {
    if (saved && e instanceof NetworkError) return saved
    throw e
  }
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
const MESSAGE = 'phone-ide:message'

/** 어느 레포의 것인지와 함께 하나만 적어 둔다. 비었으면 지운다 */
function remember(key: string, repo: string, text: string): void {
  try {
    write(() => (text ? localStorage.setItem(key, JSON.stringify([repo, text])) : localStorage.removeItem(key)))
  } catch {
    // 못 적으면 다음에 파일 대신 목록이 열리거나, 커밋 메시지를 다시 적을 뿐이다
  }
}

function recall(key: string, repo: string): string | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    return Array.isArray(saved) && saved[0] === repo && typeof saved[1] === 'string' ? saved[1] : null
  } catch {
    return null
  }
}

export const rememberOpenFile = (repo: string, path: string) => remember(OPEN_FILE, repo, path)

/** 이 레포에서 마지막에 열었던 파일의 경로 */
export const lastOpenFile = (repo: string) => recall(OPEN_FILE, repo)

export const rememberMessage = (repo: string, message: string) => remember(MESSAGE, repo, message)

/** 이 레포에서 적다 만 커밋 메시지 */
export const lastMessage = (repo: string) => recall(MESSAGE, repo) ?? ''
