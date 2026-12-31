import { decodeBase64Text, detectEol, encodeBase64Text } from './text'

test('한글과 BOM이 왕복해도 같다', () => {
  const s = '\uFEFF// 안녕 👋\r\n'
  expect(decodeBase64Text(encodeBase64Text(s))).toBe(s)
})
test('한글은 UTF-8 바이트로 인코딩한다', () => expect(encodeBase64Text('한')).toBe('7ZWc'))
test('깃허브가 넣은 줄바꿈을 무시한다', () => expect(decodeBase64Text('aGVs\nbG8=\n')).toBe('hello'))
test('NUL이나 잘못된 UTF-8은 null', () => {
  expect(decodeBase64Text('AAE=')).toBeNull()
  expect(decodeBase64Text('//4=')).toBeNull()
})
test('줄바꿈 판별', () => {
  expect(detectEol('a\r\nb\r\n')).toBe('\r\n')
  expect(detectEol('a\r\nb\n')).toBe('\n')
  expect(detectEol('a')).toBe('\n')
  // 첫 글자가 줄바꿈이어도 CR 없는 줄로 센다
  expect(detectEol('\na\r\n')).toBe('\n')
})
