# 미뤄 둔 문제 고치기 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 1단계(편집과 커밋)를 만들면서 알고도 미뤄 둔 문제를 고친다.

**Architecture:** 작업 네 개가 서로 다른 파일을 맡아 동시에 진행하고, 작업마다 다른 사람이 검토한 뒤 합친다. 가장 큰 것은 작업 1이다. 브랜치에 올리기 직전에 그 커밋을 폰에 적어 두고, 답을 받지 못했으면 나중에 깃허브와 맞춰 본다.

**Tech Stack:** 1단계와 같다. 앱에 새 패키지를 넣지 않는다.

**Spec:** `docs/superpowers/specs/2026-12-30-phone-ide-design.md`, `docs/superpowers/2026-12-31-phone-ide-decisions.md`(특히 "알고도 미뤄 둔 작은 문제")

## Global Constraints

`docs/superpowers/plans/2026-12-30-phone-ide-edit-commit.md`의 Global Constraints가 그대로 적용된다. 이번에 특히 지킬 것:

- 친 글자를 잃지 않는다. 폰에 쓰는 일과 깃허브에 올리는 요청은 `write()`(`src/store/db.ts`)를 지나고, 초안과 작업 공간은 `DraftSession`의 줄에서만 쓴다.
- 초안은, 폰에 적힌 그 브랜치의 커밋이 그 초안의 기준일 때만 그 브랜치에 저장한다.
- 같은 변경을 두 번 커밋하지 않고, 남의 변경을 덮어쓰지 않는다(`force: false`).
- 토큰은 `https://api.github.com`으로 가는 요청의 헤더에만 있다. 테스트와 연습 화면은 `dev/fakeGitHub.ts`만 쓰고 진짜 깃허브는 부르지 않는다.
- 화면 글은 해요체 한국어다. 360px에서 옆으로 스크롤되지 않고, 버튼은 44px 이상이다.
- 미리보기, 자바 실행, 파일 삭제와 이름 바꾸기는 이번에도 하지 않는다. 빈 버튼도 두지 않는다.
- 작업이 맡은 파일만 고친다. 다른 작업의 파일이 필요하면 보고서에 적는다.

## Review Focus

1. 답을 받지 못한 커밋이 올라간 뒤 다른 사람이 그 위에 또 올렸다: 올라간 것으로 보고 정리한다.
2. 답을 받지 못한 뒤 글을 더 고치거나 손으로 되돌렸다: 더 고친 글은 남고, 되돌린 파일에 거꾸로 된 변경이 생기지 않는다.
3. 버전 1 저장소에 초안이 있는 채로 새 버전을 연다: 초안과 토큰이 그대로다.
4. 오래 쉬었다 돌아왔는데 커밋 안 한 글이 있거나 커밋 중이다: 앱이 저절로 다시 열리지 않는다.
5. 앱이 그리다가 죽는 파일이 열려 있었다: 다시 열어도 같은 파일에서 또 죽지 않는다.

---

### Task 1: 답을 받지 못한 커밋 이어서 정리하기

**Files:**
- Modify: `src/store/db.ts`, `src/store/session.ts`, `src/github/commit.ts`, `src/screens/useCommit.ts`, `src/screens/Changes.tsx`, `dev/fakeGitHub.ts`, 그리고 몇 줄씩만 `src/screens/Workspace.tsx`(정한 것 7), `src/screens/RepoPicker.tsx`(정한 것 10)
- Test: 각 파일의 테스트, `src/screens/Changes.commit.test.tsx`, `src/screens/Changes.failure.test.tsx`, `src/screens/Changes.result.test.tsx`, `src/OnlyTab.test.tsx`

**Interfaces:**

```ts
// src/store/db.ts. 저장소는 버전 2가 되고 'sent'가 늘어난다. 키는 [repo, 초안이 있는 브랜치]
/** 브랜치에 올리기 직전에 적어 두는 커밋. 답을 받지 못했으면 다음에 깃허브와 맞춰 본다 */
export type SentCommit = { drafts: Draft[]; next: SavedWorkspace; message: string; isNew: boolean }
/** 깃허브에 없는 브랜치의 작업 공간을 지운다. 초안이나 기록이 있거나 마지막에 연 것은 남긴다 */
forgetBranches(repo: string, onGitHub: string[]): Promise<void>

// src/github/commit.ts
// 커밋을 만든 뒤, 브랜치를 만들거나 옮기는 마지막 요청 바로 앞에서 beforeRef를 기다린다
commitDrafts(gh, ws, drafts, message, target, beforeRef?: (next: SavedWorkspace) => Promise<void>): Promise<SavedWorkspace>
/** 그 커밋이 브랜치에 들어 있는지. 그 위에 남이 더 올렸어도 true다 */
isOnBranch(gh: GitHub, repo: string, branch: string, sha: string): Promise<boolean>

// src/store/session.ts. 모두 줄에서 한다
remember(sent: SentCommit): Promise<void>
sent(): Promise<SentCommit | null>
forget(): Promise<void>
```

`isOnBranch`: `GET /repos/{repo}/git/ref/{refPath}`가 404면 false, sha가 같으면 true, 다르면 `GET /repos/{repo}/compare/{sha}...{head}?per_page=1`의 `status`가 `ahead`나 `identical`일 때 true. 이 요청의 404도 false다.

**정한 것:**

1. 마지막 요청 바로 앞에서 적는다. 저장 공간이 가득 차서 적지 못하면 적지 않고 올린다. 코드를 폰 밖으로 꺼낼 길을 막으면 안 된다. 멈춘 탭은 `write()`가 막으므로 요청도 가지 않는다.
2. 정리가 끝나면 `settleCommit`이 같은 트랜잭션에서 기록을 지운다. 마지막 요청을 깃허브가 4xx로 거절했을 때도 지운다. 네트워크 오류와 5xx면 남긴다.
3. 작업 공간을 열었을 때 기록이 있으면 뒤에서 확인한다. 들어 있으면 보통 때처럼 정리하고 `커밋 결과`와 `PR 만들기`를 보여준다. 들어 있지 않거나 확인하지 못했으면(오프라인, 만료된 토큰) 아무 말도 하지 않고 기록을 남긴다. 확인하는 동안은 커밋, 되돌리기, 레포 바꾸기를 잠그되 버튼에 `올리는 중`이라고 하지 않는다. 변경 화면에는 `지난 커밋이 올라갔는지 확인하는 중이에요`라고 보인다.
4. `커밋하기`와 `다시 시도`는 기록이 있으면 그것부터 확인한다. 들어 있으면 정리하고 그 결과를 보여준 다음 끝낸다. 새로 올리지 않는다. 들어 있지 않으면 새로 커밋한다. 확인하지 못했으면 지금처럼 `인터넷이 끊겨 커밋됐는지 확인하지 못했어요…`이고 아무것도 보내지 않는다.
5. 새 커밋이 "이미 있는 브랜치"나 "그사이 바뀜"으로 거절됐고 앞선 기록이 있었으면, 앞선 것을 한 번 더 확인한다. 그새 올라갔을 수 있다.
6. 적던 메시지는 보낸 메시지와 같을 때만 지운다.
7. 나중에 찾은 기록을 정리할 때, 그사이 손으로 되돌린 파일에는 거꾸로 된 변경을 만들지 않는다. 깃허브에서 커밋을 확인하고 폰의 변경을 손으로 지운 사람이, 다음 커밋으로 자기 일을 되돌리게 된다. 그 파일이 편집기에 열려 있었으면 옛 내용을 계속 보여주지 않는다(파일을 닫고 목록을 연다). 그 틈에 친 글은 저장된다. 지금 하고 있는 커밋을 정리할 때는 지금과 같다.
8. `unconfirmed`와 `MAYBE_LANDED`는 쓸 곳이 없어지면 지운다.
9. PR을 만들 권한이 없으면(404, 또는 403이고 문구가 `Resource not accessible by personal access token`) `토큰에 PR을 만들 권한이 없어요. 토큰의 Pull requests 권한을 Read and write로 바꾼 뒤 다시 시도해 주세요`라고 알린다. 다시 시도할 수 있고, 화면을 닫으면 `커밋 결과`는 남지 않는다. 다른 403(요청이 너무 많음)은 지금과 같다.
10. 깃허브에서 지워진 브랜치의 파일 목록은 폰에서도 지운다. 레포를 골라 브랜치 목록을 받았을 때 `forgetBranches(repo, onGitHub)`를 부르고, 실패해도 알리지 않는다. 초안이나 기록이 남은 브랜치와 마지막에 연 브랜치는 한 트랜잭션에서 확인하고 남긴다.

- [x] **Step 1:** 실패하는 테스트를 쓴다. `dev/fakeGitHub.ts`에는 "반영은 됐는데 답만 잃는" 실패와, `git/ref`와 `compare`를 읽는 요청이 필요하다. 확인할 것:
  - 버전 1 저장소에 있던 토큰, 작업 공간, 초안이 버전 2에서도 그대로다.
  - 답만 잃은 커밋은 `다시 시도`하면 정리된다. 깃허브의 커밋도 브랜치도 하나다. 새 브랜치와 지금 브랜치 둘 다.
  - 같은 상황에서 앱을 껐다 켜면 누르지 않아도 정리되고 `커밋 결과`가 나온다.
  - 올라가지 않았으면 새로 커밋한다. 남이 그 위에 더 올렸으면 올라간 것으로 본다. 남이 다른 커밋을 올렸을 뿐이면 아니다.
  - 그 뒤에 더 고친 글은 새 브랜치의 변경으로 남는다. 손으로 되돌린 파일은 변경으로 돌아오지 않는다. 다르게 적은 메시지는 남는다.
  - 깃허브가 거절하면 기록이 없다. 기록을 적지 못해도 커밋은 된다.
  - 올리는 도중 다른 탭이 이어받아도, 새 탭에서 같은 변경이 두 번 커밋되지 않는다.
  - 이름에 `/`가 있는 지금 브랜치로 커밋하면 `PATCH …/git/refs/heads/phone/x`로 간다.
  - 정한 것 9의 두 경우.
  - 손으로 되돌린 파일이 편집기에 열려 있을 때(정한 것 7).
  - 정한 것 10: 남겨야 하는 세 경우와 지우는 경우, 다른 레포는 그대로인 것.
- [x] **Step 2:** 실패하는 것을 본 다음 구현한다. 커밋 단위는 저장소, 깃허브, 화면 순서로 나눈다.
- [x] **Step 3:** 전체 테스트와 `npm run build`가 통과한다.

### Task 2: 말없이 지나가던 화면들

**Files:**
- Modify: `src/screens/Workspace.tsx`, `src/screens/RepoPicker.tsx`, `src/App.tsx`, `src/screens/useBackToClose.ts`, `src/UpdateNotice.tsx`, `src/main.tsx`, `dev/demo.tsx`
- Create: `src/CrashScreen.tsx`, `src/screens/useAfterBreak.ts`
- Test: 각 파일의 테스트

`src/styles.css`는 고치지 않는다(작업 4가 나눈다). 있는 클래스를 쓰고, 꼭 필요한 새 스타일은 그 화면의 새 CSS 파일에 둔다. `useCommit.ts`, `Changes.tsx`, `src/store/`도 고치지 않는다(작업 1).

**Interfaces:**

```tsx
// src/CrashScreen.tsx
/** 그리다가 오류가 나면 빈 화면 대신 알림을 보여준다 */
export class CrashScreen extends Component<{ children: ReactNode }, …>
// src/screens/useAfterBreak.ts
/** 30분 넘게 가려져 있다가 돌아왔을 때 onReturn을 부른다 */
export function useAfterBreak(onReturn: () => void): void
```

**정한 것:**

1. **되돌리기 실패:** 변경 화면이 닫힌 뒤에 되돌리기가 실패하면 작업 공간 위에 `A.java를 되돌리지 못했어요. 고친 내용은 그대로 있어요`와 `다시 시도`가 나온다. 변경 화면을 열거나 다음 되돌리기가 되면 사라진다. 변경 화면이 열려 있을 때는 지금과 같다.
2. **로그아웃 중 뒤로 가기:** 로그아웃하는 동안에도 뒤로 가기는 화면을 닫는다. 로그아웃은 그대로 끝나고 연결 화면이 나온다. 그 뒤에 다시 연결하면 레포 목록이 나와야 한다(`logout`이 `place`도 정한다. 그러지 않으면 빈 화면이다).
3. **화면 세 개:** 두 화면이 열려 있고, 뒤로 가기를 누른 몇 밀리초 안에 위 화면이 닫히고 다른 화면이 열려도 아래 화면은 닫히지 않는다. 먼저 진짜 브라우저의 순서(누름, 앱의 변화, 늦게 오는 `popstate`)로 재현하는 테스트를 쓴다. 재현되지 않으면 코드를 고치지 않고 근거를 적는다.
4. **그리다가 난 오류:** `CrashScreen`이 `App`을 감싼다. `화면을 그리다가 문제가 생겼어요. 저장한 코드는 폰에 남아 있어요`와 `다시 열기`(새로고침)가 나온다. 마지막에 열었던 파일의 기억을 지워서, 다시 열면 그 파일이 아니라 목록이 나온다. 죽기 직전까지 친 글은 저장된다.
5. **새로고침 대기:** 새 버전 안내의 `새로고침`을 누르면 끝날 때까지 `하던 일을 마치면 새로고침할게요`라고 하고 버튼을 잠근다. 실패하면 지금의 안내로 돌아간다.
6. **오래 켜 둔 앱:** 30분 넘게 가려져 있다가 돌아왔고 잃을 것이 없으면, 브랜치의 지금 커밋을 `gh.loadTree`로 읽는다. 연 커밋과 다를 때만 `saveEverything()` 다음에 `location.reload()`한다. 같으면 아무 일도 하지 않아, 보던 자리를 잃지 않는다. 커밋 안 한 변경, 하고 있는 커밋이나 PR, 아직 보지 않은 결과, 만들지 않은 PR이 있거나 연결 화면이나 레포 화면이 떠 있으면 하지 않는다. 읽거나 저장하는 사이에 그런 것이 생겨도 하지 않는다. 읽지 못했거나 저장하지 못했으면 아무 말 없이 그만둔다. 사라져도 되는 것은 목록에 적던 검색어와 새 파일 경로뿐이다.

- [x] **Step 1:** 항목마다 실패하는 테스트를 먼저 쓰고 고친다. 커밋은 항목마다 하나다.
- [x] **Step 2:** 전체 테스트와 `npm run build`가 통과한다. 4와 5는 연습 화면에서 360x740, 밝은 화면과 어두운 화면으로 본다.

### Task 3: 줄바꿈이 섞인 파일

**Files:**
- Modify: `src/editor/trailingCR.ts`, 필요하면 `src/editor/Editor.tsx`
- Test: `src/editor/`의 테스트

줄바꿈이 섞인 파일은 `\n`으로만 줄을 나누므로 CRLF 줄 끝에 보이지 않는 `\r`이 남는다. 사용자는 그 글자가 있는 줄 모른다.

**정한 것:**

1. 선택의 양 끝도 커서처럼 `\r` 앞에 선다. `\r`과 `\n` 사이에는 아무것도 서지 않는다.
2. 그래서 줄 끝까지 고르고 복사해 붙여도 빈 줄이 늘지 않고, 줄 끝까지 고르고 글을 쳐도 그 줄은 CRLF로 남는다. 줄 끝까지 지우기도 `\r`을 남긴다.
3. 보이는 줄 끝에서 앞으로 지우기(Delete, `deleteContentForward`)를 한 번 누르면 다음 줄과 합쳐진다. `\r\n`을 함께 지운다.
4. 여러 줄을 골라 복사하거나 지우면 줄마다의 `\r\n`은 온전하다. 되돌리기(undo)와 다시 하기도 맞는다.
5. 섞이지 않은 파일의 동작은 하나도 달라지지 않는다.

- [x] **Step 1:** 실패하는 테스트를 쓴다. 위의 경우와 함께, 무작위 편집 뒤에 `\r`이 `\n` 바로 앞이나 원래 있던 자리 말고는 없다는 테스트를 하나 둔다(1분 안에 끝나게).
- [x] **Step 2:** 구현하고, 전체 테스트와 `npm run build`가 통과한다. 헤드리스 Edge에서 진짜 복사와 붙여넣기로 한 번 확인한다.

### Task 4: 테스트, 빌드 패키지, 스타일 파일

**Files:**
- Modify: `src/lib/text.test.ts`, `src/github/client.test.ts`, `src/useOnlyTab.test.tsx`, `package.json`, `package-lock.json`, `src/styles.css`, 스타일을 불러오는 곳
- Create: 나눈 CSS 파일들

**정한 것:**

1. **테스트:** `encodeBase64Text('한')`은 `'7ZWc'`다. `detectEol('\na\r\n')`은 `'\n'`이다. POST와 PATCH의 422는 `ApiError`에 상태와 깃허브의 문구를 그대로 담는다. 2xx인데 JSON이 아니면 `ApiError`다.
2. **가짜 잠금:** `useOnlyTab.test.tsx`의 가짜 잠금은 이미 준 잠금을 abort로 거두지 않는다. 진짜 브라우저와 같게 한다. 앱 코드는 고치지 않는다. 그래서 실패하는 테스트가 있으면 보고한다.
3. **`npm audit`:** `package.json`의 `overrides`로 `workbox-build`가 쓰는 `glob`과 `minimatch`를 고친 버전으로 올린다. 경고가 0이 되고, `engines`의 Node 범위를 지키고, 빌드 결과(`dist/`의 파일과 `sw.js`의 목록)가 전과 같아야 한다. `vite-plugin-pwa`를 내리지 않는다.
4. **스타일:** `src/styles.css`를 화면과 부분별 파일로 나누고, `styles.css`에는 순서대로 불러오는 줄만 남긴다. 규칙의 순서와 내용은 그대로다. 빌드한 CSS 파일이 나누기 전과 바이트까지 같아야 한다.

- [x] **Step 1:** 1과 2를 하고 커밋한다.
- [x] **Step 2:** 3을 하고, 빌드 결과를 전후로 비교하고 커밋한다.
- [x] **Step 3:** 4를 하고, 빌드한 CSS를 전후로 비교하고 커밋한다.
- [x] **Step 4:** 전체 테스트와 `npm run build`가 통과한다.

### Task 5: 합치기와 확인

- [x] **Step 1:** 검토가 끝난 순서대로 `feat/edit-commit`에 합친다. 전체 테스트와 빌드를 돌린다.
- [x] **Step 2:** 합친 것에서 작업 사이의 틈을 확인한다. 다시 열기와 답을 받지 못한 커밋, 되돌리기 실패 알림과 확인 중인 커밋, 오류 화면과 잠금.
- [x] **Step 3:** 연습 화면에서 눌러본다.
- [x] **Step 4:** `docs/superpowers/2026-12-31-phone-ide-decisions.md`와 README를 고친 것에 맞춘다.

## 만들면서 바뀐 것

위의 "정한 것"과 다르게 한 것이다. 까닭은 [정한 것 문서](../2026-12-31-phone-ide-decisions.md)에 있다.

- **작업 1:** 답을 받지 못한 커밋은 마지막 하나가 아니라 모두 적는다(`remember(commits)`, `sent()`는 목록). 그 브랜치로 옮기면 글이 덮이거나 올라간 변경이 되돌려지는 때에는 옮기지 않고 정리한다. 정리한 뒤에 남은 변경이 있으면 아직 커밋하지 않았다고 알리고, 다음 커밋에 쓰려고 적은 브랜치 이름은 남긴다. 앱을 다시 켜면, 보낸 파일의 변경이 아직 폰에 있을 때만 그때 고른 브랜치가 골라져 있다.
- **작업 2의 1:** 알림에 `다시 시도`를 두지 않는다. 문구는 `A.java 파일을 되돌리지 못했어요. 고친 내용은 그대로 있어요. 변경 화면에서 다시 되돌려 주세요`다.
- **작업 2의 6:** 브랜치가 지워졌어도(404) 다시 연다. 변경 화면이 열려 있으면 다시 열지 않는다.
