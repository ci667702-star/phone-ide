import { write } from '../store/db'

// 아직 저장할 것이 있을 수 있는 자동 저장의 flush
const alive = new Set<() => Promise<void>>()
// 페이지를 떠나면 끊기는 일을 묻는 함수
const jobs = new Set<() => Promise<void> | null>()

/** 페이지의 모든 자동 저장을 지금 저장한다. 하나라도 실패하면 거절된다 */
export async function flushAutosaves(): Promise<void> {
  // 하나가 실패해도 나머지가 아직 쓰는 중일 수 있어, 모두 끝난 뒤에 알린다
  const results = await Promise.allSettled(Array.from(alive, (flush) => flush()))
  const failure = results.find((result) => result.status === 'rejected')
  if (failure) throw failure.reason
}

/**
 * 커밋처럼 페이지를 떠나면 끊기는 일을 saveEverything이 기다리게 한다. running은 하고 있는 일을 돌려준다.
 * 폰에 저장하지 못한 채 끝난 일이 있으면 던진다. 돌려받은 함수를 부르면 더는 묻지 않는다
 */
export function trackJob(running: () => Promise<void> | null): () => void {
  jobs.add(running)
  return () => void jobs.delete(running)
}

/**
 * 지금 페이지를 떠나도 잃을 것이 없게 한다. 하던 커밋이 폰에 정리되기까지 기다리고, 친 글을 모두 저장한다.
 * 저장하지 못한 것이 있으면 거절된다. 커밋이 실패한 것은 괜찮다. 고친 내용이 폰에 남아 있다.
 * 다른 탭에 편집을 넘긴 뒤에도 거절된다
 */
export async function saveEverything(): Promise<void> {
  for (;;) {
    // 커밋을 기다리다가 탭을 뺏길 수도 있으니 친 글부터 저장한다. 기다리는 동안 친 글은 다음 바퀴에 저장한다
    await flushAutosaves()
    const job = Array.from(jobs, (running) => running()).find((job) => job !== null)
    // 멈춘 탭이 저절로 새로고침하면, 나중에 연 탭이 되어 지금 쓰는 탭에서 편집을 도로 가져간다
    if (!job) return write(() => {})
    await job.catch(() => {})
  }
}

export function createAutosave(save: (text: string) => Promise<void>, delayMs = 800) {
  let pending: string | null = null
  let running: Promise<void> | null = null
  let timer: ReturnType<typeof setTimeout> | undefined

  async function drain() {
    try {
      while (pending !== null) {
        const text = pending
        pending = null
        try {
          // save는 지금 바로 부르고, 바로 던진 오류도 await 뒤에 받는다
          await (async () => save(text))()
        } catch (error) {
          // 그사이 더 친 내용이 있으면 그쪽을 저장하면 된다
          if (pending !== null) continue
          pending = text
          throw error
        }
      }
    } finally {
      // .finally()로 빼면 한 박자 늦어, 그 틈에 친 내용이 끝난 저장에 묻힌다
      running = null
    }
  }

  function flush(): Promise<void> {
    clearTimeout(timer)
    if (running) return running
    if (pending === null) return Promise.resolve()
    return (running = drain())
  }

  // 실패는 save가 사용자에게 알린다
  const flushQuietly = () => void flush().catch(() => {})
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') flushQuietly()
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', flushQuietly)
  alive.add(flush)

  return {
    change(text: string) {
      pending = text
      clearTimeout(timer)
      timer = setTimeout(flushQuietly, delayMs)
    },
    flush,
    dispose() {
      // 저장 중이면 flushAutosaves가 끝까지 기다려야 하므로, 끝난 뒤에 뺀다
      void flush()
        .catch(() => {})
        .finally(() => alive.delete(flush))
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', flushQuietly)
    },
  }
}
