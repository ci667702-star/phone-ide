import { useRef } from 'react'

/**
 * 마지막에 시작한 일만 유효하다. 일을 시작할 때 부르고, 돌려받은 함수가 true를 주면
 * 그사이 다른 일을 시작한 것이므로 늦게 온 결과를 버린다
 */
export function useLatestJob() {
  const turn = useRef(0)
  return () => {
    const mine = ++turn.current
    return () => mine !== turn.current
  }
}
