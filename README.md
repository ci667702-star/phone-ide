# 폰 IDE

폰에서 깃허브 레포의 파일을 고치고 새 브랜치에 커밋하는 웹 앱이에요. 서버는 없고, 브라우저가 깃허브 API를 직접 불러요. 홈 화면에 설치할 수 있어요.

## 토큰 만들기

[깃허브 토큰 만들기](https://github.com/settings/personal-access-tokens/new)에서 fine-grained 토큰을 만들어요.

- Repository access: 고칠 레포만 골라요.
- Permissions: Contents와 Pull requests를 Read and write로 바꿔요.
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
```

테스트는 `npm test`예요.

## 올리기

```
npm run build
```

`dist/` 안의 파일을 아무 정적 HTTPS 호스트에 올려요. 하위 폴더에 두어도 돼요. 폰 브라우저로 그 주소를 연 뒤 메뉴의 "홈 화면에 추가"를 누르면 설치돼요.

`npm run preview`로 올리기 전에 빌드 결과를 확인할 수 있어요.

새로 올리면 앱에 "새 버전이 있어요"가 뜨고, "새로고침"을 눌러야 바뀌어요.

## 알아 둘 것

- 커밋하지 않은 변경은 이 폰의 이 브라우저에만 있어요. 사이트 데이터를 지우면 함께 사라져요.
- 바이너리 파일과 1MB가 넘는 파일은 편집할 수 없어요.
- 파일 삭제와 이름 바꾸기는 아직 안 돼요.
