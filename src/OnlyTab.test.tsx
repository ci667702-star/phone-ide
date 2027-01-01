// 앱을 두 탭에서 연다. 탭마다 모듈을 새로 읽어 저장소 연결과 멈춤은 따로 갖고, 폰의 저장소와 잠금은 같이 쓴다
import { act, render, waitFor, within } from '@testing-library/react'
import { StrictMode, useRef } from 'react'
import type { RegisterSWOptions } from 'vite-plugin-pwa/types'
import {
  A,
  breakStorage,
  commitButton,
  committedTo,
  editedA,
  editorWith,
  files,
  fill,
  gh,
  hold,
  leavePage,
  message,
  newBranch,
  openChanges,
  sent,
  settle,
  type,
  usedPhone,
  user,
} from './screens/test-changes'
import { getLastWorkspace, listDrafts } from './store/db'

const STOPPED = '다른 탭에서 열어서 여기서는 멈췄어요'
const NOT_KEPT = '마지막에 쓴 글은 폰에 저장하지 못했어요'
const RESUME = '여기서 이어서 쓰기'
const NEW_VERSION = '새 버전이 있어요'

const sw = vi.hoisted(() => ({
  needRefresh: false,
  update: vi.fn(async () => {}),
  /** 탭마다 새 버전이 화면을 넘겨받았을 때 부르는 함수 */
  pages: new Map<object, () => void>(),
}))

vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: ({ onNeedReload }: RegisterSWOptions) => {
    sw.pages.set(useRef({}).current, onNeedReload!)
    return { needRefresh: [sw.needRefresh, () => {}], updateServiceWorker: sw.update }
  },
}))

// 진짜 탭은 히스토리를 따로 갖는다. 여기서는 창 하나를 같이 써서, 한 탭이 거둔 항목에 다른 탭의 화면이 닫힌다
vi.mock('./screens/useBackToClose', async (load) => ({
  ...(await load<typeof import('./screens/useBackToClose')>()),
  useBackToClose: (_open: boolean, onClose: () => void) => onClose,
}))

/** jsdom에는 navigator.locks가 없다. 잠금 하나를 온 차례대로 주고, 뺏긴 쪽에는 브라우저처럼 AbortError로 알린다 */
function createLocks() {
  type Request = { start(): Promise<void>; reject(error: unknown): void }
  let holder: Request | undefined
  let queue: Request[] = []

  function next() {
    if (!holder) void (holder = queue.shift())?.start()
  }

  return {
    request(_name: string, { signal, steal }: LockOptions, callback: () => unknown) {
      return new Promise((resolve, reject) => {
        const request: Request = {
          reject,
          async start() {
            // 청한 바로 그 자리에서 주지는 않는다
            await null
            resolve(await callback())
            if (holder !== request) return
            holder = undefined
            next()
          },
        }
        signal?.addEventListener('abort', () => {
          if (!queue.includes(request)) return
          queue = queue.filter((other) => other !== request)
          reject(signal.reason)
        })
        if (steal) {
          holder?.reject(new DOMException('뺏겼다', 'AbortError'))
          holder = undefined
          queue.unshift(request)
        } else {
          queue.push(request)
        }
        next()
      })
    },
  }
}

beforeEach(() => {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: createLocks() })
  sw.needRefresh = false
  sw.update.mockReset()
  sw.pages.clear()
})
afterEach(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'locks')
})

/** 새 탭에서 앱을 연다. main.tsx처럼 새 버전 안내와 함께 그린다 */
const openTab = () =>
  act(async () => {
    vi.resetModules()
    const { App } = await import('./App')
    const { UpdateNotice } = await import('./UpdateNotice')
    const { saveEverything } = await import('./editor/autosave')
    const { write } = await import('./store/db')
    const { container } = render(
      <StrictMode>
        <UpdateNotice beforeReload={saveEverything} />
        <App makeGitHub={() => gh} />
      </StrictMode>,
      { container: document.body.appendChild(document.createElement('div')) },
    )
    return { write, ...within(container) }
  })

type Tab = Awaited<ReturnType<typeof openTab>>

/** 앞선 탭이 비키지 않으면 새 탭이 1초 뒤에 뺏는다 */
const stopped = (tab: Tab) => tab.findByText(STOPPED, {}, { timeout: 3000 })

/** 다른 탭처럼 잠금을 쥔다. 돌려받은 함수를 부르면 놓는다 */
const holdLock = () =>
  new Promise<() => void>((held) => {
    void navigator.locks.request('phone-ide', {}, () => new Promise<void>((letGo) => held(letGo)))
  })

/** 더 나중에 연 탭처럼 비켜 달라고 한다 */
function askToStop() {
  const channel = new BroadcastChannel('phone-ide')
  onTestFinished(() => channel.close())
  // 같은 밀리초에 연 탭은 나중에 연 탭이 아니다
  channel.postMessage(Date.now() + 1)
}

function hidePage() {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  document.dispatchEvent(new Event('visibilitychange'))
}

/** 폰에 있는 마지막 작업 공간과 그 브랜치의 초안 */
const stored = () =>
  act(async () => {
    const { repo, branch, tree } = (await getLastWorkspace())!
    return { branch, headSha: tree.headSha, texts: (await listDrafts(repo, branch)).map(({ text }) => text) }
  })

test('앞선 탭이 비키기를 기다리는 동안 폰에서 아무것도 읽지 않는다', async () => {
  await usedPhone({ open: A })
  const letGo = await holdLock()
  const open = vi.spyOn(indexedDB, 'open')
  const getItem = vi.spyOn(Storage.prototype, 'getItem')
  const tab = await openTab()
  await settle()
  expect(tab.getByRole('status').textContent).toBe('여는 중이에요')
  expect(open).not.toHaveBeenCalled()
  expect(getItem).not.toHaveBeenCalled()

  letGo()
  await editorWith('class A {}\n')
})

test('마지막에 친 글은 나중에 연 탭에 있다. 앞선 탭은 멈췄다고 알리고, 앱을 없애지 않고 숨긴다', async () => {
  await usedPhone({ open: A })
  const old = await openTab()
  const view = await editorWith('class A {}\n')
  type(view, '// 방금 친 글')
  await openTab()
  await stopped(old)
  await editorWith('class A {}\n// 방금 친 글')
  expect(old.getByRole('main').textContent).toBe(STOPPED + RESUME)
  expect(view.dom.isConnected).toBe(true)
  expect(view.dom.closest<HTMLElement>('[inert]')?.hidden).toBe(true)
})

test('앞선 탭이 올리던 커밋이 곧 끝나면, 폰에 정리된 뒤에 읽는다', async () => {
  await usedPhone({ open: A, drafts: [editedA] })
  const old = await openTab()
  await editorWith(editedA.text)
  await openChanges()
  await fill(message(), '고침')
  await fill(newBranch(), 'feat/a')
  const release = hold('POST git/refs')
  await user.click(commitButton())
  const newer = await openTab()
  await settle()
  expect(old.queryByText(STOPPED)).toBeNull()

  release()
  await stopped(old)
  await editorWith(editedA.text)
  expect(await stored()).toMatchObject({ branch: 'feat/a', texts: [] })
  expect(newer.queryByRole('button', { name: /^변경/ })).toBeNull()
})

test('저장하지 못한 글이 남은 탭은 그렇다고 알리고, 다른 탭에서 쓴 글을 덮지 않는다', async () => {
  await usedPhone({ open: A })
  const old = await openTab()
  const view = await editorWith('class A {}\n')
  const broken = breakStorage('drafts')
  type(view, '// 옛 글')
  await openTab()
  await stopped(old)
  expect((await old.findByRole('alert')).textContent).toBe(NOT_KEPT)

  broken.mockRestore()
  type(await editorWith('class A {}\n'), '// 새 글')
  leavePage()
  await settle()
  expect((await stored()).texts).toEqual(['class A {}\n// 새 글'])

  // 새로고침하거나 다른 앱으로 넘어가도, 늦게 들어온 글자를 자동 저장할 때가 되어도
  leavePage()
  hidePage()
  type(view, '// 늦게 온 글자')
  await act(() => new Promise((resolve) => setTimeout(resolve, 1000)))
  expect((await stored()).texts).toEqual(['class A {}\n// 새 글'])
})

test('잠금을 놓기 전에 쓰기를 막는다', async () => {
  await usedPhone({ open: A })
  const tab = await openTab()
  await editorWith('class A {}\n')
  let whenFree = ''
  void navigator.locks.request('phone-ide', {}, () => {
    try {
      tab.write(() => (whenFree = '썼다'))
    } catch {
      whenFree = '막혔다'
    }
  })
  askToStop()
  await stopped(tab)
  expect(whenFree).toBe('막혔다')
})

/**
 * 첫 탭에서 feat/a에 커밋하는 중에, 이 요청이 1초 넘게 걸려 둘째 탭이 넘겨받는다. 돌려받은 release를 부르면 요청이 전해진다.
 * meanwhile은 넘겨받기 전에 첫 탭에서 하는 일이다
 */
async function takeOverDuring(step: string, meanwhile = async (_old: Tab) => {}) {
  await usedPhone({ open: A, drafts: [editedA] })
  const old = await openTab()
  await editorWith(editedA.text)
  await openChanges()
  await fill(message(), '고침')
  await fill(newBranch(), 'feat/a')
  const release = hold(step)
  await user.click(commitButton())
  await meanwhile(old)
  const newer = await openTab()
  await stopped(old)
  await editorWith(editedA.text)
  return { old, newer, release }
}

test.each([
  ['POST git/trees', 'POST git/commits'],
  // 멈춘 탭은 이 커밋을 폰에 적을 수 없다. 적지 못해도 올리는 것은 저장 공간이 가득 찼을 때뿐이다
  ['POST git/commits', 'POST git/refs'],
])('멈춘 탭은 올리던 커밋을 이어서 올리지 않는다. 넘겨받은 탭에는 아직 커밋 안 한 변경으로 보인다: %s', async (step, next) => {
  const { release } = await takeOverDuring(step)
  release()
  await settle()
  expect(sent(step)).toHaveLength(1)
  expect(sent(next)).toEqual([])
  expect(await gh.listBranches('me/apco')).not.toContain('feat/a')
})

/** 첫 탭이 보낸 커밋이, 둘째 탭이 넘겨받고 지난 커밋을 확인한 뒤에야 올라간다. 확인하기 전에 올라가면 둘째 탭이 바로 정리한다 */
async function landAfterTakeOver() {
  const { release } = await takeOverDuring('POST git/refs')
  await waitFor(() => expect(sent('GET git/ref/heads/feat/a')).toHaveLength(1))
  await settle()
  release()
  await waitFor(async () => expect(await gh.listBranches('me/apco')).toContain('feat/a'))
}

test('멈추기 전에 보낸 마지막 요청으로 커밋이 올라가도, 폰에 정리하지 않는다', async () => {
  await landAfterTakeOver()
  await settle()
  expect(await stored()).toMatchObject({ branch: 'main', texts: [editedA.text] })
})

test('멈춘 탭이 올린 커밋은 넘겨받은 탭이 찾아 정리한다. 같은 변경을 또 올리지 않는다', async () => {
  await landAfterTakeOver()
  await openChanges('변경 1')
  await user.click(commitButton())
  await committedTo('feat/a')
  expect(sent('POST git/commits')).toHaveLength(1)
  expect(await gh.listBranches('me/apco')).toEqual(['main', 'phone/x', 'dev', 'feat/a'])
  expect(await stored()).toMatchObject({ branch: 'feat/a', texts: [] })
})

test('레포를 여는 중에 멈춘 탭은, 늦게 읽은 옛 커밋을 적지 않는다', async () => {
  await usedPhone({ open: A })
  const { loadTree } = gh
  let release = () => {}
  const released = new Promise<void>((resolve) => (release = resolve))
  const slow = vi.spyOn(gh, 'loadTree').mockImplementation(async (repo, branch) => {
    const tree = await loadTree(repo, branch)
    await released
    return tree
  })
  const old = await openTab()
  await settle()
  slow.mockImplementation(loadTree)
  gh.moveBranch('me/apco', 'main', { ...files, [A]: 'class A { /* 남이 고침 */ }\n' })
  await openTab()
  await stopped(old)
  await editorWith('class A { /* 남이 고침 */ }\n')

  const { headSha } = await stored()
  release()
  await settle()
  expect((await stored()).headSha).toBe(headSha)
})

test('편집할 차례가 오기 전에 더 나중에 연 탭에 밀리면, 아무것도 읽지 않고 멈춘다', async () => {
  await usedPhone({ open: A })
  const letGo = await holdLock()
  const tab = await openTab()
  const open = vi.spyOn(indexedDB, 'open')
  askToStop()
  await stopped(tab)
  letGo()
  await settle()
  expect(tab.getByRole('main').textContent).toBe(STOPPED + RESUME)
  expect(open).not.toHaveBeenCalled()
})

test('여기서 이어서 쓰기는 앱을 그대로 둔 채 새로고침한다', async () => {
  await usedPhone({ open: A })
  const tab = await openTab()
  const view = await editorWith('class A {}\n')
  askToStop()
  await stopped(tab)
  const reload = vi.fn(() => expect(view.dom.isConnected).toBe(true))
  vi.stubGlobal('location', { reload })
  await user.click(tab.getByRole('button', { name: RESUME }))
  expect(reload).toHaveBeenCalledTimes(1)
})

describe('새로고침을 눌러 둔 탭이 다른 탭에 밀리면', () => {
  const reload = vi.fn()
  beforeEach(() => {
    reload.mockClear()
    vi.stubGlobal('location', { reload })
    const value = { controller: {}, getRegistration: async () => undefined }
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value })
    sw.needRefresh = true
  })
  afterEach(() => void Reflect.deleteProperty(navigator, 'serviceWorker'))

  const refresh = (tab: Tab) => user.click(tab.getByRole('button', { name: '새로고침' }))
  /** 새 버전이 모든 탭을 넘겨받는다 */
  const takeOver = async () => sw.pages.forEach((needReload) => needReload())

  /** 저절로 다시 열면 나중에 연 탭이 되어, 지금 쓰는 탭에서 편집을 도로 가져간다 */
  async function expectNothingChanges(old: Tab, newer: Tab) {
    await settle()
    expect(reload).not.toHaveBeenCalled()
    expect(old.getByRole('main').textContent).toBe(STOPPED + RESUME)
    // 여기서는 새로고침할 수 없으니 안내도 없다
    expect(old.queryByText(NEW_VERSION)).toBeNull()
    expect(newer.queryByText(STOPPED)).toBeNull()
    expect(newer.getByText(NEW_VERSION)).toBeTruthy()
  }

  test('올리던 요청이 뒤늦게 끝나도 새 버전으로 바꾸거나 다시 열지 않는다', async () => {
    sw.update.mockImplementation(takeOver)
    const { old, newer, release } = await takeOverDuring('POST git/trees', refresh)
    release()
    await expectNothingChanges(old, newer)
    expect(sw.update).not.toHaveBeenCalled()
  })

  test('새 버전이 뒤늦게 넘겨받아도 다시 열지 않는다', async () => {
    await usedPhone({ open: A })
    const old = await openTab()
    await editorWith('class A {}\n')
    await refresh(old)
    expect(sw.update).toHaveBeenCalledTimes(1)
    const newer = await openTab()
    await stopped(old)
    await act(takeOver)
    await expectNothingChanges(old, newer)
  })
})
