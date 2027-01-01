import { screen, waitFor } from '@testing-library/react'
import { ApiError, AuthError, NetworkError, type FileResult } from '../github/client'
import { listDrafts } from '../store/db'
import {
  A,
  alerts,
  B,
  busyRows,
  deferred,
  type Deferred,
  editorWith,
  expectSaved,
  files,
  gh,
  leavePage,
  listIsOpen,
  openApp,
  openFile,
  pressBack,
  settle,
  tap,
  tapOnceDrawn,
  type,
  unsynced,
  usedPhone,
} from '../test-app'

describe('파일 열기', () => {
  test.each([
    ['편집할 수 없는 파일이에요', new Uint8Array([0, 1])],
    ['1MB가 넘어 열 수 없어요', 'x'.repeat(1_048_577)],
  ])('%s', async (text, content) => {
    gh.moveBranch('me/apco', 'main', { ...files, 'a.bin': content })
    await usedPhone()
    openApp()
    await tap('a.bin')
    await screen.findByText(text)
    // 다시 해도 같으니 다시 시도 버튼이 없다. 목록에서 다른 파일을 고르면 된다
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull()
    await openFile(A, 'class A {}\n')
    await tap('파일 목록')
    expect(alerts()).toEqual([])
  })

  test.each([
    [new ApiError(403, '비밀'), '깃허브 요청에 실패했어요 (403). 토큰이 이 레포를 허용하는지 확인해 주세요'],
    [new ApiError(500, '비밀'), '깃허브 요청에 실패했어요 (500)'],
    [new NetworkError('비밀'), '인터넷에 연결할 수 없어요'],
    [new Error('비밀'), '문제가 생겼어요'],
  ])('읽지 못하면 열려 있던 파일을 그대로 두고, 다시 시도하면 연다 (%#)', async (error, text) => {
    await usedPhone()
    openApp()
    const view = await openFile(A, 'class A {}\n')
    await tap('파일 목록')
    gh.failWith(error)
    await tap(/B\.java/)
    await screen.findByText(text)
    expect(await editorWith('class A {}\n')).toBe(view)

    gh.failWith(null)
    await tap('다시 시도')
    await editorWith('class B {}\n')
    expect(alerts()).toEqual([])
  })

  test('누른 파일은 답이 올 때까지 눌린 채다. 다른 줄을 누르면 표시가 옮겨 가고, 실패하면 풀린다', async () => {
    await usedPhone()
    openApp()
    const slow = deferred<FileResult>()
    const slower = deferred<FileResult>()
    vi.spyOn(gh, 'readFile').mockReturnValueOnce(slow.promise).mockReturnValueOnce(slower.promise)
    await tap(/A\.java/)
    expect(busyRows()).toEqual([expect.stringContaining('A.java')])
    await tap(/B\.java/)
    expect(busyRows()).toEqual([expect.stringContaining('B.java')])
    screen.getByText('불러오는 중이에요')
    slower.reject(new NetworkError())
    await screen.findByText('인터넷에 연결할 수 없어요')
    expect(busyRows()).toEqual([])
  })

  test('목록이 나타나자마자 눌러도 열린다', async () => {
    await usedPhone()
    tapOnceDrawn('A.java')
    openApp()
    await editorWith('class A {}\n')
  })

  test('나중에 누른 파일이 이긴다. 먼저 누른 파일은 늦게 와도 버린다', async () => {
    await usedPhone()
    openApp()
    const slow = deferred<FileResult>()
    vi.spyOn(gh, 'readFile').mockReturnValueOnce(slow.promise)
    await tap(/A\.java/)
    await screen.findByText('불러오는 중이에요')
    const view = await openFile(B, 'class B {}\n')
    type(view, '// B')
    slow.resolve({ kind: 'text', text: 'class A {}\n' })
    await settle()
    expect(await editorWith('class B {}\n// B')).toBe(view)
    expect(screen.getByRole('heading', { name: 'B.java' })).toBeTruthy()
  })

  test.each([
    ['토큰이 만료됐어도', (slow: Deferred<FileResult>) => slow.reject(new AuthError())],
    ['편집할 수 없어도', (slow: Deferred<FileResult>) => slow.resolve({ kind: 'binary' })],
  ])('먼저 누른 파일이 늦게 와서 %s 알리지 않는다', async (_, finish) => {
    await usedPhone()
    openApp()
    const slow = deferred<FileResult>()
    vi.spyOn(gh, 'readFile').mockReturnValueOnce(slow.promise)
    await tap(/A\.java/)
    await openFile(B, 'class B {}\n')
    finish(slow)
    await settle()
    expect(screen.queryByRole('heading', { name: '깃허브에 연결' })).toBeNull()
    expect(alerts()).toEqual([])
    expect(listIsOpen()).toBe(false)
  })

  test('편집으로 돌아가면 여는 중이던 파일은 열지 않는다', async () => {
    await usedPhone()
    openApp()
    const view = await openFile(A, 'class A {}\n')
    const slow = deferred<FileResult>()
    vi.spyOn(gh, 'readFile').mockReturnValueOnce(slow.promise)
    await tap('파일 목록')
    await tap(/B\.java/)
    await tap('편집으로 돌아가기')
    expect(screen.queryByText('불러오는 중이에요')).toBeNull()
    slow.resolve({ kind: 'text', text: 'class B {}\n' })
    await settle()
    expect(await editorWith('class A {}\n')).toBe(view)
    expect(listIsOpen()).toBe(false)
  })

  test('위 화면으로 가도 여는 중이던 파일은 열지 않는다', async () => {
    await usedPhone()
    openApp()
    const view = await openFile(A, 'class A {}\n')
    const slow = deferred<FileResult>()
    vi.spyOn(gh, 'readFile').mockReturnValueOnce(slow.promise)
    await tap('파일 목록')
    await tap(/B\.java/)
    await pressBack()
    await screen.findByRole('button', { name: 'dev' })
    slow.resolve({ kind: 'text', text: 'class B {}\n' })
    await settle()
    expect(screen.getByRole('button', { name: 'dev' })).toBeTruthy()
    await tap('편집으로 돌아가기')
    expect(await editorWith('class A {}\n')).toBe(view)
  })

  test('이미 열린 파일을 누르면 목록만 닫는다. 인터넷이 없어도 된다', async () => {
    await usedPhone()
    openApp()
    const view = await openFile(A, 'class A {}\n')
    gh.failWith(new NetworkError())
    await tap('파일 목록')
    await tap(/A\.java/)
    expect(listIsOpen()).toBe(false)
    expect(await editorWith('class A {}\n')).toBe(view)
  })

  test('다른 파일을 여는 동안 친 글자까지 저장한 다음 바꾼다', async () => {
    await usedPhone()
    openApp()
    const view = await openFile(A, 'class A {}\n')
    const slow = deferred<FileResult>()
    vi.spyOn(gh, 'readFile').mockReturnValueOnce(slow.promise)
    await tap('파일 목록')
    await tap(/B\.java/)
    type(view, '// 늦게 친 글자')
    slow.resolve({ kind: 'text', text: 'class B {}\n' })
    await editorWith('class B {}\n')
    await expectSaved('class A {}\n// 늦게 친 글자')
    await openFile(A, 'class A {}\n// 늦게 친 글자')
  })

  test('실행 권한과 원래 내용을 초안에 남긴다', async () => {
    await usedPhone()
    openApp()
    type(await openFile('gradlew', '#!/bin/sh\n'), 'exec java\n')
    leavePage()
    await unsynced()
    expect(await listDrafts('me/apco', 'main')).toMatchObject([
      {
        repo: 'me/apco',
        branch: 'main',
        path: 'gradlew',
        mode: '100755',
        baseText: '#!/bin/sh\n',
        text: '#!/bin/sh\nexec java\n',
      },
    ])
  })

  test('원래대로 되돌리면 ●가 사라진다. 다른 파일에 다녀와도 같다', async () => {
    await usedPhone()
    openApp()
    type(await openFile(A, 'class A {}\n'), '// 고침')
    await openFile(B, 'class B {}\n')
    const view = await openFile(A, 'class A {}\n// 고침')
    await unsynced()
    view.dispatch({ changes: { from: 11, to: view.state.doc.length } })
    leavePage()
    await waitFor(() => expect(screen.queryByRole('img', { name: '커밋 안 됨' })).toBeNull())
    await expectSaved()
  })
})
