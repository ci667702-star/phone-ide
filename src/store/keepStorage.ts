/** 쓰던 코드를 브라우저가 지우지 않게 부탁한다. 사용자에게 묻는 브라우저도 있어 답은 기다리지 않는다 */
export function keepStorage(): void {
  void navigator.storage?.persist?.().catch(() => {})
}

/** 처음 연결할 때는 거절하다가 홈 화면에 설치하면 들어주는 브라우저가 있다. 설치한 앱이고 아직이면 다시 부탁한다 */
export async function keepInstalledStorage(): Promise<void> {
  try {
    const installed =
      matchMedia('(display-mode: standalone)').matches || ('standalone' in navigator && navigator.standalone === true)
    if (installed && !(await navigator.storage.persisted())) keepStorage()
  } catch {
    // 물을 수 없는 브라우저다. 연결할 때 이미 부탁해 봤다
  }
}
