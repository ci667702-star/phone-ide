import { useLayoutEffect } from 'react'

/** 이보다 많이 낮아지면 화면 키보드가 열린 것이다. 주소창이 펴질 때는 이만큼 낮아지지 않는다 */
const KEYBOARD_PX = 120

/**
 * 화면 키보드에 가리지 않고 보이는 높이와 위치를 루트 요소의 --app-height와 --app-top에 적는다.
 * 키보드가 열려 있는 동안에는 data-keyboard="open"을 단다. App에서 한 번만 부른다
 */
export function useAppHeight(): void {
  useLayoutEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const root = document.documentElement
    // 폰을 돌리면 폭이 바뀌므로, 폭마다 가장 높았던 때를 기억한다
    const tallest = new Map<number, number>()

    const follow = () => {
      const { width, height, offsetTop, scale } = viewport
      // 확대한 동안 따라가면 화면이 손가락 밑에서 줄고 밀린다. 1에서 아주 조금 어긋난 값은 확대가 아니다
      if (scale > 1.001) return
      const key = Math.round(width)
      const highest = Math.max(height, tallest.get(key) ?? 0)
      tallest.set(key, highest)
      root.style.setProperty('--app-height', `${height}px`)
      root.style.setProperty('--app-top', `${offsetTop}px`)
      if (highest - height > KEYBOARD_PX) root.dataset.keyboard = 'open'
      else delete root.dataset.keyboard
    }

    follow()
    viewport.addEventListener('resize', follow)
    viewport.addEventListener('scroll', follow)
    return () => {
      viewport.removeEventListener('resize', follow)
      viewport.removeEventListener('scroll', follow)
    }
  }, [])
}
