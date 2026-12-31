import { EditorView } from '@codemirror/view'
import { createEditorState } from './Editor'

let views: EditorView[] = []
afterEach(() => {
  views.forEach((v) => v.destroy())
  views = []
})

function open(text: string) {
  const view = new EditorView({ state: createEditorState('a.java', text, () => {}), parent: document.body })
  views.push(view)
  return view
}

const lines = (view: EditorView) => [...view.contentDOM.querySelectorAll<HTMLElement>('.cm-line')]
const hang = (view: EditorView) => lines(view)[0].style.getPropertyValue('--hang')

describe('꺾인 줄의 들여쓰기', () => {
  test.each([
    ['네 칸 들여쓴 줄', '    int a;', '6'],
    ['들여쓰지 않은 줄', 'int a;', '2'],
    ['16칸까지만 따라간다', `${' '.repeat(24)}int a;`, '18'],
    ['앞이 탭인 줄은 그대로 둔다', '\tint a;', ''],
    ['공백 뒤에 탭이 있어도 그대로 둔다', '  \tint a;', ''],
    ['글자 뒤에 탭이 있어도 그대로 둔다', '    int a;\t// 가', ''],
  ])('%s', (_, text, expected) => {
    expect(hang(open(text))).toBe(expected)
  })

  test('들여쓰기를 고치면 따라간다', () => {
    const view = open('int a;')
    view.dispatch({ changes: { from: 0, insert: '    ' } })
    expect(hang(view)).toBe('6')
    view.dispatch({ changes: { from: 0, insert: '\t' } })
    expect(hang(view)).toBe('')
  })

  // 안드로이드에서 줄의 속성을 건드리거나 줄을 새로 만들면 한글 조합이 끊긴다
  test('줄 끝에 글자를 쳐도 그 줄은 그대로 두고 속성도 건드리지 않는다', () => {
    const view = open('    int a;')
    const [line] = lines(view)
    const observer = new MutationObserver(() => {})
    observer.observe(line, { attributes: true, attributeFilter: ['style'] })
    view.dispatch({ changes: { from: view.state.doc.length, insert: ' // 가' }, userEvent: 'input.type' })
    expect(observer.takeRecords()).toEqual([])
    expect(lines(view)[0]).toBe(line)
    expect(lines(view)[0].textContent).toBe('    int a; // 가')
    expect(hang(view)).toBe('6')
    observer.disconnect()
  })
})
