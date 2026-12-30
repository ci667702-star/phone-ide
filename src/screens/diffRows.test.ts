import { diffRows, type DiffRow } from './diffRows'

const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `${from + i}\n`).join('')

function rows(baseText: string | null, text: string): DiffRow[] | null {
  return diffRows({ repo: 'me/app', branch: 'main', path: 'A.java', mode: '100644', baseText, text })
}

/** 화면에 보이는 대로. 번호, 기호, 내용 */
const shown = (baseText: string | null, text: string) =>
  rows(baseText, text)?.map(({ number, sign, text }) => `${number ?? ''}${sign}${text}`)

test('바뀐 줄과 앞뒤 3줄을 보여준다. 지운 줄은 옛 번호, 나머지는 새 번호다', () => {
  expect(shown(lines(1, 9), `0\n${lines(1, 4)}${lines(6, 9)}`)).toEqual([
    '1+0',
    '2 1',
    '3 2',
    '4 3',
    '5 4',
    '5-5',
    '6 6',
    '7 7',
    '8 8',
  ])
})

test('멀리 떨어진 곳은 나눠서 보여주고, 어디서 건너뛰는지 표시한다', () => {
  const found = rows(lines(1, 20), `X\n${lines(2, 19)}Y\n`)!
  expect(found.map((row) => row.number)).toEqual([1, 1, 2, 3, 4, 17, 18, 19, 20, 20])
  expect(found.map((row) => row.afterGap)).toEqual([false, false, false, false, false, true, false, false, false, false])
})

test('새 파일은 모든 줄이 추가된 줄이고, 빈 새 파일은 줄이 없다', () => {
  expect(shown(null, 'a\n\nb\n')).toEqual(['1+a', '2+', '3+b'])
  expect(shown(null, '')).toEqual([])
})

test('파일 끝에 줄바꿈이 없으면 그 줄 아래에 알린다', () => {
  expect(shown('a\nb', 'a\nb\n')).toEqual(['1 a', '2-b', '파일 끝에 줄바꿈이 없어요', '2+b'])
})

test('CRLF 파일도 고친 줄만 바뀐 줄이다', () => {
  expect(rows('a\r\nb\r\n', 'a\r\nB\r\n')!.map((row) => row.sign)).toEqual([' ', '-', '+'])
})

test('1초 안에 비교하지 못하면 null', () => {
  let now = 0
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += 1001))
  expect(rows('a\nb\nc\n', 'c\nb\na\n')).toBeNull()
  clock.mockRestore()
  expect(rows('a\nb\nc\n', 'c\nb\na\n')).not.toBeNull()
})
