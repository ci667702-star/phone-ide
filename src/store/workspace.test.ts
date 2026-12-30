import { createFakeGitHub, type FakeGitHub } from '../../dev/fakeGitHub'
import { ApiError, AuthError, NetworkError, type GitHub } from '../github/client'
import { getLastWorkspace, getWorkspace, putDraft, type Draft } from './db'
import { newPathError, openWorkspace } from './workspace'

const repo = { fullName: 'me/apco', defaultBranch: 'main' }
const draft: Draft = { repo: 'me/apco', branch: 'main', path: 'A.java', mode: '100644', baseText: 'a', text: 'b' }

describe('openWorkspace', () => {
  let gh: FakeGitHub
  beforeEach(() => {
    gh = createFakeGitHub({ 'me/apco': { main: { 'A.java': 'a' }, dev: { 'A.java': 'dev' } } })
  })

  const moveMain = () => gh.moveBranch('me/apco', 'main', { 'A.java': '남이 고침' })

  test('브랜치의 지금 커밋으로 열고 마지막 작업 공간으로 저장한다', async () => {
    const ws = await openWorkspace(gh, { fullName: 'me/apco', defaultBranch: 'dev' }, 'main')
    expect(ws).toEqual({
      repo: 'me/apco',
      branch: 'main',
      defaultBranch: 'dev',
      tree: await gh.loadTree('me/apco', 'main'),
    })
    expect(await getLastWorkspace()).toEqual(ws)
  })

  test('초안이 있으면 원격이 바뀌어도 처음 연 커밋을 고정한다', async () => {
    const first = await openWorkspace(gh, repo, 'main')
    await putDraft(draft)
    moveMain()
    expect(await openWorkspace(gh, repo, 'main')).toEqual(first)
  })

  test('초안이 있으면 인터넷이나 토큰 없이도 열린다', async () => {
    const first = await openWorkspace(gh, repo, 'main')
    await putDraft(draft)
    gh.failWith(new AuthError())
    expect(await openWorkspace(gh, repo, 'main')).toEqual(first)
  })

  test('초안이 없으면 바뀐 원격을 따라간다', async () => {
    const first = await openWorkspace(gh, repo, 'main')
    await putDraft({ ...draft, branch: 'dev' })
    moveMain()
    const second = await openWorkspace(gh, repo, 'main')
    expect(second.tree).toEqual(await gh.loadTree('me/apco', 'main'))
    expect(second.tree.headSha).not.toBe(first.tree.headSha)
    expect(await getWorkspace('me/apco', 'main')).toEqual(second)
  })

  test('초안 없이 인터넷이 끊기면 저장된 작업 공간을 열고, 그것이 마지막 작업 공간이 된다', async () => {
    const main = await openWorkspace(gh, repo, 'main')
    await openWorkspace(gh, repo, 'dev')
    gh.failWith(new NetworkError())
    expect(await openWorkspace(gh, repo, 'main')).toEqual(main)
    expect(await getLastWorkspace()).toEqual(main)
  })

  test('저장된 적 없는 브랜치는 인터넷이 끊기면 열 수 없다', async () => {
    await openWorkspace(gh, repo, 'main')
    const error = new NetworkError()
    gh.failWith(error)
    await expect(openWorkspace(gh, repo, 'dev')).rejects.toBe(error)
    expect((await getLastWorkspace())?.branch).toBe('main')
  })

  test.each([new AuthError(), new ApiError(404, 'Not Found'), new ApiError(500, 'x')])(
    '인터넷 문제가 아니면 저장된 작업 공간이 있어도 오류를 낸다 (%#)',
    async (error) => {
      await openWorkspace(gh, repo, 'main')
      gh.failWith(error)
      await expect(openWorkspace(gh, repo, 'main')).rejects.toBe(error)
    },
  )

  test('먼저 열던 것이 늦게 끝나도 마지막 작업 공간은 나중에 연 것이다', async () => {
    let finish!: () => void
    const slow: GitHub = {
      ...gh,
      loadTree: async (...args) => {
        await new Promise<void>((resolve) => (finish = resolve))
        return gh.loadTree(...args)
      },
    }
    const first = openWorkspace(slow, repo, 'main')
    await vi.waitUntil(() => finish)
    await openWorkspace(gh, repo, 'dev')
    finish()
    await first
    expect((await getLastWorkspace())?.branch).toBe('dev')
  })
})

describe('newPathError', () => {
  const existing = ['A.java', 'src/main/App.java', 'lib', '.gitignore']

  test.each([
    ['', '파일 경로를 입력해 주세요'],
    ['/a', '쓸 수 없는 경로예요'],
    ['a/', '쓸 수 없는 경로예요'],
    ['a//b', '쓸 수 없는 경로예요'],
    ['../a', '쓸 수 없는 경로예요'],
    ['a/..', '쓸 수 없는 경로예요'],
    ['a/./b', '쓸 수 없는 경로예요'],
    ['.', '쓸 수 없는 경로예요'],
    ['.git/x', '쓸 수 없는 경로예요'],
    ['.git', '쓸 수 없는 경로예요'],
    ['a/.GIT/x', '쓸 수 없는 경로예요'],
    ['a\\b', '쓸 수 없는 경로예요'],
    ['a /b', '쓸 수 없는 경로예요'],
    ['a/ b', '쓸 수 없는 경로예요'],
    ['a\u3000/b', '쓸 수 없는 경로예요'],
    ['a\tb', '쓸 수 없는 경로예요'],
    ['a\u007fb', '쓸 수 없는 경로예요'],
    ['A.java', '이미 있는 파일이에요'],
    ['lib', '이미 있는 파일이에요'],
    ['A.java/B', '같은 이름의 파일이나 폴더가 있어요'],
    ['lib/x/y', '같은 이름의 파일이나 폴더가 있어요'],
    ['src', '같은 이름의 파일이나 폴더가 있어요'],
    ['src/main', '같은 이름의 파일이나 폴더가 있어요'],
  ])('%j → %s', (path, message) => {
    expect(newPathError(path, existing)).toBe(message)
  })

  test.each([
    'src/B.java',
    'src/main/B.java',
    'src/mai',
    'A.jav',
    'lib2',
    '.github/workflows/ci.yml',
    'a/.gitkeep',
    'my file.txt',
    '한글.md',
    '...',
  ])('%j는 쓸 수 있다', (path) => {
    expect(newPathError(path, existing)).toBeNull()
  })
})
