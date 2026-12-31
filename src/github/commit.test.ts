import { ApiError, AuthError, NetworkError, type GitHub } from './client'
import type { Draft, SavedWorkspace } from '../store/db'
import {
  BranchExistsError,
  BranchRejectedError,
  ConflictError,
  commitDrafts,
  createPullRequest,
  isOnBranch,
  suggestBranch,
} from './commit'

type Call = { method: string; path: string; body: any }

// 요청을 기록하고, fail이 돌려준 오류는 던진다
function fakeGitHub(fail: (call: Call) => Error | undefined = () => undefined) {
  const calls: Call[] = []
  let blobs = 0
  let inFlight = 0
  let maxInFlight = 0
  const gh = {
    async request(method: string, path: string, body?: unknown) {
      const call = { method, path, body }
      calls.push(call)
      maxInFlight = Math.max(maxInFlight, ++inFlight)
      await Promise.resolve()
      inFlight--
      const error = fail(call)
      if (error) throw error
      if (path.endsWith('/git/blobs')) return { sha: `blob${++blobs}` }
      if (path.endsWith('/git/trees')) return { sha: 'newtree' }
      if (path.endsWith('/git/commits')) return { sha: 'newcommit' }
      if (path.endsWith('/pulls')) return { html_url: 'https://github.com/me/app/pull/1' }
      return {}
    },
  } as GitHub
  return { gh, calls, maxInFlight: () => maxInFlight }
}

const ws: SavedWorkspace = {
  repo: 'me/app',
  branch: 'main',
  defaultBranch: 'main',
  tree: {
    headSha: 'oldcommit',
    treeSha: 'oldtree',
    blocked: ['lib'],
    truncated: false,
    entries: [
      { path: 'README.md', sha: 'r', mode: '100644', size: 3 },
      { path: 'gradlew', sha: 'g', mode: '100755', size: 4 },
      { path: 'src/a.ts', sha: 'a', mode: '100644', size: 5 },
    ],
  },
}

function draft(path: string, text: string, rest: Partial<Draft> = {}): Draft {
  return { repo: 'me/app', branch: 'main', path, mode: '100644', baseText: 'old', text, ...rest }
}

const two = [draft('README.md', '안녕'), draft('gradlew', 'run', { mode: '100755' })]
const toNew = { kind: 'new', branch: 'phone/x' } as const
const toCurrent = { kind: 'current' } as const

const steps = (calls: Call[]) => calls.map((c) => `${c.method} ${c.path.replace('/repos/me/app', '')}`)

const failOn = (method: string, suffix: string, error: Error) => (c: Call) =>
  c.method === method && c.path.includes(suffix) ? error : undefined

describe('commitDrafts', () => {
  it('두 파일을 커밋 하나로 만든다', async () => {
    const { gh, calls, maxInFlight } = fakeGitHub()
    await commitDrafts(gh, ws, two, '고침', toNew)

    expect(steps(calls)).toEqual([
      'POST /git/blobs',
      'POST /git/blobs',
      'POST /git/trees',
      'POST /git/commits',
      'POST /git/refs',
    ])
    expect(maxInFlight()).toBe(1)
    expect(calls[0].body).toEqual({ content: '7JWI64WV', encoding: 'base64' })
    expect(calls[2].body).toEqual({
      base_tree: 'oldtree',
      tree: [
        { path: 'README.md', mode: '100644', type: 'blob', sha: 'blob1' },
        { path: 'gradlew', mode: '100755', type: 'blob', sha: 'blob2' },
      ],
    })
    expect(calls[3].body).toEqual({ message: '고침', tree: 'newtree', parents: ['oldcommit'] })
  })

  it('실행 권한을 유지한다', async () => {
    const { gh, calls } = fakeGitHub()
    await commitDrafts(gh, ws, [draft('gradlew', 'run', { mode: '100755' })], 'm', toNew)
    expect(calls[1].body.tree[0].mode).toBe('100755')
  })

  it('새 브랜치', async () => {
    const { gh, calls } = fakeGitHub()
    await commitDrafts(gh, ws, two, 'm', toNew)
    expect(calls.at(-1)).toEqual({
      method: 'POST',
      path: '/repos/me/app/git/refs',
      body: { ref: 'refs/heads/phone/x', sha: 'newcommit' },
    })
  })

  it('현재 브랜치', async () => {
    const { gh, calls } = fakeGitHub()
    const next = await commitDrafts(gh, ws, two, 'm', toCurrent)
    expect(calls.at(-1)).toEqual({
      method: 'PATCH',
      path: '/repos/me/app/git/refs/heads/main',
      body: { sha: 'newcommit', force: false },
    })
    expect(next.branch).toBe('main')
  })

  it('이름에 /가 있는 현재 브랜치도 그 이름 그대로 옮긴다', async () => {
    const { gh, calls } = fakeGitHub()
    await commitDrafts(gh, { ...ws, branch: 'phone/x' }, two, 'm', toCurrent)
    expect(steps(calls).at(-1)).toBe('PATCH /git/refs/heads/phone/x')
  })

  it.each([toNew, toCurrent])('마지막 요청 바로 앞에서, 돌려줄 작업 공간을 beforeRef에 주고 기다린다 ($kind)', async (target) => {
    const { gh, calls } = fakeGitHub()
    let told: SavedWorkspace | undefined
    const next = await commitDrafts(gh, ws, two, 'm', target, async (next) => {
      expect(steps(calls).at(-1)).toBe('POST /git/commits')
      await new Promise((resolve) => setTimeout(resolve))
      expect(calls).toHaveLength(4)
      told = next
    })
    expect(calls).toHaveLength(5)
    expect(told).toEqual(next)
  })

  it('커밋을 만들지 못했으면 beforeRef를 부르지 않는다', async () => {
    const { gh } = fakeGitHub(failOn('POST', '/git/commits', new NetworkError('네트워크')))
    const beforeRef = vi.fn(async () => {})
    await expect(commitDrafts(gh, ws, two, 'm', toNew, beforeRef)).rejects.toThrow('네트워크')
    expect(beforeRef).not.toHaveBeenCalled()
  })

  it('현재 브랜치가 앞서 나갔으면 ConflictError', async () => {
    const { gh } = fakeGitHub(failOn('PATCH', '/git/refs/', new ApiError(422, 'Update is not a fast forward')))
    const result = commitDrafts(gh, ws, two, 'm', toCurrent)
    await expect(result).rejects.toBeInstanceOf(ConflictError)
    await expect(result).rejects.toThrow('Update is not a fast forward')
  })

  it.each(['Reference does not exist', 'Changes must be made through a pull request.'])(
    '그 밖의 PATCH 422는 BranchRejectedError: %s',
    async (message) => {
      const { gh } = fakeGitHub(failOn('PATCH', '/git/refs/', new ApiError(422, message)))
      const result = commitDrafts(gh, ws, two, 'm', toCurrent)
      await expect(result).rejects.toBeInstanceOf(BranchRejectedError)
      await expect(result).rejects.toThrow(message)
    },
  )

  it('같은 이름의 브랜치가 있으면 BranchExistsError', async () => {
    const { gh } = fakeGitHub(failOn('POST', '/git/refs', new ApiError(422, 'Reference already exists')))
    await expect(commitDrafts(gh, ws, two, 'm', toNew)).rejects.toBeInstanceOf(BranchExistsError)
  })

  it('새 브랜치를 그 밖의 까닭으로 거절하면 BranchRejectedError', async () => {
    const { gh } = fakeGitHub(failOn('POST', '/git/refs', new ApiError(422, 'Reference name is not valid')))
    const result = commitDrafts(gh, ws, two, 'm', toNew)
    await expect(result).rejects.toBeInstanceOf(BranchRejectedError)
    await expect(result).rejects.toThrow('Reference name is not valid')
  })

  // 깃허브 문서에는 ref를 만들거나 옮기기를 거절하는 답으로 409도 나온다
  it('새 브랜치를 409로 거절해도 422일 때와 같다', async () => {
    const refusedWith = (message: string) =>
      commitDrafts(fakeGitHub(failOn('POST', '/git/refs', new ApiError(409, message))).gh, ws, two, 'm', toNew)
    await expect(refusedWith('Reference already exists')).rejects.toBeInstanceOf(BranchExistsError)
    await expect(refusedWith('Conflict')).rejects.toBeInstanceOf(BranchRejectedError)
  })

  it('지금 브랜치를 409로 거절해도 422일 때와 같다', async () => {
    const refusedWith = (message: string) =>
      commitDrafts(fakeGitHub(failOn('PATCH', '/git/refs/', new ApiError(409, message))).gh, ws, two, 'm', toCurrent)
    await expect(refusedWith('Update is not a fast forward')).rejects.toBeInstanceOf(ConflictError)
    await expect(refusedWith('Conflict')).rejects.toBeInstanceOf(BranchRejectedError)
  })

  it.each([
    ['POST', toNew, new ApiError(403, 'Reference already exists')],
    ['PATCH', toCurrent, new ApiError(403, 'Resource not accessible by personal access token')],
    ['PATCH', toCurrent, new NetworkError('네트워크')],
    ['POST', toNew, new AuthError('토큰')],
  ])('ref 단계의 다른 오류는 그대로 (%s, %#)', async (method, target, error) => {
    const { gh } = fakeGitHub(failOn(method, '/git/refs', error))
    await expect(commitDrafts(gh, ws, two, 'm', target)).rejects.toBe(error)
  })

  it.each([
    ['/git/blobs', 1],
    ['/git/trees', 3],
    ['/git/commits', 4],
  ])('%s에서 실패하면 그 뒤 요청은 없다', async (suffix, sent) => {
    // ref 단계가 아닌 422는 이름이 같아도 바꾸지 않는다
    const error = new ApiError(422, 'Update is not a fast forward')
    const { gh, calls } = fakeGitHub(failOn('POST', suffix, error))
    await expect(commitDrafts(gh, ws, two, 'm', toCurrent)).rejects.toBe(error)
    expect(calls).toHaveLength(sent)
  })

  it('새 파일은 100644로 들어가고 목록에 경로순으로 추가된다', async () => {
    const { gh, calls } = fakeGitHub()
    const added = [draft('src/b.ts', 'b', { baseText: null }), draft('Z.md', 'z', { baseText: null })]
    const next = await commitDrafts(gh, ws, added, 'm', toNew)

    expect(calls[2].body.tree.map((e: { mode: string }) => e.mode)).toEqual(['100644', '100644'])
    expect(next.tree.entries.map((e) => e.path)).toEqual(['README.md', 'Z.md', 'gradlew', 'src/a.ts', 'src/b.ts'])
  })

  it('잘린 트리에 없던 기존 파일도 목록에 한 번 넣는다', async () => {
    const { gh } = fakeGitHub()
    const truncated = { ...ws, tree: { ...ws.tree, truncated: true } }
    const next = await commitDrafts(gh, truncated, [draft('lib/deep.ts', 'x', { mode: '100755' })], 'm', toNew)

    expect(next.tree.truncated).toBe(true)
    expect(next.tree.entries.map((e) => e.path)).toEqual(['README.md', 'gradlew', 'lib/deep.ts', 'src/a.ts'])
    expect(next.tree.entries[2]).toEqual({ path: 'lib/deep.ts', sha: 'blob1', mode: '100755', size: 1 })
  })

  it('결과 작업 공간', async () => {
    const { gh } = fakeGitHub()
    const before = structuredClone({ ws, two })
    const next = await commitDrafts(gh, ws, two, 'm', toNew)

    expect(next).toEqual({
      repo: 'me/app',
      branch: 'phone/x',
      defaultBranch: 'main',
      base: 'main',
      tree: {
        headSha: 'newcommit',
        treeSha: 'newtree',
        blocked: ['lib'],
        truncated: false,
        entries: [
          { path: 'README.md', sha: 'blob1', mode: '100644', size: 6 },
          { path: 'gradlew', sha: 'blob2', mode: '100755', size: 3 },
          { path: 'src/a.ts', sha: 'a', mode: '100644', size: 5 },
        ],
      },
    })
    expect({ ws, two }).toEqual(before)
  })

  it.each([
    ['새 브랜치는 어느 브랜치에서 갈라져 나왔는지 기억한다', { branch: 'dev' }, toNew, 'dev'],
    ['앱이 만든 브랜치에서 또 만들면 그 브랜치의 것을 이어받는다', { branch: 'phone/a', base: 'dev' }, toNew, 'dev'],
    ['지금 브랜치에 커밋하면 그대로다', { branch: 'phone/a', base: 'dev' }, toCurrent, 'dev'],
    ['모르던 브랜치는 지금 브랜치에 커밋해도 모른다', { branch: 'dev' }, toCurrent, undefined],
  ])('%s', async (_, from, target, base) => {
    const { gh } = fakeGitHub()
    expect((await commitDrafts(gh, { ...ws, ...from }, two, 'm', target)).base).toBe(base)
  })
})

describe('isOnBranch', () => {
  const REF = 'GET /repos/me/app/git/ref/heads/phone/x'
  const COMPARE = 'GET /repos/me/app/compare/mine...head?per_page=1'

  /** phone/x의 지금 커밋이 head다. 오류를 주면 그 요청이 실패한다. compared는 두 커밋을 비교한 답이다 */
  function check(head: string | Error, compared?: string | Error) {
    const paths: string[] = []
    const gh = {
      async request(method: string, path: string) {
        paths.push(`${method} ${path}`)
        const answer = path.includes('/git/ref/') ? head : compared
        if (answer instanceof Error) throw answer
        return path.includes('/git/ref/') ? { object: { sha: answer } } : { status: answer }
      },
    } as GitHub
    return { paths, result: isOnBranch(gh, 'me/app', 'phone/x', 'mine') }
  }

  it('브랜치의 지금 커밋이면 비교하지 않아도 안다', async () => {
    const { paths, result } = check('mine')
    expect(await result).toBe(true)
    expect(paths).toEqual([REF])
  })

  it('브랜치가 없으면 들어 있지 않다', async () => {
    const { paths, result } = check(new ApiError(404, 'Not Found'))
    expect(await result).toBe(false)
    expect(paths).toEqual([REF])
  })

  it.each([
    ['남이 그 위에 더 올렸으면', 'ahead', true],
    ['같은 커밋이면', 'identical', true],
    ['그 커밋보다 뒤처졌으면', 'behind', false],
    ['다른 커밋이 올라갔을 뿐이면', 'diverged', false],
    ['깃허브가 그 커밋을 모르면', new ApiError(404, 'Not Found'), false],
  ])('%s: %s', async (_, compared, expected) => {
    const { paths, result } = check('head', compared)
    expect(await result).toBe(expected)
    expect(paths).toEqual([REF, COMPARE])
  })

  // 없다고 하면 같은 변경을 또 올리게 된다
  it.each([new NetworkError('네트워크'), new AuthError('토큰'), new ApiError(500, ''), new ApiError(403, '')])(
    '확인하지 못했으면 없다고 하지 않는다 (%#)',
    async (error) => {
      await expect(check(error).result).rejects.toBe(error)
      await expect(check('head', error).result).rejects.toBe(error)
    },
  )
})

describe('createPullRequest', () => {
  const pr = { repo: 'me/app', head: 'phone/x', base: 'main', title: '제목' }

  it('PR을 만들고 주소를 돌려준다', async () => {
    const { gh, calls } = fakeGitHub()
    await expect(createPullRequest(gh, pr)).resolves.toBe('https://github.com/me/app/pull/1')
    expect(calls).toEqual([
      { method: 'POST', path: '/repos/me/app/pulls', body: { title: '제목', head: 'phone/x', base: 'main' } },
    ])
  })

  it('오류는 그대로 넘긴다', async () => {
    const error = new ApiError(422, 'Validation Failed')
    const { gh } = fakeGitHub(() => error)
    await expect(createPullRequest(gh, pr)).rejects.toBe(error)
  })
})

it('suggestBranch', () => {
  expect(suggestBranch(new Date(2026, 11, 30, 14, 5))).toBe('phone/20261230-1405')
  expect(suggestBranch(new Date(2027, 0, 2, 3, 4))).toBe('phone/20270102-0304')
})
