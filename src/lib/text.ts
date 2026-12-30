/** 텍스트 파일이 아니면(NUL이 있거나 UTF-8이 아니면) null */
export function decodeBase64Text(b64: string): string | null {
  // atob은 깃허브가 넣은 줄바꿈을 알아서 건너뛴다
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
  if (bytes.includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return null
  }
}

export function encodeBase64Text(text: string): string {
  const bytes = new TextEncoder().encode(text)
  return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))
}

/** 모든 줄이 CRLF일 때만 '\r\n' */
export function detectEol(text: string): '\r\n' | '\n' {
  return text.includes('\r\n') && !/(^|[^\r])\n/.test(text) ? '\r\n' : '\n'
}
