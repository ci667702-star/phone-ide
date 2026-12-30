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

  return {
    change(text: string) {
      pending = text
      clearTimeout(timer)
      timer = setTimeout(flushQuietly, delayMs)
    },
    flush,
    dispose() {
      flushQuietly()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', flushQuietly)
    },
  }
}
