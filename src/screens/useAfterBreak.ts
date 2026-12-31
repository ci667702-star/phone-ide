import { useEffect, useEffectEvent } from 'react'

const BREAK_MS = 30 * 60 * 1000

/** 30분 넘게 가려져 있다가 돌아왔을 때 onReturn을 부른다 */
export function useAfterBreak(onReturn: () => void): void {
  const returned = useEffectEvent(onReturn)
  useEffect(() => {
    // 뒤로 보낸 페이지는 얼 수 있어 타이머로는 잴 수 없다. 시계를 본다
    let hiddenAt = document.visibilityState === 'hidden' ? Date.now() : null
    function follow() {
      if (document.visibilityState === 'hidden') {
        hiddenAt ??= Date.now()
        return
      }
      const away = hiddenAt === null ? 0 : Date.now() - hiddenAt
      hiddenAt = null
      if (away > BREAK_MS) returned()
    }
    document.addEventListener('visibilitychange', follow)
    return () => document.removeEventListener('visibilitychange', follow)
  }, [])
}
