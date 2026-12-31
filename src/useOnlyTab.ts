import { useEffect, useEffectEvent, useState } from 'react'
import { flushSync } from 'react-dom'

type TabState = 'waiting' | 'active' | 'stopped'

/** 잠금과 채널의 이름. 옛 버전의 앱이 다른 탭에 열려 있을 수 있어 바꾸지 않는다 */
const NAME = 'phone-ide'
/** 앞선 탭이 저장하고 비키기를 이만큼 기다린다. 그래도 비키지 않으면 뺏는다 */
const PATIENCE_MS = 1000

/**
 * 설치한 앱과 브라우저 탭은 저장소를 같이 쓴다. 옛 내용이 새 내용을 덮지 않도록 나중에 연 탭 하나에서만 편집한다.
 * - waiting: 앞선 탭이 beforeStop으로 남은 내용을 저장하고 비키기를 기다린다. 아직 저장소를 읽지 않는다
 * - active: 이 탭에서 편집한다
 * - stopped: 다른 탭에 넘겼다. 저장소에 더 쓰지 않는다. 새로고침해야 풀린다
 *
 * App에서 한 번만 부른다
 */
export function useOnlyTab(beforeStop: () => Promise<unknown>): TabState {
  const [state, setState] = useState<TabState>(navigator.locks ? 'waiting' : 'active')
  const save = useEffectEvent(beforeStop)

  useEffect(() => {
    // effect가 다시 실행돼도 멈춘 탭은 잠금을 청하지 않는다
    if (!navigator.locks || state === 'stopped') return
    const openedAt = Date.now()
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(NAME)
    const queue = new AbortController()
    /** 잠금을 쥔 동안에만 있다 */
    let letGo: (() => void) | undefined
    let saving = false
    let done = false

    function leave() {
      done = true
      clearTimeout(timer)
      channel?.close()
      queue.abort()
      letGo?.()
    }

    function stop() {
      // 화면이 멈춘 다음에 잠금이 풀려야, 새 탭이 읽은 뒤에 여기서 더 고치는 일이 없다
      flushSync(() => setState('stopped'))
      leave()
    }

    async function request(options: LockOptions) {
      try {
        await navigator.locks.request(NAME, options, () => {
          // 크롬은 요청하자마자 한 abort를 놓치고 나중에 잠금을 준다. StrictMode의 첫 effect가 그렇다
          if (done) return
          clearTimeout(timer)
          setState('active')
          return new Promise<void>((resolve) => (letGo = resolve))
        })
      } catch (error) {
        // 스스로 줄에서 빠졌다
        if (options.signal?.aborted) return
        if (error instanceof DOMException && error.name === 'SecurityError') {
          // 브라우저가 잠금을 막아 두었다. 잠금이 없는 브라우저와 같다
          leave()
          setState('active')
        } else {
          // 다른 탭이 뺏어 갔다
          stop()
        }
      }
    }

    channel?.addEventListener('message', async ({ data: askedAt }: MessageEvent<number>) => {
      // 나중에 연 탭에만 비켜 준다. 얼어 있다 깨어나 늦게 들었으면 이미 뺏긴 뒤다.
      // 그때 저장하면 새 탭이 고친 내용을 덮는다
      if (askedAt <= openedAt || Date.now() - askedAt >= PATIENCE_MS || saving) return
      if (letGo) {
        saving = true
        try {
          await save()
        } catch {
          // 저장하지 못한 내용이 있으니 비키지 않는다. 새 탭이 뺏어 가면 그때 멈춘다
          return
        } finally {
          saving = false
        }
        // 올리던 커밋까지 기다리느라 늦었으면, 부탁한 탭은 벌써 뺏어 갔거나 닫혔다
        if (done || Date.now() - askedAt >= PATIENCE_MS) return
      }
      stop()
    })
    channel?.postMessage(openedAt)
    void request({ signal: queue.signal })
    const timer = setTimeout(() => {
      queue.abort()
      void request({ steal: true })
    }, PATIENCE_MS)
    return leave
  }, [])

  return state
}
