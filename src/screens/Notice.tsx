import { ApiError, AuthError, NetworkError } from '../github/client'

export function errorText(error: unknown): string {
  if (error instanceof AuthError) return '토큰이 맞지 않거나 만료됐어요'
  if (error instanceof NetworkError) return '인터넷에 연결할 수 없어요'
  if (error instanceof ApiError) {
    const text = `깃허브 요청에 실패했어요 (${error.status})`
    return [403, 404].includes(error.status) ? `${text}. 토큰이 이 레포를 허용하는지 확인해 주세요` : text
  }
  return '문제가 생겼어요'
}

/** onRetry가 없으면 다시 해도 소용없는 문제다 */
export function Notice({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <div className="notice" role="alert">
      <p>{text}</p>
      {onRetry && (
        <button type="button" onClick={onRetry}>
          다시 시도
        </button>
      )}
    </div>
  )
}
