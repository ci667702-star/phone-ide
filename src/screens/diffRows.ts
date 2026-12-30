import { structuredPatch } from 'diff'
import type { Draft } from '../store/db'

export interface DiffRow {
  /** 더한 줄은 '+', 지운 줄은 '-', 그대로인 줄은 ' '. 빈 글자면 줄이 아니라 앞줄에 대한 설명이다 */
  sign: '+' | '-' | ' ' | ''
  /** 새 파일의 줄 번호. 지운 줄은 옛 파일의 번호다 */
  number: number | null
  text: string
  /** 앞 행과의 사이에 그대로인 줄을 건너뛰었는지 */
  afterGap: boolean
}

/** 바뀐 줄과 앞뒤 3줄. 바뀐 곳이 너무 많아 1초 안에 비교하지 못하면 null */
export function diffRows({ path, baseText, text }: Draft): DiffRow[] | null {
  const patch = structuredPatch(path, path, baseText ?? '', text, undefined, undefined, { context: 3, timeout: 1000 })
  if (!patch) return null
  return patch.hunks.flatMap(({ oldStart, newStart, lines }, hunk) => {
    let oldNumber = oldStart
    let newNumber = newStart
    return lines.map((line, i): DiffRow => {
      const afterGap = hunk > 0 && i === 0
      const text = line.slice(1)
      switch (line[0]) {
        case '+':
          return { sign: '+', number: newNumber++, text, afterGap }
        case '-':
          return { sign: '-', number: oldNumber++, text, afterGap }
        case '\\':
          return { sign: '', number: null, text: '파일 끝에 줄바꿈이 없어요', afterGap }
        default:
          oldNumber++
          return { sign: ' ', number: newNumber++, text, afterGap }
      }
    })
  })
}
