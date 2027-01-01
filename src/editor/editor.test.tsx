import {
  copyLineDown,
  copyLineUp,
  cursorGroupRight,
  cursorLineBoundaryForward,
  deleteCharBackward,
  deleteCharForward,
  deleteGroupBackward,
  deleteGroupForward,
  deleteLine,
  deleteToLineEnd,
  indentLess,
  indentSelection,
  insertNewlineAndIndent,
  isolateHistory,
  moveLineDown,
  moveLineUp,
  redo,
  selectAll,
  selectCharLeft,
  selectCharRight,
  undo,
} from '@codemirror/commands'
import { ensureSyntaxTree, indentUnit, language } from '@codemirror/language'
import { EditorSelection, EditorState, StateEffect, type ChangeSet, type Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { createEvent, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { createEditorState, Editor } from './Editor'
import { KeyBar } from './KeyBar'
import { cursorRight } from './trailingCR'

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

/** 복사하면 클립보드에 담기는 글 */
function copy(view: EditorView): string {
  let copied = ''
  view.focus()
  const event = createEvent.copy(view.contentDOM)
  Object.defineProperty(event, 'clipboardData', {
    value: { clearData: () => {}, setData: (_: string, text: string) => (copied = text) },
  })
  fireEvent(view.contentDOM, event)
  return copied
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

  test.each([
    ['앞에서 뒤로', 0, 3, 0, 2],
    ['뒤에서 앞으로', 3, 0, 2, 0],
    ['줄 끝에서 시작', 3, 5, 2, 5],
    ['\\r만', 2, 3, 2, 2],
  ])('선택의 끝도 \\r 앞에 선다: %s', (_, anchor, head, toAnchor, toHead) => {
    const { view } = mixed()
    view.dispatch({ selection: { anchor, head } })
    expect(view.state.selection.main).toMatchObject({ anchor: toAnchor, head: toHead })
  })

  const range = (view: EditorView) => [view.state.selection.main.anchor, view.state.selection.main.head]

  test('Shift+→와 Shift+←는 줄 끝을 한 번에 넘는다', () => {
    const { view, put } = mixed()
    put(1)
    const shift = (key: string, keyCode: number) =>
      fireEvent.keyDown(view.contentDOM, { key, keyCode, shiftKey: true })
    shift('ArrowRight', 39)
    expect(range(view)).toEqual([1, 2])
    shift('ArrowRight', 39)
    expect(range(view)).toEqual([1, 4])
    shift('ArrowLeft', 37)
    expect(range(view)).toEqual([1, 2])
  })

  test('Ctrl+→도 줄 끝에 갇히지 않는다', () => {
    const { view, put } = mixed()
    put(2)
    fireEvent.keyDown(view.contentDOM, { key: 'ArrowRight', keyCode: 39, ctrlKey: true })
    expect(cursor(view)).toBe(5)
    put(0)
    cursorGroupRight(view)
    expect(cursor(view)).toBe(2)
  })

  test('줄 끝까지 골라 복사해 붙여도 빈 줄이 늘지 않는다', () => {
    const { view, onChange, put } = mixed()
    view.dispatch({ selection: { anchor: 0, head: 3 } })
    const copied = copy(view)
    expect(copied).toBe('ab')
    put(view.state.doc.length)
    paste(view, copied)
    expect(onChange).toHaveBeenLastCalledWith('ab\r\nc\nab')
  })

  test('여러 줄을 복사하면 줄마다의 \r\n은 온전하고, 붙여도 빈 줄이 늘지 않는다', () => {
    const { view, put } = mixed('ab\r\ncd\r\ne\n')
    view.dispatch({ selection: { anchor: 0, head: 7 } })
    const copied = copy(view)
    expect(copied).toBe('ab\r\ncd')
    put(view.state.doc.length)
    paste(view, copied)
    expect(view.state.sliceDoc()).toBe('ab\r\ncd\r\ne\nab\ncd')
  })

  test('고르지 않고 복사한 줄을 붙이면 LF 파일처럼 한 줄이 늘어난다', () => {
    const { view, onChange, put } = mixed('ab\r\nc\n')
    put(1)
    const copied = copy(view)
    expect(copied).toBe('ab')
    paste(view, copied)
    expect(onChange).toHaveBeenLastCalledWith('ab\nab\r\nc\n')
  })

  test('줄 끝까지 골라 글을 치면 그 줄은 CRLF로 남는다', () => {
    const { view, onChange, type } = mixed()
    view.dispatch({ selection: { anchor: 0, head: 3 } })
    type('x')
    expect(onChange).toHaveBeenLastCalledWith('x\r\nc\n')
  })

  test.each([
    ['deleteToLineEnd', deleteToLineEnd, 1, 'a\r\nc\n'],
    ['낱말 지우기', deleteGroupForward, 0, '\r\nc\n'],
    ['Delete', deleteCharForward, 2, 'abc\n'],
    ['줄 끝의 deleteToLineEnd', deleteToLineEnd, 2, 'abc\n'],
    ['줄 끝의 앞 낱말 지우기', deleteGroupForward, 2, 'abc\n'],
    ['다음 줄 처음의 낱말 지우기', deleteGroupBackward, 4, 'abc\n'],
    ['Enter', insertNewlineAndIndent, 2, 'ab\n\r\nc\n'],
  ])('%s', (_, command, at, expected) => {
    const { view, put } = mixed()
    put(at)
    command(view)
    expect(view.state.sliceDoc()).toBe(expected)
    undo(view)
    expect(view.state.sliceDoc()).toBe('ab\r\nc\n')
    redo(view)
    expect(view.state.sliceDoc()).toBe(expected)
  })

  test('Delete 키', () => {
    const { view, onChange, put } = mixed()
    put(2)
    fireEvent.keyDown(view.contentDOM, { key: 'Delete', keyCode: 46 })
    expect(onChange).toHaveBeenLastCalledWith('abc\n')
  })

  // 화면 키보드는 DOM을 고치고, CodeMirror가 그것을 변경으로 옮긴다
  test.each([
    ['\\r만 지운 앞으로 지우기', { from: 2, to: 3 }, 'abc\n'],
    ['줄바꿈만 지운 뒤로 지우기', { from: 3, to: 4 }, 'abc\n'],
    ['\\r까지 바꾼 입력', { from: 1, to: 3, insert: '한' }, 'a한\r\nc\n'],
    ['\\r 뒤에 넣은 입력', { from: 3, insert: '한' }, 'ab한\r\nc\n'],
  ])('%s', (_, changes, expected) => {
    const { view, put } = mixed()
    put(2)
    view.dispatch({ changes, userEvent: 'input' })
    expect(view.state.sliceDoc()).toBe(expected)
  })

  // 브라우저가 DOM에서 두 줄을 합치면서 옮긴 줄의 \r을 버리기도 한다
  test('줄을 합치며 다음 줄의 \\r까지 잃은 변경', () => {
    const { view, put } = mixed('ab\r\ncd\r\ne\n')
    put(4)
    view.dispatch({ changes: { from: 3, to: 7, insert: 'cd' }, userEvent: 'delete.backward' })
    expect(view.state.sliceDoc()).toBe('abcd\r\ne\n')
  })

  test.each([
    ['내어쓰기', indentLess],
    ['다시 들여쓰기', indentSelection],
  ])('%s는 CRLF 빈 줄을 지우지 않는다', (_, command) => {
    const text = 'class A {\r\n    int a;\r\n\r\n    int b;\r\n}\n'
    const view = open('A.java', text)
    view.dispatch({ selection: { anchor: text.indexOf('int a'), head: text.indexOf('int b') } })
    command(view)
    expect(view.state.sliceDoc().split('\n')).toHaveLength(text.split('\n').length)
    expect(view.state.sliceDoc().match(/\r\n/g)).toHaveLength(4)
    view.dispatch({ selection: { anchor: view.state.doc.line(3).from } })
    command(view)
    expect(view.state.doc.line(3).text.endsWith('\r')).toBe(true)
  })

  test.each([
    ['내어쓰기', indentLess],
    ['다시 들여쓰기', indentSelection],
  ])('CRLF 빈 줄의 %s는 되돌릴 것을 남기지 않는다', (_, command) => {
    const onChange = vi.fn()
    const view = open('A.java', 'a\r\n\r\nb\n', onChange)
    view.dispatch({ selection: { anchor: 3 } })
    command(view)
    expect(onChange).not.toHaveBeenCalled()
    expect(undo(view)).toBe(false)
  })

  test.each([
    ['a.js', '  ', indentLess, ''],
    ['a.js', '    ', indentLess, '  '],
    ['a.java', '  ', indentLess, ''],
    ['a.txt', '    ', indentSelection, '    '],
  ])('%s의 공백 %j뿐인 CRLF 줄은 LF 줄처럼 바뀐다', (path, space, command, expected) => {
    const view = open(path, `a\r\n${space}\r\nb\n`)
    view.dispatch({ selection: { anchor: 3 } })
    command(view)
    expect(view.state.sliceDoc()).toBe(`a\r\n${expected}\r\nb\n`)
  })

  test.each([
    ['DOM에서 합치며 \\r을 잃은 변경', { from: 2, to: 6, insert: 'cd' }, 'abcd\r\ne\n'],
    ['LF 줄 끝부터 CRLF 줄 끝까지 골라 친 글자', { from: 2, to: 5, insert: 'x' }, 'abx\r\ne\n'],
  ])('LF 줄 끝에서 시작해도 아래 CRLF는 남는다: %s', (_, changes, expected) => {
    const { view } = mixed('ab\ncd\r\ne\n')
    view.dispatch({ changes, userEvent: 'input.type' })
    expect(view.state.sliceDoc()).toBe(expected)
  })

  test.each([false, true])('↑ 뒤에도 →는 한 번에 줄 끝을 넘는다 (Shift: %s)', (shift) => {
    const { view, put } = mixed('a long line\r\nab\r\nc\n')
    put(15)
    // 위아래 이동은 열을 기억해 둔다
    view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(15, -1, undefined, 80)]) })
    fireEvent.keyDown(view.contentDOM, { key: 'ArrowRight', keyCode: 39, shiftKey: shift })
    expect(cursor(view)).toBe(17)
  })

  test('파일 끝의 홀로 있는 \\r도 전체를 골라 지우면 없어진다', () => {
    const { view } = mixed('a\r\nb\nc\r')
    selectAll(view)
    deleteCharBackward(view)
    expect(view.state.sliceDoc()).toBe('')
  })

  test.each([
    ['\r\n', 'a\n\n\r\nc\n'],
    ['  \r\n', 'a\n\n  \r\nc\n'],
  ])('언어가 없는 파일의 CRLF 빈 줄 %j에서 Enter는 공백을 늘리지 않는다', (blank, expected) => {
    const { view, put } = mixed(`a\n${blank}c\n`)
    put(2 + blank.length - 2)
    insertNewlineAndIndent(view)
    expect(view.state.sliceDoc()).toBe(expected)
  })

  test.each([
    ['CRLF 줄 지우기', deleteLine, 'ab\r\ncd\r\ne\n', 4, 'ab\r\ne\n'],
    ['LF 줄 뒤의 CRLF 줄 지우기', deleteLine, 'ab\ncd\r\ne\n', 3, 'ab\ne\n'],
    ['마지막 줄 지우기', deleteLine, 'x\nab\r\ncd', 7, 'x\nab'],
    ['LF 줄을 CRLF 줄 아래로', moveLineDown, 'ab\ncd\r\ne\n', 0, 'cd\r\nab\ne\n'],
    ['CRLF 줄을 LF 줄 아래로', moveLineDown, 'ab\r\ncd\ne', 0, 'cd\nab\r\ne'],
    ['LF 줄을 CRLF 줄 위로', moveLineUp, 'ab\r\ncd\ne', 4, 'cd\nab\r\ne'],
    ['마지막 줄을 CRLF 줄 위로', moveLineUp, 'x\nab\r\ncd', 6, 'x\ncd\nab'],
    ['CRLF 줄을 위에 베끼기', copyLineUp, 'ab\r\nc\n', 0, 'ab\r\nab\r\nc\n'],
    ['CRLF 줄을 아래에 베끼기', copyLineDown, 'ab\r\nc\n', 0, 'ab\r\nab\r\nc\n'],
  ])('%s', (_, command, text, at, expected) => {
    const { view, put } = mixed(text)
    put(at)
    command(view)
    expect(view.state.sliceDoc()).toBe(expected)
  })

  test('마지막 빈 줄의 Backspace는 \\r까지 지운다', () => {
    const { view, put } = mixed('x\nab\r\n')
    put(view.state.doc.length)
    deleteCharBackward(view)
    expect(view.state.sliceDoc()).toBe('x\nab')
  })

  test.each([
    ['Delete', deleteCharForward, 1, 'ab\r\nc\n'],
    ['Backspace', deleteCharBackward, 2, 'ab\r\nc\n'],
    ['deleteToLineEnd', deleteToLineEnd, 0, '\r\nc\n'],
    ['줄 베끼기', copyLineDown, 0, 'a\rb\r\na\rb\r\nc\n'],
  ])('줄 가운데의 \\r은 보통 글자다: %s', (_, command, at, expected) => {
    const { view, put } = mixed('a\rb\r\nc\n')
    put(at)
    command(view)
    expect(view.state.sliceDoc()).toBe(expected)
  })

  // 같은 편집을 LF 사본에도 하고 견준다. 줄 가운데의 \r은 위에서 따로 본다
  test.each(['a.txt', 'a.js'])('무작위 편집의 결과가 LF 파일과 같고, 손대지 않은 줄의 줄바꿈은 그대로다: %s', (path) => {
    let seed = 1
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    const start = 'if (a) {\r\n  b  \r\n\r\n}\ncd ef\r\n\ngh\r\n'
    const commands = [
      deleteCharBackward, deleteCharForward, deleteGroupBackward, deleteGroupForward, deleteToLineEnd,
      insertNewlineAndIndent, deleteLine, moveLineUp, moveLineDown, copyLineUp, copyLineDown,
      indentLess, indentSelection, selectCharLeft, selectCharRight, undo, redo,
    ]
    // 모양이 다른 변경이 되돌리기에서 다르게 묶이지 않게 한다
    const apart = EditorState.transactionExtender.of(() => ({ annotations: isolateHistory.of('full') }))
    const endings = (doc: Text) => Array.from({ length: doc.lines }, (_, i) => doc.line(i + 1).text.endsWith('\r'))
    for (let run = 0; run < 60; run++) {
      let made: ChangeSet | undefined
      const make = (text: string) => {
        const state = createEditorState(path, text, () => {})
        const view = new EditorView({
          state: state.update({ effects: StateEffect.appendConfig.of(apart) }).state,
          parent: document.body,
          dispatchTransactions: (trs, target) => {
            target.update(trs)
            for (const tr of trs) if (tr.docChanged) made = made ? made.compose(tr.changes) : tr.changes
          },
        })
        views.push(view)
        return view
      }
      const view = make(start)
      const lf = make(start.replace(/\r\n/g, '\n'))
      /** LF 사본의 자리를 같은 줄, 같은 칸으로 옮긴다 */
      const at = (pos: number) => {
        const line = lf.state.doc.lineAt(pos)
        return view.state.doc.line(line.number).from + pos - line.from
      }
      for (let step = 0; step < 40; step++) {
        const length = lf.state.doc.length
        const kind = random(commands.length + 4)
        const head = random(length + 1)
        const anchor = random(2) ? head : random(length + 1)
        view.dispatch({ selection: { anchor: at(anchor), head: at(head) } })
        lf.dispatch({ selection: { anchor, head } })
        const from = random(length + 1)
        const to = from + random(Math.min(6, length - from + 1))
        const insert = ['', 'y'][random(2)]
        // 화면 키보드처럼 두 줄을 합친다. 브라우저가 옮긴 줄의 '\r'까지 버린다
        const upper = lf.state.doc.line(random(Math.max(1, lf.state.doc.lines - 1)) + 1)
        const lower = lf.state.doc.line(Math.min(lf.state.doc.lines, upper.number + 1))
        const cut = upper.to - random(Math.min(3, upper.length + 1))
        const edit = (target: EditorView, position: (pos: number) => number) => {
          made = undefined
          const type = (s: string) => target.dispatch(target.state.replaceSelection(s), { userEvent: 'input.type' })
          if (kind < commands.length) commands[kind](target)
          else if (kind === commands.length) type(['x', ' ', '한'][random(3)])
          else if (kind === commands.length + 1) type('')
          else if (kind === commands.length + 2)
            target.dispatch({ changes: { from: position(from), to: position(to), insert }, userEvent: 'input.type' })
          else {
            const moved = target.state.doc.line(lower.number)
            const changes = { from: position(cut), to: moved.to, insert: lower.text }
            target.dispatch({ changes, userEvent: 'input.type' })
          }
          return made as ChangeSet | undefined
        }
        const old = lf.state.doc
        const oldEndings = endings(view.state.doc)
        const before = seed
        edit(view, at)
        seed = before
        const changes = edit(lf, (pos) => pos)
        const where = `run ${run} step ${step} kind ${kind}: ${JSON.stringify([old.toString(), anchor, head, from, to, insert, cut, view.state.sliceDoc()])}`
        expect(view.state.sliceDoc().replace(/\r\n/g, '\n'), where).toBe(lf.state.sliceDoc())
        const mixedText = view.state.sliceDoc()
        for (const { anchor, head } of view.state.selection.ranges)
          for (const pos of [anchor, head]) expect(mixedText.slice(pos - 1, pos + 1), where).not.toBe('\r\n')
        const newEndings = endings(view.state.doc)
        // 치거나 화면 키보드처럼 고쳤으면, 지워지지 않은 줄바꿈도 그대로여야 한다.
        // '\n'부터 지우기만 한 것은 뺀다. 남는 '\n'이 앞줄의 것이 된다
        let tail = kind >= commands.length
        changes?.iterChanges((a, _, __, ___, added) => {
          if (!added.length && old.sliceString(a, a + 1) === '\n') tail = false
        })
        if (changes && tail)
          for (let n = 1; n < old.lines; n++) {
            const end = old.line(n).to
            let gone = false
            changes.iterChangedRanges((a, b) => (gone ||= a <= end && b > end))
            if (gone) continue
            const next = lf.state.doc.lineAt(changes.mapPos(end, 1)).number
            expect(newEndings[next - 1], `${where} newline ${n}`).toBe(oldEndings[n - 1])
          }
        for (let n = 1; n <= old.lines; n++) {
          const line = old.line(n)
          // 마지막 줄에는 줄바꿈이 없다
          if (n === old.lines || changes?.touchesRange(line.from, line.to)) continue
          const next = lf.state.doc.lineAt(changes ? changes.mapPos(line.from, 1) : line.from).number
          if (next < lf.state.doc.lines) expect(newEndings[next - 1], `${where} line ${n}`).toBe(oldEndings[n - 1])
        }
      }
      made = undefined
      while (undo(view));
      expect(view.state.sliceDoc()).toBe(start)
      view.destroy()
      lf.destroy()
      view.dom.remove()
      lf.dom.remove()
    }
  }, 60_000)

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

  test.each(['ab\nc', 'ab\r\nc', 'ab\r\nc\n'])('문서 끝에서는 →를 눌러도 그대로다: %j', (text) => {
    const { view, put } = mixed(text)
    put(view.state.doc.length)
    cursorRight(view)
    expect(cursor(view)).toBe(view.state.doc.length)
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
