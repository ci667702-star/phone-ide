import { useId, useRef, useState } from 'react'
import { AuthError, type GitHub, type Repo } from '../github/client'
import { setToken } from '../store/db'
import { errorText, Notice } from './Notice'
import { useBackToClose } from './useBackToClose'
import { useLatestJob } from './useLatestJob'

interface ConnectProps {
  makeGitHub(token: string): GitHub
  /** 쓰던 토큰이 만료돼서 다시 묻는 것인지 */
  expired: boolean
  onConnected(gh: GitHub, repos: Repo[]): void
  /** 새 토큰 없이 하던 편집으로 돌아간다. 돌아갈 편집이 없으면 없다 */
  onClose?(): void
}

export function Connect({ makeGitHub, expired, onConnected, onClose }: ConnectProps) {
  const startJob = useLatestJob()
  const fieldId = useId()
  // 값을 state로 다루면 React가 토큰을 HTML의 value 속성에도 적는다
  const field = useRef<HTMLInputElement>(null)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<unknown>(() => (expired ? new AuthError() : null))

  const close = useBackToClose(onClose !== undefined, () => {
    // 확인하던 토큰은 버린다. 늦게 나온 결과가 편집 중인 화면을 바꾸면 안 된다
    startJob()
    onClose?.()
  })

  async function connect() {
    const isStale = startJob()
    const token = field.current!.value.trim()
    setChecking(true)
    setError(null)
    try {
      // 헤더에 넣을 수 없는 글자면 fetch가 던지고, 그러면 인터넷 문제로 보인다
      if (!/^[\x21-\x7e]+$/.test(token)) throw new AuthError()
      const gh = makeGitHub(token)
      const repos = await gh.listRepos()
      if (isStale()) return
      // 폰에 저장하지 못해도 맞는 토큰이니 이번에는 그대로 쓴다. 다음에 열 때 다시 묻는다
      await setToken(token).catch(() => {})
      // 쓰던 코드를 브라우저가 지우지 않게 부탁한다. 사용자에게 묻는 브라우저도 있어 답은 기다리지 않는다
      void navigator.storage?.persist?.().catch(() => {})
      if (!isStale()) onConnected(gh, repos)
    } catch (e) {
      if (isStale()) return
      // 틀린 토큰이 남아 있으면 새로 붙여넣은 토큰이 그 뒤에 이어진다
      if (e instanceof AuthError) field.current!.value = ''
      setError(e)
      setChecking(false)
    }
  }

  return (
    <main className="connect">
      <h1>깃허브에 연결</h1>
      <p>이 폰에서 코드를 고치고 바로 커밋할 수 있어요.</p>
      <ol className="connect-steps">
        <li>
          <h2>깃허브에서 토큰 만들기</h2>
          <p>
            고칠 레포만 고르고, Contents와 Pull requests를 Read and write로 바꿔 주세요. 만료일은 짧게 잡으세요.
          </p>
          <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">
            토큰 만들러 가기
          </a>
        </li>
        <li>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void connect()
            }}
          >
            <label htmlFor={fieldId}>만든 토큰 붙여넣기</label>
            <input id={fieldId} ref={field} type="password" autoComplete="off" required />
            {error !== null && (
              <Notice text={errorText(error)} onRetry={error instanceof AuthError ? undefined : () => void connect()} />
            )}
            <button type="submit" className="primary" disabled={checking}>
              연결하기
            </button>
            {checking && <p role="status">확인하는 중이에요</p>}
          </form>
          <p>토큰은 이 폰에만 저장돼요.</p>
        </li>
      </ol>
      {onClose && (
        <button type="button" onClick={close}>
          편집으로 돌아가기
        </button>
      )}
    </main>
  )
}
