import { createAutosave, flushAutosaves } from './autosave'

test('flushAutosaves: 살아 있는 자동 저장을 모두 지금 저장한다', async () => {
  const first = vi.fn(async (_: string) => {})
  const second = vi.fn(async (_: string) => {})
  const autosaves = [createAutosave(first), createAutosave(second)]
  autosaves[0].change('a')
  autosaves[1].change('b')

  await flushAutosaves()
  expect(first.mock.calls).toEqual([['a']])
  expect(second.mock.calls).toEqual([['b']])
  autosaves.forEach((a) => a.dispose())
})

test('flushAutosaves: 하나라도 실패하면 거절된다', async () => {
  const save = vi.fn(async (_: string) => {})
  save.mockRejectedValueOnce(new Error('저장 실패'))
  const failing = createAutosave(save)
  const working = createAutosave(async () => {})
  failing.change('a')
  working.change('b')

  await expect(flushAutosaves()).rejects.toThrow('저장 실패')
  await flushAutosaves()
  expect(save.mock.calls).toEqual([['a'], ['a']])
  failing.dispose()
  working.dispose()
})

test('flushAutosaves: 끝낸 자동 저장이라도 저장 중이면 끝날 때까지 기다린다', async () => {
  let finish = () => {}
  const autosave = createAutosave(() => new Promise<void>((resolve) => (finish = resolve)))
  autosave.change('a')
  autosave.dispose()

  let done = false
  const flushed = flushAutosaves().then(() => (done = true))
  await new Promise((resolve) => setTimeout(resolve))
  expect(done).toBe(false)
  finish()
  await flushed
})

test('flushAutosaves: 끝낸 자동 저장은 저장이 끝난 뒤에는 다시 저장하지 않는다', async () => {
  const save = vi.fn(async (_: string): Promise<void> => {
    throw new Error('저장 실패')
  })
  const autosave = createAutosave(save)
  autosave.change('a')
  autosave.dispose()
  await new Promise((resolve) => setTimeout(resolve))

  // 옛 글을 뒤늦게 저장하면 새로 쓴 글을 덮는다
  await flushAutosaves()
  expect(save).toHaveBeenCalledTimes(1)
})

test('flushAutosaves: 하나가 먼저 실패해도 나머지 저장이 끝난 뒤에 거절된다', async () => {
  let finish = () => {}
  const save = vi.fn(async (_: string) => {})
  save.mockRejectedValueOnce(new Error('저장 실패'))
  const failing = createAutosave(save)
  const slow = createAutosave(() => new Promise<void>((resolve) => (finish = resolve)))
  failing.change('a')
  slow.change('b')

  let failure: unknown
  const flushed = flushAutosaves().catch((e: unknown) => (failure = e))
  await new Promise((resolve) => setTimeout(resolve))
  expect(failure).toBeUndefined()
  finish()
  await flushed
  expect(failure).toEqual(new Error('저장 실패'))
  failing.dispose()
  slow.dispose()
})
