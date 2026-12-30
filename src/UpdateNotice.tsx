/// <reference types="vite-plugin-pwa/react" />
import { useRef, useState } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'

/** 새 버전이 기다리면 알린다. 저절로 새로고침하지 않고, beforeReload가 실패하면 그대로 둔다 */
export function UpdateNotice({ beforeReload }: { beforeReload: () => Promise<unknown> }) {
  const [failed, setFailed] = useState(false)
  /** 새 버전이 이미 화면을 넘겨받았는지. 그 뒤에는 다시 열기만 하면 된다 */
  const takenOver = useRef(false)
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    // 이것이 없으면 새 버전이 넘겨받자마자, 다른 탭에서 눌렀어도, 저장을 기다리지 않고 새로고침한다
    onNeedReload() {
      takenOver.current = true
      void afterSaving(() => location.reload())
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

  if (!needRefresh && !failed) return null
  return (
    <div className="update-notice">
      <p role="status">새 버전이 있어요</p>
      {failed && <p role="alert">폰에 저장하지 못해서 새로고침하지 않았어요</p>}
      <button
        type="button"
        onClick={() => void afterSaving(() => (takenOver.current ? location.reload() : updateServiceWorker()))}
      >
        새로고침
      </button>
    </div>
  )
}
