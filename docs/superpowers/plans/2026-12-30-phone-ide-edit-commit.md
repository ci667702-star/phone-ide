# 폰 IDE 1단계 (편집과 커밋) 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 폰에서 깃허브 레포의 여러 파일을 고치거나 새로 만들어 새 브랜치에 커밋 하나로 올리고 PR까지 만드는 사이트를 만든다.

**Architecture:** 서버 없는 정적 PWA다. 브라우저가 깃허브 API를 직접 부르고, 토큰과 쓰던 코드는 IndexedDB에 둔다. 커밋 안 한 변경이 있는 동안은 처음 연 커밋(`headSha`)을 고정해 두고 그 위에 커밋하므로, 남의 변경을 덮어쓰지 않는다.

**Tech Stack:** TypeScript 7.1, React 19.3, Vite 8.4, CodeMirror 6, idb 8, diff 10, vite-plugin-pwa 2, Vitest 5

**Spec:** `docs/superpowers/specs/2026-12-30-phone-ide-design.md`

## Global Constraints

- 이번 범위는 스펙 12장의 1단계뿐이다. 미리보기와 자바 실행의 버튼이나 빈 화면도 만들지 않는다.
- Node `^22.12.0 || ^24.0.0 || >=26.0.0` (Vitest 5가 지원하는 범위).
- 요청은 `https://api.github.com`으로만 보낸다. 토큰은 URL, 로그, 오류 문구에 넣지 않는다.
- 토큰은 fine-grained, 권한은 Contents와 Pull requests 읽기/쓰기.
- 입력이 멈추면 1초 안에 폰에 저장한다.
- 바이너리와 1MB(1,048,576바이트)가 넘는 파일은 편집하지 않는다.
- 커밋 기본값은 새 브랜치다. ref 갱신은 항상 `force: false`.
- 화면 문구는 한국어. 폭 360px에서 가로 스크롤이 없고, 버튼은 44px 이상.
- 프로젝트는 독립된 새 깃 레포 `phone-ide/`에 만든다. 홈 폴더 레포에 커밋하지 않는다.
- 자동 테스트는 가짜 `fetch`를 쓰고 실제 깃허브를 부르지 않는다.

## Review Focus

1. `gradlew`처럼 실행 권한이 있는 파일을 고쳐도 권한(`100755`)이 유지된다. → Task 4
2. 줄바꿈이 CRLF인 파일에서 한 줄만 고치면 그 줄만 바뀐다. → Task 5
3. 커밋이 올라가는 중에 더 입력한 내용이 사라지지 않는다. → Task 3
4. 저장 전 1초 사이에 다른 앱으로 넘어가도 내용이 남는다. → Task 5
5. 커밋 버튼을 연달아 눌러도 커밋은 하나다. → Task 7

## 파일 구조

| 파일 | 역할 |
|---|---|
| `src/lib/text.ts` | base64와 텍스트 변환, 바이너리와 줄바꿈 판별 |
| `src/github/client.ts` | API 요청, 오류 분류, 레포/브랜치/파일 읽기 |
| `src/github/commit.ts` | 커밋과 PR 만들기 |
| `src/store/db.ts` | 토큰, 작업 공간, 초안 저장 |
| `src/store/session.ts` | 저장과 커밋 뒤 정리를 한 줄로 세워, 늦게 온 저장이 예전 브랜치에 적히지 않게 함 |
| `src/editor/Editor.tsx`, `KeyBar.tsx`, `autosave.ts` | 편집기, 기호줄, 자동 저장 |
| `src/store/workspace.ts` | 작업 공간 열기, 새 파일 경로 확인 |
| `src/screens/Connect.tsx`, `RepoPicker.tsx`, `Workspace.tsx`, `FileList.tsx`, `Changes.tsx` | 화면 |
| `src/screens/Notice.tsx` | 오류 문구와 다시 시도 버튼 |
| `src/screens/useBackToClose.ts`, `useAppHeight.ts` | 폰의 뒤로 가기와 화면 키보드 대응 |
| `dev/fakeGitHub.ts`, `dev/demo.html` | 테스트와 토큰 없는 연습 화면이 함께 쓰는 가짜 깃허브. 빌드에는 들어가지 않는다 |
| `src/App.tsx` | 화면 전환, 토큰 만료 처리 |

테스트는 대상 파일 옆에 `*.test.ts(x)`로 둔다.

---

### Task 1: 프로젝트와 텍스트 변환

**Files:** Create `package.json`, `vite.config.ts`, `tsconfig.json`, `index.html`, `src/main.tsx`, `src/test-setup.ts`, `src/lib/text.ts` · Test `src/lib/text.test.ts`

**Interfaces — Produces:**
```ts
decodeBase64Text(b64: string): string | null  // 텍스트가 아니면 null
encodeBase64Text(text: string): string
detectEol(text: string): '\r\n' | '\n'         // 모든 줄이 CRLF일 때만 '\r\n'
```

- [ ] **Step 1:** `phone-ide/`에서 `git init`, Vite React TypeScript 구성을 만든다. 의존성은 위 Tech Stack과 `@codemirror/lang-{java,javascript,html,css}`, 개발용은 `jsdom`, `fake-indexeddb`, `@testing-library/react`, `@testing-library/user-event`. Vitest 환경은 `jsdom`, `test-setup.ts`는 `fake-indexeddb/auto`를 불러온다. 스크립트: `dev`, `build`(`tsc --noEmit && vite build`), `test`(`vitest run`).
- [ ] **Step 2:** 실패하는 테스트를 쓴다.
```ts
test('한글과 BOM이 왕복해도 같다', () => {
  const s = '\uFEFF// 안녕 👋\r\n'
  expect(decodeBase64Text(encodeBase64Text(s))).toBe(s)
})
test('깃허브가 넣은 줄바꿈을 무시한다', () => expect(decodeBase64Text('aGVs\nbG8=\n')).toBe('hello'))
test('NUL이나 잘못된 UTF-8은 null', () => {
  expect(decodeBase64Text('AAE=')).toBeNull()
  expect(decodeBase64Text('//4=')).toBeNull()
})
test('줄바꿈 판별', () => {
  expect(detectEol('a\r\nb\r\n')).toBe('\r\n')
  expect(detectEol('a\r\nb\n')).toBe('\n')
  expect(detectEol('a')).toBe('\n')
})
```
- [ ] **Step 3:** `npx vitest run src/lib` → 함수가 없어 FAIL.
- [ ] **Step 4:** 구현한다. 디코딩은 `new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })`를 쓴다.
- [ ] **Step 5:** 같은 명령 PASS, `npm run build` 성공. 커밋 `feat: 프로젝트와 텍스트 변환`.

### Task 2: 깃허브 읽기

**Files:** Create `src/github/client.ts` · Test `src/github/client.test.ts`

**Interfaces — Produces:**
```ts
type Repo = { fullName: string; defaultBranch: string; private: boolean }
type Entry = { path: string; sha: string; mode: string; size: number }
type Tree = { headSha: string; treeSha: string; entries: Entry[]; truncated: boolean }
type FileResult = { kind: 'text'; text: string } | { kind: 'binary' } | { kind: 'too-large' }
class AuthError extends Error {}      // 401
class NetworkError extends Error {}   // fetch 자체 실패
class ApiError extends Error { status: number }
interface GitHub {
  request<T>(method: string, path: string, body?: unknown): Promise<T>
  listRepos(): Promise<Repo[]>
  listBranches(repo: string): Promise<string[]>
  loadTree(repo: string, branch: string): Promise<Tree>
  readFile(repo: string, entry: Entry): Promise<FileResult>
}
createGitHub(token: string, fetchFn?: typeof fetch): GitHub
refPath(branch: string): string   // 'feat/a#b' → 'heads/feat/a%23b'
```

- [ ] **Step 1:** 가짜 `fetch`로 실패하는 테스트를 쓴다. 테스트 이름과 확인할 값:
  - `모든 요청에 인증 헤더를 붙인다`: `Authorization: Bearer t`, `Accept: application/vnd.github+json`이 있고 URL에 토큰이 없다.
  - `다음 페이지까지 읽는다`: 첫 응답의 `Link`에 `rel="next"`가 있으면 두 페이지의 레포를 합친다.
  - `푸시 권한이 없는 레포는 뺀다`: `permissions.push: false`인 레포가 결과에 없다.
  - `401은 AuthError, 403은 status 403인 ApiError, fetch 거부는 NetworkError`.
  - `loadTree는 blob만 돌려주고 mode를 보존한다`: 폴더와 서브모듈은 빠지고 `gradlew`는 `100755`.
  - `심볼릭 링크(120000)는 목록에서 뺀다`.
  - `1048577바이트 파일은 요청 없이 too-large`, `1048576바이트는 읽는다`.
  - `refPath('feat/a#b')`는 `'heads/feat/a%23b'`.
- [ ] **Step 2:** `npx vitest run src/github/client.test.ts` → FAIL.
- [ ] **Step 3:** 구현한다. 경로는 `/user/repos?per_page=100&sort=pushed`, `/repos/{r}/branches?per_page=100`, `/repos/{r}/git/ref/{refPath}` → `/git/commits/{sha}` → `/git/trees/{treeSha}?recursive=1`, `/git/blobs/{sha}`. 요청은 `cache: 'no-store'`로 보낸다.
- [ ] **Step 4:** 같은 명령 PASS. 커밋 `feat: 깃허브 읽기`.

### Task 3: 폰에 저장

**Files:** Create `src/store/db.ts`, `src/store/session.ts` · Test `src/store/db.test.ts`, `src/store/session.test.ts`

**Interfaces — Consumes:** `Tree` (Task 2). **Produces:**
```ts
type Draft = { repo: string; branch: string; path: string; mode: string; baseText: string | null; text: string }  // baseText null = 새 파일
type SavedWorkspace = { repo: string; branch: string; defaultBranch: string; tree: Tree }
getToken(): Promise<string | null>;  setToken(t: string): Promise<void>;  clearToken(): Promise<void>
saveWorkspace(w: SavedWorkspace): Promise<void>
getWorkspace(repo: string, branch: string): Promise<SavedWorkspace | null>
getLastWorkspace(): Promise<SavedWorkspace | null>    // 마지막으로 저장한 것
putDraft(d: Draft): Promise<void>                     // text === baseText면 삭제
listDrafts(repo: string, branch: string): Promise<Draft[]>   // 경로순
settleCommit(committed: Draft[], next: SavedWorkspace): Promise<void>
deleteDraft(repo: string, branch: string, path: string): Promise<void>   // 새 파일을 버릴 때도 쓴다

// session.ts: save, discard, settle, drafts는 부른 순서대로 하나씩 실행된다
interface DraftSession {
  workspace(): SavedWorkspace
  // 연 파일의 기준 내용을 기억한다. readFrom은 그 내용을 읽을 때의 workspace()이고, 그사이 커밋이 정리됐으면 아무것도 하지 않고 false
  open(file: { path: string; mode: string; baseText: string | null }, readFrom: SavedWorkspace): boolean
  drafts(): Promise<Draft[]>                           // 앞서 부른 저장까지 반영된 지금 브랜치의 초안
  save(path: string, text: string): Promise<void>      // 실행되는 순간의 브랜치와 기준 내용으로 putDraft
  discard(path: string): Promise<void>                 // 실행되는 순간의 브랜치에서 deleteDraft
  settle(committed: Draft[], next: SavedWorkspace): Promise<void>  // settleCommit 뒤 작업 공간과 기준 내용을 바꾼다
}
createDraftSession(workspace: SavedWorkspace): DraftSession
```

- [ ] **Step 1:** 실패하는 테스트를 쓴다.
```ts
const d = { repo: 'me/app', branch: 'main', path: 'A.java', mode: '100644', baseText: 'a', text: 'b' }
const next = { repo: 'me/app', branch: 'phone/x', defaultBranch: 'main',
  tree: { headSha: 'c2', treeSha: 't2', entries: [], truncated: false } }

test('원래 내용으로 되돌리면 초안이 사라진다', async () => {
  await putDraft(d); await putDraft({ ...d, text: 'a' })
  expect(await listDrafts('me/app', 'main')).toEqual([])
})
test('커밋한 초안은 지워진다', async () => {
  await putDraft(d); await settleCommit([d], next)
  expect(await listDrafts('me/app', 'main')).toEqual([])
  expect(await listDrafts('me/app', 'phone/x')).toEqual([])
  expect(await getLastWorkspace()).toEqual(next)
})
test('커밋 중에 더 쓴 내용은 새 브랜치로 옮겨진다', async () => {
  await putDraft({ ...d, text: 'bc' }); await settleCommit([d], next)
  expect(await listDrafts('me/app', 'main')).toEqual([])
  expect(await listDrafts('me/app', 'phone/x')).toEqual([{ ...d, branch: 'phone/x', baseText: 'b', text: 'bc' }])
})
test('로그아웃해도 초안은 남는다', async () => {
  await setToken('t'); await putDraft(d); await clearToken()
  expect(await getToken()).toBeNull()
  expect(await listDrafts('me/app', 'main')).toHaveLength(1)
})
```
  `빈 새 파일도 초안으로 남는다`: `baseText: null, text: ''`를 저장하면 목록에 있다. 각 테스트 전에 모든 저장소를 비운다. 커밋하는 동안 새로 고친 다른 파일의 초안도 새 브랜치로 옮겨지는 테스트를 하나 더 쓴다.
- [ ] **Step 2:** `npx vitest run src/store` → FAIL.
- [ ] **Step 3:** `idb`로 구현한다. 초안 키는 `[repo, branch, path]`. `settleCommit`은 초안과 작업 공간을 트랜잭션 하나로 바꾼다.
- [ ] **Step 4:** 같은 명령 PASS. 커밋 `feat: 토큰과 초안 저장`.
- [ ] **Step 5:** `session.test.ts`에 실패하는 테스트를 쓴다. `d`와 `next`는 위와 같고, 시작 작업 공간은 `main` 브랜치다.
```ts
test('정리하는 사이에 온 저장은 새 브랜치에 적힌다', async () => {
  const s = createDraftSession(main)
  s.open({ path: 'A.java', mode: '100644', baseText: 'a' }, main)
  await s.save('A.java', 'b')
  await Promise.all([s.settle([d], next), s.save('A.java', 'bc')])
  expect(await listDrafts('me/app', 'main')).toEqual([])
  expect(await listDrafts('me/app', 'phone/x')).toEqual([{ ...d, branch: 'phone/x', baseText: 'b', text: 'bc' }])
  expect(s.workspace()).toEqual(next)
})
```
  그리고: `정리 뒤 커밋한 내용 그대로 저장하면 초안이 없다`, `앞선 저장이 실패해도 다음 저장은 된다`, `정리에 실패하면 작업 공간과 기준 내용이 그대로다`, `새 파일을 버리면 초안이 사라진다`, `열지 않은 파일을 저장하면 오류를 낸다`, `정리 전에 읽은 내용으로는 열 수 없다`, `drafts는 기다리지 않은 저장까지 담는다`.
- [ ] **Step 6:** 구현하고 `npx vitest run src/store` PASS. `putDraft`와 `deleteDraft`는 요청한 바로 뒤 `tx.commit()`을 불러, 새로고침으로 화면이 사라져도 저장이 끝나게 한다. 커밋 `feat: 저장과 커밋 정리를 순서대로`.

### Task 4: 커밋과 PR

**Files:** Create `src/github/commit.ts` · Test `src/github/commit.test.ts`

**Interfaces — Consumes:** `GitHub.request`, `refPath`, `Draft`, `SavedWorkspace`. **Produces:**
```ts
type Target = { kind: 'new'; branch: string } | { kind: 'current' }
class ConflictError extends Error {}       // 현재 브랜치가 앞서 나감
class BranchRejectedError extends Error {} // 보호됐거나 지워져서 현재 브랜치에 바로 커밋할 수 없음
class BranchExistsError extends Error {}
commitDrafts(gh: GitHub, ws: SavedWorkspace, drafts: Draft[], message: string, target: Target): Promise<SavedWorkspace>
createPullRequest(gh: GitHub, p: { repo: string; head: string; base: string; title: string }): Promise<string> // PR 주소
suggestBranch(now: Date): string           // 'phone/20261230-1405', 폰의 현지 시각
```

- [ ] **Step 1:** 요청을 기록하는 가짜 `GitHub`로 실패하는 테스트를 쓴다.
  - `두 파일을 커밋 하나로 만든다`: blob 2번, tree 1번, commit 1번, ref 1번 순서. `base_tree`는 `ws.tree.treeSha`, `parents`는 `[ws.tree.headSha]`.
  - `실행 권한을 유지한다`: `gradlew` 초안의 tree 항목이 `mode: '100755'`.
  - `새 브랜치`: `POST /git/refs`에 `ref: 'refs/heads/phone/x'`.
  - `현재 브랜치`: `PATCH /git/refs/heads/main`에 `force: false`.
  - `PATCH가 422이고 메시지가 'Update is not a fast forward'면 ConflictError`, 그 밖의 PATCH 422는 `BranchRejectedError`. `POST refs가 422이고 메시지가 'Reference already exists'면 BranchExistsError`, 다른 422는 `ApiError` 그대로.
  - `새 파일`: `baseText: null`인 초안은 `mode: '100644'`로 tree에 들어가고, 결과 목록에 경로순으로 추가된다.
  - `결과 작업 공간`: 새 브랜치 이름, 새 `headSha`와 `treeSha`, 고친 항목만 새 blob sha와 바이트 크기로 바뀐 목록.
  - `suggestBranch(new Date(2026, 11, 30, 14, 5))`는 `'phone/20261230-1405'`.
- [ ] **Step 2:** `npx vitest run src/github/commit.test.ts` → FAIL.
- [ ] **Step 3:** 구현한다. blob은 `encodeBase64Text`와 `encoding: 'base64'`로 보낸다. 자동 재시도는 하지 않는다.
- [ ] **Step 4:** 같은 명령 PASS. 커밋 `feat: 커밋과 PR 만들기`.

### Task 5: 편집기, 기호줄, 자동 저장

**Files:** Create `src/editor/Editor.tsx`, `src/editor/KeyBar.tsx`, `src/editor/autosave.ts` · Test `src/editor/editor.test.tsx`, `src/editor/autosave.test.ts`

**Interfaces — Consumes:** `detectEol`. **Produces:**
```ts
createEditorState(path: string, text: string, onChange: (text: string) => void): EditorState
Editor(props: { path: string; text: string; onChange(text: string): void; onView(v: EditorView | null): void })
KeyBar(props: { view: EditorView | null })
createAutosave(save: (text: string) => Promise<void>, delayMs?: number /* 800 */):
  { change(text: string): void; flush(): Promise<void>; dispose(): void }
```

- [ ] **Step 1:** 실패하는 테스트를 쓴다.
  - `CRLF 유지`: `'a\r\nb\r\n'`을 열고 맨 앞에 `x`를 넣으면 `onChange`가 `'xa\r\nb\r\n'`을 받는다.
  - `섞인 줄바꿈 유지`: `'a\r\nb\n'`에 같은 입력을 하면 `'xa\r\nb\n'`.
  - `기호줄`: `{`는 커서 위치에 `{` 한 글자를 넣고, Tab은 들여쓰기, ←와 →는 커서를 한 칸 옮기고, ↶는 되돌린다.
  - `기호줄을 눌러도 키보드가 닫히지 않는다`: 버튼의 `pointerdown`이 `preventDefault`된다.
  - `자동 저장`(가짜 타이머): 마지막 입력 799ms 뒤에는 저장 0번, 800ms에 마지막 내용으로 1번.
  - `화면을 벗어나면 바로 저장`: `visibilitychange`(hidden)와 `pagehide`에서 남은 내용을 저장한다.
  - `저장 순서`: 앞선 저장이 느려도 마지막 내용이 마지막에 저장된다.
- [ ] **Step 2:** `npx vitest run src/editor` → FAIL.
- [ ] **Step 3:** 구현한다. `EditorState.lineSeparator.of(detectEol(text))`를 쓰고 내용은 `state.sliceDoc()`으로 꺼낸다(`doc.toString()`은 줄바꿈을 바꾼다). 언어는 확장자로 고른다: java, js/jsx/ts/tsx, html, css, 나머지는 일반 텍스트. 글자는 16px 이상으로 해서 아이폰의 자동 확대를 막고, 자동 대문자와 맞춤법 검사는 끈다.
- [ ] **Step 4:** 같은 명령 PASS. 커밋 `feat: 편집기와 자동 저장`.

### Task 6: 연결부터 편집까지

**Files:** Create `src/App.tsx`, `src/store/workspace.ts`, `src/screens/{Connect,RepoPicker,Workspace,FileList,Notice}.tsx`, `src/styles.css`, `dev/fakeGitHub.ts` · Modify `src/main.tsx`, `src/github/client.ts`, `tsconfig.json` · Test `src/App.test.tsx`, `src/store/workspace.test.ts`, `src/github/client.test.ts`

Step 4와 5에서 더: Create `src/screens/useBackToClose.ts`, `src/screens/useAppHeight.ts`, `dev/demo.html`, `dev/demo.tsx` · Modify `index.html`, `src/styles.css`

**Interfaces — Consumes:** Task 2, 3, 5의 함수. 초안은 `putDraft`, `listDrafts`가 아니라 `DraftSession`으로만 쓰고 읽는다. 파일은 `workspace()`를 먼저 받아 두고 읽은 뒤 `open`하며, `false`면 처음부터 다시 읽는다. **Produces:**
```ts
App(props: { makeGitHub?: (token: string) => GitHub })
openWorkspace(gh: GitHub, repo: Pick<Repo, 'fullName' | 'defaultBranch'>, branch: string): Promise<SavedWorkspace>  // workspace.ts
newPathError(path: string, existing: string[]): string | null                   // workspace.ts, null이면 사용 가능
errorText(error: unknown): string                                               // Notice.tsx, 화면마다 같은 오류 문구
// client.ts의 Tree에 더한다: 심볼릭 링크와 서브모듈의 경로. 편집은 못 하지만 새 파일이 덮어쓰면 안 된다
type Tree = { headSha: string; treeSha: string; entries: Entry[]; blocked: string[]; truncated: boolean }
```

- [ ] **Step 1:** 가짜 `GitHub`를 넣어 실패하는 테스트를 쓴다.
  - `토큰 입력 → 레포 → 브랜치 → 파일 → 편집`까지 이어지고, 고친 파일에 `●`가 붙는다.
  - `토큰 다듬기`: 앞뒤 공백은 지운다. 보이는 ASCII가 아닌 글자가 섞이면 요청 없이 아래와 같은 안내를 보여준다.
  - `잘못된 토큰은 저장하지 않는다`: `listRepos`가 `AuthError`면 `토큰이 맞지 않거나 만료됐어요`를 보여준다.
  - `다시 열면 이어서 쓴다`: 초안이 있는 상태로 `App`을 새로 그리면 마지막 작업 공간과 고친 내용이 보인다. `gh`가 `NetworkError`를 던져도 같다.
  - `저장 실패를 알린다`: 저장이 실패하면 `폰에 저장하지 못했어요. 이 화면을 닫지 마세요`가 보이고, 다음 저장이 성공하면 사라진다.
  - `깃허브 오류`: `ApiError`면 `깃허브 요청에 실패했어요 (403)`처럼 상태 번호를, `NetworkError`면 `인터넷에 연결할 수 없어요`를 보여주고, 둘 다 다시 시도 버튼이 있다. 403과 404에는 `토큰이 이 레포를 허용하는지 확인해 주세요`를 덧붙인다. 그 밖의 오류는 `문제가 생겼어요`.
  - `저장 공간 유지 요청`: 연결되면 `navigator.storage.persist`를 한 번 부르고, 없는 브라우저에서도 동작한다.
  - `초안이 있으면 headSha를 고정한다`: 원격이 `c9`로 바뀌어도 `openWorkspace`는 저장된 `c1`을 돌려준다. 초안이 없으면 `c9`, 초안 없이 `NetworkError`면 저장된 작업 공간.
  - `열기만 해서는 아무것도 쓰지 않는다`: `openWorkspace`는 읽기만 한다. 작업 공간은 `DraftSession`이 초안과 같은 순서로 저장한다. 열다가 그만둔 브랜치는 마지막 작업 공간이 되지 않고, 저장된 기준 커밋도 바꾸지 않는다.
  - `저장 공간이 꽉 차도 열린다`: 쓰기가 모두 실패해도 저장해 둔 초안을 열어 볼 수 있다.
  - `편집 중 토큰이 만료돼도 초안이 남는다`: `AuthError` 뒤 새 토큰을 넣으면 같은 파일과 내용으로 돌아온다.
  - `바이너리와 큰 파일`: 각각 `편집할 수 없는 파일이에요`, `1MB가 넘어 열 수 없어요`.
  - `truncated`면 `파일이 너무 많아 일부만 보여요`.
  - `마지막 파일로 돌아온다`: 앱을 다시 열면 마지막에 열었던 파일이 열린다. 그 파일이 없으면 파일 목록이 열린다.
  - `없어진 브랜치`: 다시 열 때 마지막 브랜치가 404면 레포 화면으로 가고 `phone/x 브랜치를 찾을 수 없어요. 다시 골라 주세요`가 보인다.
  - `로그아웃`: 레포 화면의 `로그아웃`을 누르면 토큰이 지워지고 연결 화면이 나온다. 초안은 남는다.
  - `새 파일`: `＋ 새 파일`에 `src/main/java/B.java`를 넣으면 빈 편집기가 열리고 목록에 `●`와 함께 보이며, 앱을 다시 열어도 남는다.
  - `newPathError`: 빈 값, `/a`, `a/`, `a//b`, `../a`, `a/./b`, `.git/x`, 역슬래시가 든 경로, 이미 있는 파일, 기존 파일을 폴더로 쓰는 경로(`A.java/B`), 기존 폴더와 같은 경로는 오류 문구를 돌려준다. `src/B.java`는 `null`.
  - `보이지 않는 항목도 덮어쓰지 않는다`: `blocked`에 있는 경로와 그 아래 경로도 새 파일로 만들 수 없다. `truncated`면 `＋ 새 파일`이 꺼지고 `파일이 너무 많아 새 파일은 만들 수 없어요`가 보인다.
  - `빈 레포`(브랜치 0개)면 `아직 커밋이 없는 레포예요`.
- [ ] **Step 2:** `npx vitest run src/App.test.tsx` → FAIL.
- [ ] **Step 3:** 구현한다. 연결 화면에는 필요한 권한 두 가지, 레포를 골라서 허용하라는 안내, 짧은 만료일 안내, `https://github.com/settings/personal-access-tokens/new` 링크를 둔다. 입력칸은 `type="password"`. `☰`를 누르면 경로 검색이 되는 파일 목록이 열린다. 파일을 바꾸기 전에 `flush()`를 기다린다.
  같은 명령 PASS. 커밋 `feat: 레포를 열고 편집하기`.
- [ ] **Step 4:** 기호줄을 키보드 위에 붙인다. viewport 메타에 `interactive-widget=resizes-content`를 넣고, 아이폰은 `visualViewport`의 높이에 맞춘다. 실수로 당겨서 새로고침되지 않게 `overscroll-behavior: none`을 준다. 파일 목록이 열려 있을 때 폰의 뒤로 가기는 앱을 나가지 않고 목록을 닫는다. 편집하다가 토큰이 만료돼 뜬 연결 화면과 `레포 바꾸기`로 연 레포 화면에서도 버튼이나 뒤로 가기로 편집하던 화면에 돌아간다. 그동안 편집기는 없애지 않고 숨겨 두므로 인터넷이 없어도 돌아갈 수 있다.
- [ ] **Step 5:** 디자인을 입힌다. `dev/demo.html`은 가짜 깃허브로 앱을 띄운다. `npm run dev`로 360x740 화면에서 밝은 화면과 어두운 화면, 가로 스크롤이 없는지, 쓰자마자 새로고침해도 내용이 남는지 확인한다. 커밋 `feat: 폰 화면에 맞추기`.

### Task 7: 변경 확인, 커밋, PR

**Files:** Create `src/screens/Changes.tsx` · Modify `src/screens/Workspace.tsx`, `src/App.tsx` · Test `src/screens/Changes.test.tsx`

**Interfaces — Consumes:** `commitDrafts`, `createPullRequest`, `suggestBranch`, `DraftSession`, 새 브랜치 이름 확인에만 `listDrafts`. **Produces:**
```ts
Changes(props: { gh: GitHub; session: DraftSession; onCommitted(next: SavedWorkspace): void; onBack(): void })
```

- [ ] **Step 1:** 실패하는 테스트를 쓴다.
  - `바뀐 줄을 보여준다`: 추가는 `+`, 삭제는 `-`를 붙여 색 없이도 구분된다.
  - `새 파일`은 `새 파일` 표시와 함께 모든 줄이 `+`로 보이고, 빈 파일도 목록에 나온다. 되돌리면 파일이 목록에서 사라진다.
  - `마지막 글자까지 커밋한다`: 쓰자마자 변경 화면을 열거나 커밋해도, 편집기의 `flush()`와 `session.drafts()`를 거쳐 방금 쓴 내용이 들어간다.
  - `기본은 새 브랜치`: 브랜치 칸에 `suggestBranch` 값이 있고, 현재 브랜치에 커밋하려면 직접 바꿔 골라야 한다.
  - `메시지가 비었거나 변경이 없으면 커밋 버튼이 꺼진다`.
  - `두 번 눌러도 한 번만`: 연달아 클릭해도 `commitDrafts`에 해당하는 commit 요청이 1번.
  - `충돌`: `ConflictError`면 `그사이 브랜치가 바뀌었어요. 새 브랜치에 커밋해 주세요`를 보여주고 새 브랜치를 선택해 둔다. 초안은 그대로다. `BranchRejectedError`면 `이 브랜치에는 바로 커밋할 수 없어요. 새 브랜치에 커밋해 주세요`이고 나머지는 같다.
  - `이미 있는 브랜치`: `BranchExistsError`거나 그 이름으로 폰에 남은 초안이 있으면 `이미 있는 브랜치예요. 다른 이름을 써 주세요`. 폰에 남은 초안 때문이면 요청을 보내지 않는다. 브랜치 이름의 앞뒤 공백은 지운다.
  - `인터넷 끊김`: `인터넷이 끊겨 커밋됐는지 확인하지 못했어요. 코드는 폰에 남아 있어요`와 다시 시도 버튼. 그 뒤 다시 시도해서 `BranchExistsError`나 `ConflictError`가 나면 `조금 전 커밋이 이미 올라갔을 수 있어요. 깃허브에서 확인하거나 새 브랜치 이름으로 커밋해 주세요`.
  - `되돌리기`: 확인을 거친 뒤 그 파일의 초안만 지운다.
  - `뒤로 가기`: 폰의 뒤로 가기는 변경 화면을 닫고 편집기로 돌아간다. 커밋은 계속 진행된다.
  - `PR`: 새 브랜치에 커밋한 뒤 `PR 만들기`를 누르면 `base`가 그 브랜치가 갈라져 나온 브랜치이고, 완료 뒤 PR 링크가 보인다. 앱이 만든 브랜치에서 또 만든 브랜치는 처음 갈라져 나온 곳을 이어받는다. 갈라져 나온 곳을 모르거나 자기 자신이면 `defaultBranch`이고, 그것도 자기 자신이면 만들지 않는다. 버튼 바로 위에 `<head> → <base>`를 보여준다. 422면 `PR을 만들지 못했어요. 이 브랜치의 PR이 이미 있는지 확인해 주세요`.
- [ ] **Step 2:** `npx vitest run src/screens` → FAIL.
- [ ] **Step 3:** `diff`의 `structuredPatch`(앞뒤 3줄)로 구현한다. 커밋에 성공하면 `session.settle` → `onCommitted` 순서로 부르고, 되돌리기는 `session.discard`를 쓴다. 열린 편집기는 옮겨진 초안이 있으면 그 내용을 이어서 쓰고, 되돌린 파일이면 원래 내용으로 바뀐다. 올리는 동안에는 되돌리기를 끈다.
- [ ] **Step 4:** `npm test` 전체 PASS. 커밋 `feat: 변경 확인과 커밋`.

### Task 8: 홈 화면 설치와 실제 확인

**Files:** Modify `vite.config.ts`, `index.html`, `src/App.tsx` · Create `src/useOnlyTab.ts`, `public/icon-192.png`, `public/icon-512.png`, `README.md` · Test `src/useOnlyTab.test.tsx`

- [ ] **Step 1:** `vite-plugin-pwa`를 `registerType: 'prompt'`로 넣는다. 편집 중에 저절로 새로고침되지 않게 하려는 것이다. 앱 파일만 캐시하고 `api.github.com` 응답은 캐시하지 않는다. 새 버전 안내를 누르면 `flush()`를 기다린 뒤 새로고침한다.
  홈 화면 앱과 브라우저 탭은 같은 저장소를 쓴다. 옛 탭이 새로 쓴 코드를 덮지 않게, 한 번에 한 곳에서만 편집한다(`navigator.locks`). 나중에 연 쪽이 요청하면 먼저 연 쪽은 쓰던 글을 저장한 다음 잠금을 내주고, `다른 탭에서 열어서 여기서는 멈췄어요`와 `여기서 이어서 쓰기` 버튼을 보여준다. 나중에 연 쪽은 잠금을 얻은 뒤에 저장소를 읽는다. 1초 안에 내주지 않으면(브라우저가 재워 둔 탭) 빼앗는다(`steal`). 버튼은 새로고침해서 다시 이어받는다. `navigator.locks`가 없으면 그냥 동작한다.
- [ ] **Step 2:** 빌드할 때만 CSP를 넣는다: `default-src 'self'; connect-src 'self' https://api.github.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'`.
- [ ] **Step 3:** `npm test`와 `npm run build`가 통과하고, `npx vite preview`에서 콘솔에 CSP 오류가 없으며, 네트워크를 끊고 새로고침해도 앱이 열린다.
- [ ] **Step 4:** 사용자에게 HTTPS로 올릴 곳과 시험용 레포를 확인받는다. 확인 없이 배포하거나 실제 레포에 커밋하지 않는다.
- [ ] **Step 5:** 사용자가 폰에서 직접 토큰을 넣고 확인한다.
  - 두 파일을 고치고 새 파일 하나를 만든 뒤 앱을 완전히 껐다 켜도 내용이 남는다. 쓰자마자 새로고침해도 남는다.
  - 새 브랜치에 커밋 하나로 올라가고, 깃허브에서 바뀐 줄이 고친 줄과 같다.
  - PR이 만들어진다.
  - 한글 입력이 끊기거나 중복되지 않고, 기호줄이 키보드 위에 보인다.
- [ ] **Step 6:** README에 토큰 만드는 법과 실행 방법을 쓴다. 커밋 `feat: 홈 화면 설치 지원`.

## 이번에 하지 않는 것

깃허브에 이미 있는 파일의 삭제와 이름 바꾸기, 미리보기, 자바 실행, 깃허브 로그인 버튼.
