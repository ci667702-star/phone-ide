// 폰의 뒤로 가기를 누르는 테스트의 도구. test-app과 test-changes가 함께 쓴다
import { act } from '@testing-library/react'

/** 앱이 하던 일을 마칠 틈을 준다. 버려야 할 결과가 정말 버려지는지 볼 때 쓴다 */
export const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)))

const OUTSIDE = '앱을 열기 전의 페이지'

/** 다른 페이지에서 앱으로 온 폰. openApp보다 먼저 부른다 */
export async function comeFromAnotherPage() {
  // 앞 테스트의 화면이 거두던 히스토리 항목이 있으면 끝나기를 기다린다
  await settle()
  history.pushState(OUTSIDE, '')
  history.pushState(null, '')
}

/** 폰의 뒤로 가기를 누른다. 앱을 나갔으면 true */
export async function pressBack(): Promise<boolean> {
  // 사람은 바뀐 화면을 보고 누른다. 그때쯤이면 앱이 닫힌 화면의 히스토리 항목을 거둔 뒤다
  await settle()
  history.back()
  await settle()
  return history.state === OUTSIDE
}
