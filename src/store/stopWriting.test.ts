// 다른 탭에 편집을 넘긴 페이지는 폰에 아무것도 쓰지 않는다. 멈추면 풀 수 없으므로 페이지마다 모듈을 새로 읽는다
import type { Draft, SavedWorkspace, SentCommit } from './db'

async function openPage() {
  vi.resetModules()
  return { ...(await import('./db')), ...(await import('./workspace')) }
}
type Page = Awaited<ReturnType<typeof openPage>>

const draft: Draft = { repo: 'me/a', branch: 'main', path: 'A.java', mode: '100644', baseText: 'old', text: '새 글' }
const workspace: SavedWorkspace = {
  repo: 'me/a',
  branch: 'main',
  defaultBranch: 'main',
  tree: { headSha: 'c1', treeSha: 't1', entries: [], blocked: [], truncated: false },
}
const sent: SentCommit = { drafts: [draft], next: { ...workspace, branch: 'phone/x' }, message: '고침', isNew: true }

/** 앱을 거치지 않고 읽은, 폰에 있는 모든 것 */
async function everythingStored() {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('phone-ide')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const stores = Array.from(db.objectStoreNames)
  const tx = db.transaction(stores)
  const requests = stores.map((name) => [name, tx.objectStore(name).getAll()] as const)
  await new Promise((resolve) => (tx.oncomplete = resolve))
  db.close()
  return { ...Object.fromEntries(requests.map(([name, { result }]) => [name, result])), local: { ...localStorage } }
}

const writes: [string, (page: Page) => unknown][] = [
  ['새 토큰', (page) => page.setToken('t2')],
  ['로그아웃', (page) => page.clearToken()],
  ['연 작업 공간', (page) => page.saveWorkspace({ ...workspace, branch: 'dev' })],
  ['자동 저장', (page) => page.putDraft({ ...draft, text: '옛 글' })],
  ['원래 내용으로 돌아온 자동 저장', (page) => page.putDraft({ ...draft, text: 'old' })],
  ['되돌리기', (page) => page.deleteDraft('me/a', 'main', 'A.java')],
  ['커밋 정리', (page) => page.settleCommit([draft], { ...workspace, branch: 'phone/x' })],
  ['보낸 커밋', (page) => page.putSent(workspace, [{ ...sent, message: '옛 탭에서 보냄' }])],
  ['거절당한 커밋 잊기', (page) => page.deleteSent(workspace)],
  ['지워진 브랜치 잊기', (page) => page.forgetBranches('me/a', ['main'])],
  ['마지막에 연 파일', (page) => page.rememberOpenFile('me/a', 'B.java')],
  ['적던 커밋 메시지', (page) => page.rememberMessage('me/a', '옛 메시지에 이어서')],
  ['보낸 커밋 메시지 지우기', (page) => page.rememberMessage('me/a', '')],
]

test.each(writes)('멈춘 뒤에는 쓰지 않는다: %s', async (_, write) => {
  const page = await openPage()
  await page.setToken('t1')
  await page.saveWorkspace({ ...workspace, branch: 'gone' })
  await page.saveWorkspace(workspace)
  await page.putDraft(draft)
  await page.putSent(workspace, [sent])
  page.rememberOpenFile('me/a', 'A.java')
  page.rememberMessage('me/a', '새 탭에서 적던 메시지')
  const before = await everythingStored()

  page.stopWriting()
  // 못 썼다고 알리든 그냥 넘어가든, 폰에 있는 것은 그대로여야 한다
  await Promise.resolve(write(page)).catch(() => {})
  expect(await everythingStored()).toEqual(before)

  // 멈추지 않은 페이지에서는 정말로 쓰는 일이다
  await write(await openPage())
  expect(await everythingStored()).not.toEqual(before)
})

test('멈춘 뒤의 저장은 거절된다. 저장한 줄 알면 안 된다', async () => {
  const page = await openPage()
  page.stopWriting()
  await expect(page.putDraft(draft)).rejects.toThrow('다른 탭')
  expect(await page.listDrafts('me/a', 'main')).toEqual([])
})

test('멈춘 페이지는 저장할 것이 없어도 새로고침해도 된다고 하지 않는다', async () => {
  const page = await openPage()
  const { saveEverything } = await import('../editor/autosave')
  await saveEverything()
  page.stopWriting()
  await expect(saveEverything()).rejects.toThrow('다른 탭')
})

test('멈추기 전에 부른 저장도, 아직 쓰기 시작하지 않았으면 쓰지 않는다', async () => {
  const page = await openPage()
  // 저장소를 여는 중이다
  const saving = page.putDraft(draft)
  page.stopWriting()
  await expect(saving).rejects.toThrow('다른 탭')
  expect(await page.listDrafts('me/a', 'main')).toEqual([])
})
