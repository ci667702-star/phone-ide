# 폰 IDE

폰에서 깃허브 레포의 파일을 고쳐 새 브랜치나 지금 브랜치에 커밋하고 PR까지 만드는 웹 앱이에요. 서버는 없고, 브라우저가 깃허브 API를 직접 불러요. 홈 화면에 설치할 수 있어요.

## 토큰 만들기

[깃허브 토큰 만들기](https://github.com/settings/personal-access-tokens/new)에서 fine-grained 토큰을 만들어요.

- Repository access: 고칠 레포만 골라요.
- Permissions: Contents와 Pull requests를 Read and write로 바꿔요. `.github/workflows` 안의 파일도 고치려면 Workflows까지 바꿔요.
- Expiration: 짧게 잡아요.

만든 토큰은 앱의 연결 화면에 붙여넣어요. 토큰은 그 브라우저에만 저장돼요.

## 실행

Node 22.12 이상(22.x), 24.x, 26 이상이 필요해요.

```
npm install
npm run dev
```

토큰 없이 만져 보려면 `npm run dev`를 켠 채로 주소 뒤에 `/dev/demo.html`을 붙여 여세요. 가짜 깃허브를 쓰는 연습 화면이라 깃허브에는 아무것도 가지 않아요. 콘솔에서 실패를 흉내 낼 수 있어요.

```js
fakeGitHub.failWith(new fakeGitHubErrors.NetworkError())
fakeGitHub.failWith(null)
// 다음 커밋은 올라가지만 답은 받지 못해요
fakeGitHub.loseNextAnswer(new fakeGitHubErrors.NetworkError())
// 화면을 그리다가 오류가 나요
crashDrawing()
```

테스트는 `npm test`예요.

## 올리기

```
npm run build
```

`dist/` 안의 파일을 정적 HTTPS 호스트에 올려요. 하위 폴더에 두어도 돼요. 폰 브라우저로 그 주소를 연 뒤 메뉴의 "홈 화면에 추가"를 누르면 설치돼요.

다른 사람의 페이지와 도메인을 함께 쓰는 곳, 예를 들어 학교 서버의 폴더에는 올리지 마세요. 도메인이 같은 페이지는 서로의 저장소를 읽을 수 있고, 토큰과 커밋하지 않은 코드가 거기에 있어요. `이름.github.io`도 한 계정의 프로젝트 페이지가 모두 같은 도메인을 써요.

아이폰에서는 먼저 설치하고, 설치한 앱에서 연결하세요. 사파리와 설치한 앱은 저장소를 함께 쓰지 않아요.

`npx vite preview`로 올리기 전에 빌드 결과를 확인할 수 있어요. 윈도우에서 폴더 경로가 250자 가까이 길면 빌드가 실패하니, 짧은 경로에 두고 빌드하세요.

새로 올리면 다음에 앱을 켤 때 "새 버전이 있어요"가 뜨고, "새로고침"을 눌러야 바뀌어요.

## 알아 둘 것

- 커밋하지 않은 변경은 이 폰의 이 브라우저에만 있어요. 사이트 데이터를 지우면 함께 사라져요.
- 이 앱을 열지 않은 채 사파리를 쓴 날이 7일이 되면, 사파리가 사이트 데이터를 저절로 지워요.
- 바이너리 파일과 1MB가 넘는 파일은 편집할 수 없어요.
- 파일 삭제와 이름 바꾸기는 아직 안 돼요.
