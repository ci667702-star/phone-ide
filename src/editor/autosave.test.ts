import { createAutosave } from './autosave'

/** 부른 쪽이 직접 끝내거나 실패시키는 save */
function manualSave() {
  const calls: { text: string; resolve(): void; reject(e: Error): void }[] = []
  const save = vi.fn(
    (text: string) =>
      new Promise<void>((resolve, reject) => {
        calls.push({ text, resolve, reject })
      }),
  )
  return { save, calls, texts: () => calls.map((c) => c.text) }
}

const tick = () => vi.advanceTimersByTimeAsync(0)

function setVisibility(state: DocumentVisibilityState) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
  document.dispatchEvent(new Event('visibilitychange'))
}

let autosaves: ReturnType<typeof createAutosave>[] = []
function make(save: (text: string) => Promise<void>, delayMs?: number) {
  const autosave = createAutosave(save, delayMs)
  autosaves.push(autosave)
  return autosave
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  autosaves.forEach((a) => a.dispose())
  autosaves = []
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('자동 저장: 마지막 입력 800ms 뒤에 마지막 내용으로 한 번', async () => {
  const save = vi.fn(async (_: string) => {})
  const autosave = make(save)

  autosave.change('a')
  await vi.advanceTimersByTimeAsync(500)
  autosave.change('ab')
  await vi.advanceTimersByTimeAsync(799)
  expect(save).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(save.mock.calls).toEqual([['ab']])
})

test('화면을 벗어나면 바로 저장: visibilitychange(hidden)', () => {
  const save = vi.fn(async (_: string) => {})
  const autosave = make(save)
  autosave.change('a')

  setVisibility('visible')
  expect(save).not.toHaveBeenCalled()
  setVisibility('hidden')
  expect(save.mock.calls).toEqual([['a']])
})

test('화면을 벗어나면 바로 저장: pagehide', () => {
  const save = vi.fn(async (_: string) => {})
  const autosave = make(save)
  autosave.change('a')

  window.dispatchEvent(new Event('pagehide'))
  expect(save.mock.calls).toEqual([['a']])
})

test('저장 순서: 앞선 저장이 느려도 겹치지 않고 마지막 내용이 마지막에 저장된다', async () => {
  const { save, calls, texts } = manualSave()
  const autosave = make(save)

  autosave.change('1')
  await vi.advanceTimersByTimeAsync(800)
  autosave.change('2')
  await vi.advanceTimersByTimeAsync(800)
  autosave.change('3')
  window.dispatchEvent(new Event('pagehide'))
  expect(texts()).toEqual(['1'])

  calls[0].resolve()
  await tick()
  expect(texts()).toEqual(['1', '3'])
})

test('flush: 남은 것이 없으면 save 없이 끝난다', async () => {
  const save = vi.fn(async (_: string) => {})
  await make(save).flush()
  expect(save).not.toHaveBeenCalled()
})

test('flush: 바로 save를 부르고 타이머는 다시 저장하지 않는다', async () => {
  const save = vi.fn(async (_: string) => {})
  const autosave = make(save)
  autosave.change('a')

  const done = autosave.flush()
  expect(save.mock.calls).toEqual([['a']])
  await done
  await vi.advanceTimersByTimeAsync(2000)
  expect(save).toHaveBeenCalledTimes(1)
})

test('flush: 진행 중인 저장과 그 뒤에 친 내용까지 저장되어야 끝난다', async () => {
  const { save, calls, texts } = manualSave()
  const autosave = make(save)
  autosave.change('1')
  void autosave.flush()
  autosave.change('2')

  let done = false
  void autosave.flush().then(() => (done = true))
  calls[0].resolve()
  await tick()
  expect(done).toBe(false)
  expect(texts()).toEqual(['1', '2'])
  calls[1].resolve()
  await tick()
  expect(done).toBe(true)
})

// save의 완료와 flush의 완료 사이 어느 시점에 쳐도 빠지지 않아야 한다
test.each([0, 1, 2, 3, 4, 5])('저장이 끝난 직후(%i번째 틈)에 친 내용도 flush가 저장한다', async (hops) => {
  const { save, calls, texts } = manualSave()
  const autosave = make(save)
  autosave.change('1')
  void autosave.flush()

  calls[0].resolve()
  for (let i = 0; i < hops; i++) await Promise.resolve()
  autosave.change('2')
  let done = false
  void autosave.flush().then(() => (done = true))
  await tick()
  expect(texts()).toEqual(['1', '2'])
  expect(done).toBe(false)
  calls[1].resolve()
  await tick()
  expect(done).toBe(true)
})

test('실패: flush는 거절되고 다음 flush가 같은 내용을 다시 저장한다', async () => {
  const save = vi.fn(async (_: string) => {})
  save.mockRejectedValueOnce(new Error('저장 실패'))
  const autosave = make(save)
  autosave.change('a')

  await expect(autosave.flush()).rejects.toThrow('저장 실패')
  await autosave.flush()
  expect(save.mock.calls).toEqual([['a'], ['a']])
})

test('실패: save가 바로 던져도 막히지 않는다', async () => {
  const save = vi.fn(async (_: string) => {})
  save.mockImplementationOnce(() => {
    throw new Error('바로 실패')
  })
  const autosave = make(save)
  autosave.change('a')

  await expect(autosave.flush()).rejects.toThrow('바로 실패')
  await autosave.flush()
  expect(save.mock.calls).toEqual([['a'], ['a']])
})

test('실패: 타이머와 화면 벗어남의 실패는 밖으로 새지 않고, 다음 입력 때 다시 저장한다', async () => {
  // 처리하지 않은 거절이 생기면 Vitest가 실행 전체를 실패로 만든다
  const save = vi.fn(async (_: string): Promise<void> => {
    throw new Error('저장 실패')
  })
  const autosave = make(save)

  autosave.change('a')
  await vi.advanceTimersByTimeAsync(800)
  window.dispatchEvent(new Event('pagehide'))
  await tick()
  autosave.change('ab')
  await vi.advanceTimersByTimeAsync(800)
  expect(save.mock.calls).toEqual([['a'], ['a'], ['ab']])
})

test('실패: 저장 중에 새로 친 내용이 있으면 이어서 그것을 저장한다', async () => {
  const { save, calls, texts } = manualSave()
  const autosave = make(save)
  autosave.change('1')
  const done = autosave.flush()
  autosave.change('2')

  calls[0].reject(new Error('저장 실패'))
  await tick()
  expect(texts()).toEqual(['1', '2'])
  calls[1].resolve()
  await expect(done).resolves.toBeUndefined()
})

test('dispose: 남은 내용을 바로 저장하고 타이머와 이벤트를 치운다', async () => {
  const save = vi.fn(async (_: string) => {})
  save.mockRejectedValueOnce(new Error('저장 실패'))
  const autosave = make(save)
  const remove = [vi.spyOn(window, 'removeEventListener'), vi.spyOn(document, 'removeEventListener')]
  autosave.change('a')

  autosave.dispose()
  expect(save.mock.calls).toEqual([['a']])
  expect(vi.getTimerCount()).toBe(0)
  expect(remove[0]).toHaveBeenCalledWith('pagehide', expect.any(Function))
  expect(remove[1]).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
  await tick()
  window.dispatchEvent(new Event('pagehide'))
  expect(save).toHaveBeenCalledTimes(1)
})
