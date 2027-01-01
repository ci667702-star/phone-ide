import { createContext, useContext, useEffectEvent, useLayoutEffect } from 'react'

// 열린 화면 수만큼 히스토리 항목을 쌓아 둔다. 항목에는 몇 번째인지만 적고 어느 화면의 것인지는 적지 않는다.
// 그래서 한 화면을 닫는 순간 다른 화면이 열리면 히스토리를 건드리지 않고 항목을 물려준다
type State = { screens?: number } | null

/** 열린 화면을 닫는 함수들. 나중에 연 화면이 뒤에 있다 */
const screens: (() => void)[] = []
/** 항목을 가진 화면의 수. screens의 앞에서부터 센다 */
let entered = 0
/** history.go()를 불렀고 popstate가 아직 오지 않았다. 그동안 쌓거나 거두면 엉뚱한 항목에 적용된다 */
let moving = false

/** 몇 번째로 쌓은 항목인지. 앱의 첫 항목은 0이다. 새로고침해도 남는다 */
const depthOf = (state: State) => state?.screens ?? 0

function addEntries() {
  if (moving) return
  for (let n = depthOf(history.state) + 1; n <= screens.length; n++) {
    // 사용자가 아무것도 누르지 않은 동안 쌓으면 크롬의 뒤로 가기가 앱의 첫 항목까지 건너뛴다. 막을 방법은 없다
    history.pushState({ screens: n } satisfies State, '')
  }
  entered = screens.length
}

function removeEntries() {
  const extra = depthOf(history.state) - screens.length
  if (moving || extra <= 0) return
  moving = true
  history.go(-extra)
}

// 눌린 뒤로 가기의 popstate는 몇 밀리초 늦게 온다. 그 전에 거두면 두 이동이 더해져 앱을 나가거나 아래 화면까지 닫힌다.
// 기다리는 사이에 열린 화면은 남은 항목을 물려받는다. 마지막으로 바뀐 때부터 기다려야 하므로 앞의 예약은 버린다
const REMOVE_AFTER_MS = 30
let removal: ReturnType<typeof setTimeout> | undefined
function removeEntriesLater() {
  clearTimeout(removal)
  removal = setTimeout(removeEntries, REMOVE_AFTER_MS)
}

window.addEventListener('popstate', (event) => {
  moving = false
  // 항목을 잃은 화면을 위에서부터 닫는다. 앱이 스스로 거둔 항목의 화면은 이미 screens에 없다
  for (const close of screens.slice(depthOf(event.state), entered).reverse()) close()
  // React가 닫힌 화면을 치운 다음이어야 그 화면의 항목을 다시 쌓지 않는다
  queueMicrotask(addEntries)
  removeEntriesLater()
})

/** 다른 탭에 넘기고 멈췄는지. 멈춘 화면은 모두 가려져 있어, 뒤로 가기로 닫으면 아무 일도 없는 것처럼 보인다 */
export const StoppedContext = createContext(false)

/**
 * open인 동안 폰의 뒤로 가기가 앱을 나가지 않고 onClose를 부른다. 화면의 닫기 버튼은 돌려받은 함수를 부른다.
 * onClose는 화면을 꼭 닫아야 한다. 닫지 않으면 항목을 다시 쌓지만, 누르지 않고 쌓은 항목이라 크롬의 다음 뒤로 가기는 앱을 나간다.
 * 무엇이 닫았든, open이 false가 되면 히스토리 항목을 거둔다.
 * 닫으면서 바로 location.reload()를 부르면 항목을 거두는 이동이 새로고침을 취소한다. 새로고침할 때는 화면을 닫지 않는다
 */
export function useBackToClose(open: boolean, onClose: () => void): () => void {
  const stopped = useContext(StoppedContext)
  const closable = open && !stopped
  const close = useEffectEvent(onClose)
  // 화면이 보이기 전에 쌓아야, 보자마자 누른 뒤로 가기도 화면을 닫는다
  useLayoutEffect(() => {
    // 화면을 연 채 새로고침했으면 그 항목이 남아 있다
    removeEntriesLater()
    if (!closable) return
    screens.push(close)
    addEntries()
    return () => {
      screens.splice(screens.indexOf(close), 1)
      entered = Math.min(entered, screens.length)
      removeEntriesLater()
    }
  }, [closable])
  return onClose
}
