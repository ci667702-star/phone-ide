import { cursorLineBoundaryForward, deleteCharBackward, undo } from '@codemirror/commands'
import { ensureSyntaxTree, indentUnit, language } from '@codemirror/language'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { createEvent, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { createEditorState, Editor } from './Editor'
import { KeyBar } from './KeyBar'

let views: EditorView[] = []
afterEach(() => {
  views.forEach((v) => v.destroy())
  views = []
})

function open(path: string, text: string, onChange: (text: string) => void = () => {}) {
  const view = new EditorView({ state: createEditorState(path, text, onChange), parent: document.body })
  views.push(view)
  return view
}

function paste(view: EditorView, text: string) {
  const event = createEvent.paste(view.contentDOM)
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: (type: string) => (type === 'text/plain' ? text : '') },
  })
  fireEvent(view.contentDOM, event)
}

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const cursor = (view: EditorView) => view.state.selection.main.head

describe('줄바꿈', () => {
  test.each([
    ['CRLF 유지', 'a\r\nb\r\n', 'xa\r\nb\r\n'],
    ['섞인 줄바꿈 유지', 'a\r\nb\n', 'xa\r\nb\n'],
    ['LF 유지', 'a\nb\n', 'xa\nb\n'],
  ])('%s', (_, text, expected) => {
    const onChange = vi.fn()
    const view = open('a.txt', text, onChange)
    view.dispatch({ changes: { from: 0, insert: 'x' } })
    expect(onChange).toHaveBeenLastCalledWith(expected)
  })

  test.each([
    ['CRLF 파일에 LF를 붙여넣기', 'a\r\n', '1\n2\r3\r\n', '1\r\n2\r\n3\r\na\r\n'],
    ['LF 파일에 CRLF를 붙여넣기', 'a\n', '1\r\n2\r3\n', '1\n2\n3\na\n'],
  ])('%s', (_, text, pasted, expected) => {
    const onChange = vi.fn()
    paste(open('a.txt', text, onChange), pasted)
    expect(onChange).toHaveBeenLastCalledWith(expected)
  })
})

test('BOM으로 시작하는 파일은 BOM을 빼고 보여주고, 저장할 글에는 맨 앞에 도로 붙인다', () => {
  const onChange = vi.fn()
  const view = open('A.java', '\uFEFFclass A {}\r\n', onChange)
  expect(view.state.sliceDoc()).toBe('class A {}\r\n')
  expect(onChange).not.toHaveBeenCalled()
  view.dispatch({ changes: { from: 0, insert: 'x' } })
  expect(onChange).toHaveBeenLastCalledWith('\uFEFFxclass A {}\r\n')
  view.dispatch({ changes: { from: 0, to: 1 } })
  expect(onChange).toHaveBeenLastCalledWith('\uFEFFclass A {}\r\n')
})

describe('줄바꿈이 섞인 파일의 줄 끝', () => {
  function mixed(text = 'ab\r\nc\n') {
    const onChange = vi.fn()
    const view = open('a.txt', text, onChange)
    const put = (anchor: number) => view.dispatch({ selection: { anchor }, userEvent: 'select.pointer' })
    const type = (s: string) => view.dispatch(view.state.replaceSelection(s), { userEvent: 'input.type' })
    return { view, onChange, put, type }
  }

  test('줄 끝을 눌러 친 글자는 \\r 앞에 들어간다', () => {
    const { onChange, put, type } = mixed()
    put(3)
    type('x')
    expect(onChange).toHaveBeenLastCalledWith('abx\r\nc\n')
  })

  test('커서가 이미 줄 끝에 있을 때 다시 눌러도 다음 줄로 가지 않는다', () => {
    const { view, put } = mixed()
    put(2)
    put(3)
    expect(cursor(view)).toBe(2)
  })

  test('End 키', () => {
    const { view, onChange, type } = mixed()
    cursorLineBoundaryForward(view)
    expect(cursor(view)).toBe(2)
    cursorLineBoundaryForward(view)
    expect(cursor(view)).toBe(2)
    type('x')
    expect(onChange).toHaveBeenLastCalledWith('abx\r\nc\n')
  })

  test('기호줄의 →는 다음 줄 처음으로, ←는 보이는 줄 끝으로', () => {
    const { view, put } = mixed()
    put(2)
    render(<KeyBar view={view} />)
    press('오른쪽으로')
    expect(cursor(view)).toBe(4)
    press('왼쪽으로')
    expect(cursor(view)).toBe(2)
  })

  test('키보드의 → 키도 다음 줄로 간다', () => {
    const { view, put } = mixed()
    put(2)
    fireEvent.keyDown(view.contentDOM, { key: 'ArrowRight', keyCode: 39 })
    expect(cursor(view)).toBe(4)
  })

  test('줄 끝의 Backspace는 보이는 글자를 지운다', () => {
    const { view, onChange, put } = mixed()
    put(3)
    deleteCharBackward(view)
    expect(onChange).toHaveBeenLastCalledWith('a\r\nc\n')
  })

  test('마지막 줄이 홀로 있는 \\r로 끝나는 파일', () => {
    const { view, onChange, put, type } = mixed('a\nb\r')
    put(view.state.doc.length)
    expect(cursor(view)).toBe(3)
    render(<KeyBar view={view} />)
    press('오른쪽으로')
    expect(cursor(view)).toBe(3)
    type('x')
    expect(onChange).toHaveBeenLastCalledWith('a\nbx\r')
  })

  test('커서를 고쳐도 위아래 이동이 기억하는 열은 남는다', () => {
    const { view } = mixed()
    view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(3, -1, undefined, 80)]) })
    expect(cursor(view)).toBe(2)
    expect(view.state.selection.main.goalColumn).toBe(80)
  })

  test('선택 영역은 그대로 둔다', () => {
    const { view } = mixed()
    view.dispatch({ selection: { anchor: 0, head: 3 } })
    expect(view.state.selection.main.head).toBe(3)
  })

  test('다음 줄 처음의 Backspace는 \\r까지 지워 두 줄을 잇고, 되돌리면 그대로 돌아온다', () => {
    const { view, onChange, put } = mixed()
    put(4)
    deleteCharBackward(view)
    expect(onChange).toHaveBeenLastCalledWith('abc\n')
    expect(cursor(view)).toBe(2)
    undo(view)
    expect(view.state.sliceDoc()).toBe('ab\r\nc\n')
  })

  test('보이는 줄 끝부터 다음 줄 처음까지 골라 지우고 되돌리기', () => {
    const { view, onChange } = mixed()
    view.dispatch({ selection: { anchor: 2, head: 4 } })
    deleteCharBackward(view)
    expect(onChange).toHaveBeenLastCalledWith('abc\n')
    expect(cursor(view)).toBe(2)
    undo(view)
    expect(view.state.sliceDoc()).toBe('ab\r\nc\n')
  })

  test('줄바꿈만 골라 다른 글자로 바꿔도 \\r이 줄 가운데 남지 않는다', () => {
    const { view, onChange, type } = mixed()
    view.dispatch({ selection: { anchor: 3, head: 4 } })
    type('x')
    expect(onChange).toHaveBeenLastCalledWith('abxc\n')
    expect(cursor(view)).toBe(3)
  })

  test('열 때부터 줄 가운데 있던 \\r은 그대로 둔다', () => {
    const { onChange, put, type } = mixed('a\rb\r\nc\n')
    put(0)
    type('x')
    expect(onChange).toHaveBeenLastCalledWith('xa\rb\r\nc\n')
  })

  test.each([
    ['LF 파일', 'ab\nc\n', 'abx\nc\n', 3],
    ['CRLF 파일', 'ab\r\nc\r\n', 'abx\r\nc\r\n', 3],
  ])('%s은 그대로 동작한다', (_, text, expected, nextLine) => {
    const { view, onChange, put, type } = mixed(text)
    put(2)
    render(<KeyBar view={view} />)
    press('오른쪽으로')
    expect(cursor(view)).toBe(nextLine)
    press('왼쪽으로')
    expect(cursor(view)).toBe(2)
    type('x')
    expect(onChange).toHaveBeenLastCalledWith(expected)
  })
})

describe('들여쓰기 단위', () => {
  test.each([
    ['탭', 'A.java', 'class A {\n\tint x;\n}', '\t'],
    ['공백 2칸', 'A.java', 'class A {\n  int x;\n}', '  '],
    ['공백 4칸', 'a.js', 'if (a) {\n    b()\n}', '    '],
    ['CRLF 파일', 'a.js', 'if (a) {\r\n    b()\r\n}', '    '],
    ['Javadoc 줄은 건너뛴다', 'A.java', '/**\n * 설명\n */\nclass A {\n    int x;\n}', '    '],
    ['공백만 있는 줄은 건너뛴다', 'a.js', 'a\n    \n\tb', '\t'],
    ['못 찾으면 자바는 4칸', 'A.JAVA', 'class A {}', '    '],
    ['못 찾으면 나머지는 2칸', 'a.js', 'a()', '  '],
    ['2칸도 4칸도 아니면 기본값', 'a.js', 'a(b,\n        c)', '  '],
  ])('%s', (_, path, text, unit) => {
    expect(createEditorState(path, text, () => {}).facet(indentUnit)).toBe(unit)
  })
})

describe('언어', () => {
  test.each([
    ['A.java', 'java'],
    ['a.JS', 'javascript'],
    ['a.mjs', 'javascript'],
    ['a.cjs', 'javascript'],
    ['a.jsx', 'javascript'],
    ['a.ts', 'typescript'],
    ['a.tsx', 'typescript'],
    ['a.html', 'html'],
    ['a.HTM', 'html'],
    ['a.css', 'css'],
    ['a.md', undefined],
    ['gradlew', undefined],
    ['java', undefined],
  ])('%s', (path, name) => {
    expect(createEditorState(path, '', () => {}).facet(language)?.name).toBe(name)
  })

  test.each([
    ['a.jsx', 'const a = <b />', 'JSXElement'],
    ['a.tsx', 'const a: A = <b />', 'JSXElement'],
    ['a.tsx', 'const a: A = <b />', 'TypeAnnotation'],
    ['a.ts', 'const a: A = 1', 'TypeAnnotation'],
  ])('%s 문법: %s → %s', (path, text, node) => {
    const state: EditorState = createEditorState(path, text, () => {})
    expect(ensureSyntaxTree(state, text.length, 1000)?.toString()).toContain(node)
  })
})

describe('태그를 저절로 닫지 않는다', () => {
  // 키보드로 친 글자가 거치는 길: inputHandler가 먼저 보고, 아무도 안 가져가면 그대로 넣는다
  function typeKey(view: EditorView, text: string) {
    const { from, to } = view.state.selection.main
    const insert = () => view.state.update(view.state.replaceSelection(text), { userEvent: 'input.type' })
    const handled = view.state.facet(EditorView.inputHandler).some((handle) => handle(view, from, to, text, insert))
    if (!handled) view.dispatch(insert())
  }

  test.each([
    ['a.html', '<div', '>'],
    ['a.html', '<div><', '/'],
    ['a.jsx', 'const a = <div', '>'],
    ['a.jsx', 'const a = <div><', '/'],
    ['a.tsx', 'const a = <div', '>'],
    ['a.tsx', 'const a = <div><', '/'],
  ])('%s: %s 뒤에 %s', (path, before, key) => {
    const view = open(path, before)
    view.dispatch({ selection: { anchor: before.length } })
    typeKey(view, key)
    expect(view.state.sliceDoc()).toBe(before + key)
  })

  test('HTML 안의 script와 style, JSX의 문법 강조는 그대로다', () => {
    const tokens = (path: string, text: string, kind: string) =>
      Array.from(open(path, text).contentDOM.querySelectorAll(`.tok-${kind}`), (e) => e.textContent)
    const page = '<style>a { color: red }</style>\n<script>const x = 1</script>'
    expect(tokens('a.html', page, 'keyword')).toContain('const')
    expect(tokens('a.html', page, 'propertyName')).toContain('color')
    expect(tokens('a.jsx', 'const a = <div />', 'keyword')).toContain('const')
    expect(tokens('a.tsx', 'const a: number = <div />', 'typeName')).toContain('number')
  })
})

describe('Editor', () => {
  function setup(props: { path?: string; text?: string; strict?: boolean } = {}) {
    let view: EditorView | null = null
    const onView = vi.fn((v: EditorView | null) => (view = v))
    const onChange = vi.fn()
    const element = (path: string, text: string, change = onChange) => {
      const editor = <Editor path={path} text={text} onChange={change} onView={onView} />
      return props.strict ? <StrictMode>{editor}</StrictMode> : editor
    }
    const result = render(element(props.path ?? 'A.java', props.text ?? 'class A {}'))
    return { ...result, element, onView, onChange, view: () => view! }
  }

  test('편집 화면의 속성: 이름, 자동 대문자와 맞춤법 검사 끄기, 16px, 문법 클래스', () => {
    const { view } = setup()
    const content = screen.getByRole('textbox', { name: '코드 편집기' })
    expect(content).toBe(view().contentDOM)
    expect(content.getAttribute('autocapitalize')).toBe('off')
    expect(content.getAttribute('autocorrect')).toBe('off')
    expect(content.getAttribute('spellcheck')).toBe('false')
    expect(getComputedStyle(view().dom).fontSize).toBe('16px')
    expect(content.querySelector('.tok-keyword')?.textContent).toBe('class')
  })

  test('text만 바뀌면 문서와 커서를 그대로 두고, 최신 onChange를 부른다', () => {
    const { view, rerender, element, onView, onChange } = setup()
    const first = view()
    first.dispatch({ changes: { from: 0, insert: 'x' }, selection: { anchor: 1 } })
    const latest = vi.fn()

    rerender(element('A.java', '다른 내용', latest))
    expect(view()).toBe(first)
    expect(first.state.sliceDoc()).toBe('xclass A {}')
    expect(cursor(first)).toBe(1)
    expect(onView).toHaveBeenCalledTimes(1)

    first.dispatch({ changes: { from: 0, insert: 'y' } })
    expect(latest).toHaveBeenLastCalledWith('yxclass A {}')
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  test('path가 바뀌면 새 문서를 열고, 없어질 때 onView(null)', () => {
    const { view, rerender, element, onView, unmount } = setup()
    const first = view()
    rerender(element('B.java', 'class B {}'))
    expect(view()).not.toBe(first)
    expect(view().state.sliceDoc()).toBe('class B {}')
    expect(onView.mock.calls.map(([v]) => v === null)).toEqual([false, true, false])

    unmount()
    expect(onView).toHaveBeenLastCalledWith(null)
  })

  test('StrictMode에서도 편집기는 하나만 남는다', () => {
    const { view, container } = setup({ strict: true })
    expect(container.querySelectorAll('.cm-editor')).toHaveLength(1)
    expect(container.contains(view().dom)).toBe(true)
  })
})

describe('기호줄', () => {
  function bar(path: string, text: string, anchor = 0, head = anchor) {
    const view = open(path, text)
    view.dispatch({ selection: EditorSelection.single(anchor, head) })
    render(<KeyBar view={view} />)
    return view
  }

  test('정해진 순서와 이름', () => {
    bar('a.js', '')
    const toolbar = screen.getByRole('toolbar', { name: '기호' })
    expect(toolbar.className).toBe('keybar')
    const buttons = screen.getAllByRole('button')
    expect(buttons.map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
      '들여쓰기', '{', '}', '(', ')', ';', '"', '왼쪽으로', '오른쪽으로', '되돌리기',
    ])
    expect(buttons.every((b) => b.className === 'keybar-key' && b.getAttribute('type') === 'button')).toBe(true)
  })

  test.each(['{', '}', '(', ')', ';', '"'])('%s는 커서 위치에 한 글자를 넣는다', (key) => {
    const view = bar('a.js', 'ab', 1)
    press(key)
    expect(view.state.sliceDoc()).toBe(`a${key}b`)
    expect(cursor(view)).toBe(2)
  })

  test('기호는 선택한 글자를 바꾼다', () => {
    const view = bar('a.js', 'abc', 0, 2)
    press(';')
    expect(view.state.sliceDoc()).toBe(';c')
  })

  test('}를 넣으면 키보드로 친 것처럼 줄이 다시 들여써진다', () => {
    const text = 'class A {\n    int x;\n    '
    const view = bar('A.java', text, text.length)
    press('}')
    expect(view.state.sliceDoc()).toBe('class A {\n    int x;\n}')
  })

  test('Tab: 선택이 없으면 커서에 들여쓰기 한 단위', () => {
    const view = bar('A.java', 'ab', 1)
    press('들여쓰기')
    expect(view.state.sliceDoc()).toBe('a    b')
    expect(cursor(view)).toBe(5)
  })

  test('Tab: 선택이 있으면 선택한 줄들을 들여쓴다', () => {
    const view = bar('a.js', 'a\nb\nc', 0, 3)
    press('들여쓰기')
    expect(view.state.sliceDoc()).toBe('  a\n  b\nc')
  })

  test('←와 →는 커서를 한 칸 옮기고 ↶는 되돌린다', () => {
    const view = bar('a.js', 'abc', 1)
    press('오른쪽으로')
    expect(cursor(view)).toBe(2)
    press('왼쪽으로')
    expect(cursor(view)).toBe(1)
    press('{')
    press('되돌리기')
    expect(view.state.sliceDoc()).toBe('abc')
  })

  test('기호줄을 눌러도 키보드가 닫히지 않고, 닫힌 키보드를 열지도 않는다', () => {
    const view = bar('a.js', '')
    const focus = vi.spyOn(view, 'focus')
    for (const button of screen.getAllByRole('button')) {
      expect(fireEvent.pointerDown(button)).toBe(false)
      expect(fireEvent.mouseDown(button)).toBe(false)
      fireEvent.click(button)
    }
    expect(focus).not.toHaveBeenCalled()
    expect(view.hasFocus).toBe(false)
  })

  test('view가 없으면 모든 키가 꺼진다', () => {
    render(<KeyBar view={null} />)
    expect(screen.getAllByRole<HTMLButtonElement>('button').every((b) => b.disabled)).toBe(true)
  })
})

describe('키보드가 열릴 때 커서 줄', () => {
  afterEach(() => vi.restoreAllMocks())

  /** 0에서 시작하는 편집기에, cursorTop 자리의 커서. resize는 높이를 바꾸고 CodeMirror가 다시 재게 한다 */
  function editor({ cursorTop, focused = true }: { cursorTop: number; focused?: boolean }) {
    const view = open('a.txt', 'a\nb\n')
    let height = 600
    // 화면 밖이라고 보면 CodeMirror가 재다 만다
    vi.spyOn(view.dom, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 360, height))
    vi.spyOn(view.scrollDOM, 'clientHeight', 'get').mockImplementation(() => height)
    vi.spyOn(view.scrollDOM, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 360, height))
    vi.spyOn(view, 'coordsAtPos').mockReturnValue({ left: 0, right: 0, top: cursorTop, bottom: cursorTop + 20 })
    vi.spyOn(view, 'hasFocus', 'get').mockReturnValue(focused)
    const scroll = vi.spyOn(EditorView, 'scrollIntoView')
    const resize = (next: number) => {
      height = next
      // 화면이 없는 곳에서는 저절로 재지 않는다
      ;(view as unknown as { measure(): void }).measure()
    }
    resize(600)
    return { scroll, resize }
  }

  test('편집기가 낮아지면, 보이던 커서를 따라간다', () => {
    const { scroll, resize } = editor({ cursorTop: 500 })
    expect(scroll).not.toHaveBeenCalled()
    resize(300)
    expect(scroll).toHaveBeenCalledExactlyOnceWith(0)
  })

  test.each([
    ['커서를 위로 지나쳐 보고 있었으면', { cursorTop: -100 }],
    ['커서를 아래에 두고 보고 있었으면', { cursorTop: 700 }],
    ['초점이 없으면', { cursorTop: 500, focused: false }],
  ])('%s 그대로 둔다', (_, at) => {
    const { scroll, resize } = editor(at)
    resize(300)
    expect(scroll).not.toHaveBeenCalled()
  })

  test('편집기가 높아질 때는 그대로 둔다', () => {
    const { scroll, resize } = editor({ cursorTop: 500 })
    resize(800)
    expect(scroll).not.toHaveBeenCalled()
  })
})
