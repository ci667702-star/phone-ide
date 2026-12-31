/// <reference types="vite-plugin-pwa/react" />
import { useRef, useState, useSyncExternalStore } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { reloadPage } from './reload'
import { isStopped, onStop } from './store/db'

/**
 * 새 버전이 기다리면 알린다. 저절로 새로고침하지 않고, beforeReload가 실패하면 그대로 둔다.
 * 다른 탭에 편집을 넘긴 탭에는 나오지 않는다. 거기서는 '여기서 이어서 쓰기'가 새로고침한다
 */
export function UpdateNotice({ beforeReload }: { beforeReload: () => Promise<unknown> }) {
  const stopped = useSyncExternalStore(onStop, isStopped)
  const [failed, setFailed] = useState(false)
  /** 저장하고 새 버전으로 다시 여는 중. 하던 커밋을 기다리면 오래 걸릴 수 있다 */
  const [reloading, setReloading] = useState(false)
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
      if (clicked.current) void afterSaving(reload)
    },
  })

  async function afterSaving(next: () => unknown) {
    setFailed(false)
    setReloading(true)
    try {
      await beforeReload()
    } catch {
      setFailed(true)
      setReloading(false)
      return
    }
    await next()
  }

  /** 취소되면 저장부터 다시 한다. 저장하지 못하면 버튼이 풀린다 */
  function reload() {
    reloadPage(() => afterSaving(reload))
  }

  async function activate() {
    if (takenOver.current) return reload()
    clicked.current = true
    const { serviceWorker } = navigator
    const waiting = (await serviceWorker.getRegistration())?.waiting
    const settled =
      waiting &&
      new Promise<void>((resolve) =>
        waiting.addEventListener('statechange', () => {
          if (waiting.state === 'activated' || waiting.state === 'redundant') resolve()
        }),
      )
    await updateServiceWorker()
    // 새 버전이 켜지기 전에 다시 열면 옛 버전이 열린다
    await settled
    // 넘겨받았다는 알림이 왔으면 거기서 다시 연다
    if (takenOver.current) return
    // 서비스 워커가 맡지 않은 페이지(첫 방문, 강력 새로고침)에는 그 알림이 오지 않는다. 그사이에 친 글도 저장한다
    if (!serviceWorker.controller || waiting?.state === 'activated') return afterSaving(reload)
    // 바꿀 것이 없었거나 버려졌다. 버려졌으면 나중에 다른 탭에서 바꿔도 저절로 다시 열지 않는다
    if (waiting) clicked.current = false
    setReloading(false)
  }

  if (stopped || (!needRefresh && !failed)) return null
  return (
    <div className="update-notice">
      <p role="status">{reloading ? '하던 일을 마치면 새로고침할게요' : '새 버전이 있어요'}</p>
      {failed && <p role="alert">폰에 저장하지 못해서 새로고침하지 않았어요</p>}
      <button type="button" disabled={reloading} onClick={() => void afterSaving(activate).catch(() => setReloading(false))}>
        새로고침
      </button>
    </div>
  )
}
