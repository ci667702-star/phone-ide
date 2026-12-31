import { ApiError, AuthError, createGitHub, type Entry, NetworkError, refPath } from './client'

const API = 'https://api.github.com'
const TOKEN = 'github_pat_secret123'

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers })
}

/** 응답을 순서대로 돌려주고 호출을 기록하는 가짜 fetch */
function fakeFetch(...responses: Response[]) {
  const calls: { url: string; init: RequestInit; self: unknown }[] = []
  const fn = async function (this: unknown, url: unknown, init?: RequestInit) {
    calls.push({ url: String(url), init: init!, self: this })
    const res = responses.shift()
    if (!res) throw new Error('예상하지 못한 요청')
    return res
  } as typeof fetch
  return { fn, calls }
}

function repo(name: string, push = true) {
  return { full_name: `me/${name}`, default_branch: 'main', private: false, permissions: { push } }
}

function entry(size: number): Entry {
  return { path: 'a.txt', sha: 'b1', mode: '100644', size }
}

/** 던져진 오류를 돌려준다 */
async function caught(p: Promise<unknown>): Promise<Error> {
  return p.then(
    () => {
      throw new Error('오류가 나지 않았다')
    },
    (e: Error) => e,
  )
}

/** 메시지, 스택, 원인, 모든 속성을 문자열로 모은다 */
function dump(e: Error): string {
  const own = Object.getOwnPropertyNames(e).map((k) => String((e as unknown as Record<string, unknown>)[k]))
  return [String(e), ...own].join('\n')
}

test('모든 요청에 인증 헤더를 붙인다', async () => {
  const { fn, calls } = fakeFetch(json([]), json({}))
  const gh = createGitHub('t', fn)
  await gh.listRepos()
  await gh.request('POST', '/repos/me/a/git/refs', { ref: 'x' })
  expect(calls.map((c) => c.url)).toEqual([
    `${API}/user/repos?per_page=100&sort=pushed`,
    `${API}/repos/me/a/git/refs`,
  ])
  for (const { url, init, self } of calls) {
    const headers = new Headers(init.headers)
    expect(headers.get('Authorization')).toBe('Bearer t')
    expect(headers.get('Accept')).toBe('application/vnd.github+json')
    expect(init.cache).toBe('no-store')
    // 네이티브 fetch는 객체의 메서드로 부르면 Illegal invocation
    expect(self).toBeUndefined()
  }
  expect(calls[1].init.method).toBe('POST')
  expect(calls[1].init.body).toBe('{"ref":"x"}')
})

test('URL에 토큰을 넣지 않는다', async () => {
  const { fn, calls } = fakeFetch(json([]))
  await createGitHub(TOKEN, fn).listRepos()
  expect(calls[0].url).not.toContain(TOKEN)
})

test('다음 페이지까지 읽는다', async () => {
  const next = `${API}/user/repos?per_page=100&sort=pushed&page=2`
  const link = `<${next}>; rel="next", <${next}>; rel="last"`
  const { fn, calls } = fakeFetch(json([repo('a')], 200, { Link: link }), json([repo('b')]))
  const repos = await createGitHub('t', fn).listRepos()
  expect(repos).toEqual([
    { fullName: 'me/a', defaultBranch: 'main', private: false },
    { fullName: 'me/b', defaultBranch: 'main', private: false },
  ])
  expect(calls[1].url).toBe(next)
})

test('브랜치 목록도 다음 페이지까지 읽는다', async () => {
  const link = `<${API}/repositories/1/branches?per_page=100&page=2>; rel="next"`
  const { fn, calls } = fakeFetch(json([{ name: 'main' }], 200, { Link: link }), json([{ name: 'dev' }]))
  expect(await createGitHub('t', fn).listBranches('me/a')).toEqual(['main', 'dev'])
  expect(calls[0].url).toBe(`${API}/repos/me/a/branches?per_page=100`)
})

test('빈 레포의 브랜치 목록은 빈 배열', async () => {
  const { fn } = fakeFetch(json([]))
  expect(await createGitHub('t', fn).listBranches('me/a')).toEqual([])
})

test.each([
  'https://evil.example/user/repos?page=2',
  'https://api.github.com.evil.example/user/repos',
  'http://api.github.com/user/repos',
  'https://api.github.com:8443/user/repos',
])('다른 곳을 가리키는 다음 페이지는 요청하지 않는다: %s', async (next) => {
  const { fn, calls } = fakeFetch(json([], 200, { Link: `<${next}>; rel="next"` }))
  const e = await caught(createGitHub(TOKEN, fn).listRepos())
  expect(calls).toHaveLength(1)
  expect(dump(e)).not.toContain(TOKEN)
})

test('호스트를 바꾸는 경로는 요청하지 않는다', async () => {
  const { fn, calls } = fakeFetch()
  await caught(createGitHub(TOKEN, fn).request('GET', '@evil.example/x'))
  expect(calls).toHaveLength(0)
})

test('푸시 권한이 없는 레포는 뺀다', async () => {
  const { fn } = fakeFetch(json([repo('a', false), repo('b')]))
  const repos = await createGitHub('t', fn).listRepos()
  expect(repos.map((r) => r.fullName)).toEqual(['me/b'])
})

test('401은 AuthError', async () => {
  const { fn } = fakeFetch(json({ message: 'Bad credentials' }, 401))
  const e = await caught(createGitHub(TOKEN, fn).listRepos())
  expect(e).toBeInstanceOf(AuthError)
  expect(dump(e)).not.toContain(TOKEN)
})

test('403은 status 403인 ApiError이고 메시지는 깃허브 것 그대로', async () => {
  const { fn } = fakeFetch(json({ message: 'Reference already exists' }, 403))
  const e = await caught(createGitHub('t', fn).listRepos())
  expect(e).toBeInstanceOf(ApiError)
  expect((e as ApiError).status).toBe(403)
  expect(e.message).toBe('Reference already exists')
})

test.each(['POST', 'PATCH'])('%s의 422는 상태와 깃허브의 문구를 담은 ApiError', async (method) => {
  const { fn } = fakeFetch(json({ message: 'Update is not a fast forward' }, 422))
  const e = await caught(createGitHub('t', fn).request(method, '/repos/me/a/git/refs/heads/main', { sha: 's' }))
  expect(e).toBeInstanceOf(ApiError)
  expect((e as ApiError).status).toBe(422)
  expect(e.message).toBe('Update is not a fast forward')
})

test('2xx인데 JSON이 아니면 ApiError', async () => {
  const { fn } = fakeFetch(new Response('<html>로그인하세요</html>', { status: 200 }))
  const e = await caught(createGitHub('t', fn).listRepos())
  expect(e).toBeInstanceOf(ApiError)
  expect((e as ApiError).status).toBe(200)
  expect(e.message).toBe('깃허브 요청 실패 (200)')
})

test('JSON이 아닌 오류 본문도 status가 있는 ApiError', async () => {
  const { fn } = fakeFetch(new Response('<html>Bad Gateway</html>', { status: 502 }))
  const e = await caught(createGitHub('t', fn).listRepos())
  expect(e).toBeInstanceOf(ApiError)
  expect((e as ApiError).status).toBe(502)
  expect(e.message).toBe('깃허브 요청 실패 (502)')
})

test('fetch 거부는 NetworkError이고 토큰이 남지 않는다', async () => {
  const fn = (async () => {
    throw new TypeError(`Invalid header value: Bearer ${TOKEN}`)
  }) as typeof fetch
  const e = await caught(createGitHub(TOKEN, fn).listRepos())
  expect(e).toBeInstanceOf(NetworkError)
  expect(dump(e)).not.toContain(TOKEN)
})

test('본문을 받다가 끊기면 NetworkError', async () => {
  const body = new ReadableStream({ start: (c) => c.error(new TypeError('terminated')) })
  const { fn } = fakeFetch(new Response(body))
  expect(await caught(createGitHub('t', fn).listRepos())).toBeInstanceOf(NetworkError)
})

describe('요청 하나가 60초를 넘기면 그만두고 NetworkError', () => {
  // fetch는 그만두라는 신호를 받으면 기다리던 답도, 받던 본문도 실패로 끝낸다
  const noAnswer = (signal: AbortSignal) =>
    new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  const halfAnswer = async (signal: AbortSignal) =>
    new Response(new ReadableStream({ start: (c) => signal.addEventListener('abort', () => c.error(signal.reason)) }))

  test.each([
    ['답이 오지 않을 때', noAnswer],
    ['본문이 오다 멈췄을 때', halfAnswer],
  ])('%s', async (_, respond) => {
    const clocks: AbortController[] = []
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const clock = new AbortController()
      clocks.push(clock)
      return clock.signal
    })
    onTestFinished(() => timeout.mockRestore())
    // 첫 페이지는 잘 받고 둘째 페이지에서 멈춘다
    const { fn } = fakeFetch(json([], 200, { Link: `<${API}/user/repos?page=2>; rel="next"` }))
    const fetchFn = vi.fn(fn).mockImplementationOnce(fn).mockImplementationOnce((_url, init) => respond(init!.signal!))
    const failure = caught(createGitHub(TOKEN, fetchFn).listRepos())
    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalledTimes(2))
    expect(timeout.mock.calls).toEqual([[60_000], [60_000]])

    clocks[1].abort(new DOMException('시간이 다 됐다', 'TimeoutError'))
    expect(await failure).toBeInstanceOf(NetworkError)
  })
})

test('loadTree는 blob만 돌려주고 mode를 보존한다', async () => {
  const { fn, calls } = fakeFetch(
    json({ object: { sha: 'head1' } }),
    json({ tree: { sha: 'tree1' } }),
    json({
      truncated: true,
      tree: [
        { path: 'src', mode: '040000', type: 'tree', sha: 's1' },
        { path: 'gradlew', mode: '100755', type: 'blob', sha: 's2', size: 10 },
        { path: 'lib', mode: '160000', type: 'commit', sha: 's3' },
        { path: 'src/a.ts', mode: '100644', type: 'blob', sha: 's4', size: 0 },
      ],
    }),
  )
  expect(await createGitHub('t', fn).loadTree('me/a', 'feat/a#b')).toEqual({
    headSha: 'head1',
    treeSha: 'tree1',
    truncated: true,
    entries: [
      { path: 'gradlew', sha: 's2', mode: '100755', size: 10 },
      { path: 'src/a.ts', sha: 's4', mode: '100644', size: 0 },
    ],
    blocked: ['lib'],
  })
  expect(calls.map((c) => c.url)).toEqual([
    `${API}/repos/me/a/git/ref/heads/feat/a%23b`,
    `${API}/repos/me/a/git/commits/head1`,
    `${API}/repos/me/a/git/trees/tree1?recursive=1`,
  ])
})

test('심볼릭 링크(120000)는 목록에서 빼고 blocked에 담는다', async () => {
  const { fn } = fakeFetch(
    json({ object: { sha: 'h' } }),
    json({ tree: { sha: 't' } }),
    json({ truncated: false, tree: [{ path: 'link', mode: '120000', type: 'blob', sha: 's', size: 3 }] }),
  )
  const { entries, blocked } = await createGitHub('t', fn).loadTree('me/a', 'main')
  expect(entries).toEqual([])
  expect(blocked).toEqual(['link'])
})

test('1048577바이트 파일은 요청 없이 too-large', async () => {
  const { fn, calls } = fakeFetch()
  expect(await createGitHub('t', fn).readFile('me/a', entry(1048577))).toEqual({ kind: 'too-large' })
  expect(calls).toHaveLength(0)
})

test('1048576바이트는 읽는다', async () => {
  const { fn, calls } = fakeFetch(json({ content: 'aGVs\nbG8=\n' }))
  expect(await createGitHub('t', fn).readFile('me/a', entry(1048576))).toEqual({ kind: 'text', text: 'hello' })
  expect(calls[0].url).toBe(`${API}/repos/me/a/git/blobs/b1`)
})

test('텍스트가 아닌 파일은 binary', async () => {
  const { fn } = fakeFetch(json({ content: 'AAE=' }))
  expect(await createGitHub('t', fn).readFile('me/a', entry(2))).toEqual({ kind: 'binary' })
})

test("refPath('feat/a#b')는 'heads/feat/a%23b'", () => {
  expect(refPath('feat/a#b')).toBe('heads/feat/a%23b')
})
