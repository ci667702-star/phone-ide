import { useLayoutEffect, useState, type ReactNode } from 'react'
import { flushAutosaves, saveEverything } from './editor/autosave'
import { StoppedContext } from './screens/useBackToClose'
import { stopWriting } from './store/db'
import { useOnlyTab } from './useOnlyTab'

/** 아직 보여줄 것이 없을 때의 화면 */
export function Opening() {
  return (
    <main className="start">
      <p role="status">여는 중이에요</p>
    </main>
  )
}

/** children은 저장소를 읽어도 될 때 만든다. 다른 탭에 넘긴 뒤에도 없애지 않는다. 저장하지 못한 글이 거기에만 있을 수 있다 */
export function OnlyTab({ children }: { children: ReactNode }) {
  const tab = useOnlyTab(saveEverything)
  const [opened, setOpened] = useState(false)
  const [notKept, setNotKept] = useState(false)
  const stopped = tab === 'stopped'
  if (tab === 'active' && !opened) setOpened(true)

  // useOnlyTab은 이 effect까지 끝난 다음에 잠금을 놓는다
  useLayoutEffect(() => {
    if (!stopped) return
    stopWriting()
    // 아직 저장하지 못한 글이 있으면 이제 거절된다
    flushAutosaves().catch(() => setNotKept(true))
  }, [stopped])

  if (tab === 'waiting') return <Opening />
  return (
    <>
      {opened && (
        <div className="app" hidden={stopped} inert={stopped}>
          <StoppedContext value={stopped}>{children}</StoppedContext>
        </div>
      )}
      {stopped && (
        <main className="stopped">
          <p role="status">다른 탭에서 열어서 여기서는 멈췄어요</p>
          {notKept && <p role="alert">마지막에 쓴 글은 폰에 저장하지 못했어요</p>}
          <button type="button" className="primary" onClick={() => location.reload()}>
            여기서 이어서 쓰기
          </button>
        </main>
      )}
    </>
  )
}
