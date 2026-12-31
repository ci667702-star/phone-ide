/**
 * 새로고침한다. 끝나기 전에 뒤로 가기나 화면 닫기로 히스토리가 움직이면 브라우저가 새로고침을 그만두므로, 그때 again을 부른다.
 * again은 그사이에 친 글을 저장한 뒤에 다시 이 함수를 부른다
 */
export function reloadPage(again: () => unknown): void {
  window.addEventListener('popstate', () => void again(), { once: true })
  location.reload()
}
