import { Component, type ReactNode } from 'react'
import { rememberOpenFile } from './store/workspace'

/** 그리다가 오류가 나면 빈 화면 대신 알림을 보여준다 */
export class CrashScreen extends Component<{ children: ReactNode }, { crashed: boolean }> {
  state = { crashed: false }

  static getDerivedStateFromError() {
    return { crashed: true }
  }

  componentDidCatch() {
    // 열려 있던 파일 때문이었으면 다시 열 때마다 죽는다. 빈 경로를 적으면 기억이 지워진다
    rememberOpenFile('', '')
  }

  render() {
    if (!this.state.crashed) return this.props.children
    return (
      <main className="start">
        <div className="notice" role="alert">
          <p>화면을 그리다가 문제가 생겼어요. 저장한 코드는 폰에 남아 있어요</p>
          <button type="button" onClick={() => location.reload()}>
            다시 열기
          </button>
        </div>
      </main>
    )
  }
}
