/// <reference types="vite-plugin-pwa/react" />
import { useRef, useState, useSyncExternalStore } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { isStopped, onStop } from './store/db'

/**
 * 새 버전이 기다리면 알린다. 저절로 새로고침하지 않고, beforeReload가 실패하면 그대로 둔다.
 * 다른 탭에 편집을 넘긴 탭에는 나오지 않는다. 거기서는 '여기서 이어서 쓰기'가 새로고침한다
 */
export function UpdateNotice({ beforeReload }: { beforeReload: () => Promise<unknown> }) {
  const stopped = useSyncExternalStore(onStop, isStopped)
  const [failed, setFailed] = useState(false)
  /** 새 버전이 이미 화면을 넘겨받았는지. 그 뒤에는 다시 열기만 하면 된다 */
  const takenOver = useRef(false)
  /** 이 탭에서 눌렀고 저장까지 마쳤는지 */
  const clicked = useRef(false)
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    // 이것이 없으면 새 버전이 넘겨받자마자, 다른 탭에서 눌렀어도, 저장을 기다리지 않고 새로고침한다
    onNeedReload() {
      takenOver.current = true
      // 누르지 않은 탭은 저절로 다시 열지 않는다. 검색어나 새 파일 경로처럼 저장되지 않는 것이 사라진다
      if (clicked.current) void afterSaving(() => location.reload())
    },
  })

  async function afterSaving(next: () => unknown) {
    setFailed(false)
    try {
      await beforeReload()
    } catch {
      setFailed(true)
      return
    }
    await next()
  }

  async function activate() {
    if (takenOver.current) return location.reload()
    clicked.current = true
    const { serviceWorker } = navigator
    if (serviceWorker.controller) return updateServiceWorker()
    // 서비스 워커가 맡지 않은 페이지(첫 방문, 강력 새로고침)에는 넘겨받았다는 알림이 오지 않는다
    const waiting = (await serviceWorker.getRegistration())?.waiting
    const activated =
      waiting &&
      new Promise<void>((resolve) =>
        waiting.addEventListener('statechange', () => {
          if (waiting.state === 'activated' || waiting.state === 'redundant') resolve()
        }),
      )
    await updateServiceWorker()
    // 새 버전이 켜지기 전에 다시 열면 옛 버전이 열린다
    await activated
    // 그사이에 친 글도 저장한다
    await afterSaving(() => location.reload())
  }

  if (stopped || (!needRefresh && !failed)) return null
  return (
    <div className="update-notice">
      <p role="status">새 버전이 있어요</p>
      {failed && <p role="alert">폰에 저장하지 못해서 새로고침하지 않았어요</p>}
      <button type="button" onClick={() => void afterSaving(activate)}>
        새로고침
      </button>
    </div>
  )
}
