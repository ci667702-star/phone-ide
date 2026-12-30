// 줄바꿈이 섞인 파일은 '\n'으로만 줄을 나눠서, CRLF 줄의 '\r'이 줄 끝의 보이지 않는 글자로 남는다
import { cursorCharRight } from '@codemirror/commands'
import { EditorSelection, EditorState, Prec, type Extension } from '@codemirror/state'
import { keymap, type EditorView } from '@codemirror/view'

/** → 한 칸. 줄 끝의 '\r' 앞에서는 다음 줄로 간다(그냥 옮기면 아래 필터가 되돌려 놓아 갇힌다) */
export function cursorRight(view: EditorView): boolean {
  const { main, ranges } = view.state.selection
  const line = view.state.doc.lineAt(main.head)
  const beforeCR = ranges.length === 1 && main.empty && main.head === line.to - 1 && line.text.endsWith('\r')
  if (!beforeCR || line.number === view.state.doc.lines) return cursorCharRight(view)
  view.dispatch({ selection: { anchor: line.to + 1 }, scrollIntoView: true, userEvent: 'select' })
  return true
}

// 커서가 '\r' 뒤에 놓이면 앞으로 당긴다. 거기서 친 글자는 '\r'과 '\n' 사이에 들어간다
const restBeforeCR = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection && !tr.docChanged) return tr
  let moved = false
  const ranges = tr.newSelection.ranges.map((range) => {
    const line = tr.newDoc.lineAt(range.head)
    if (!range.empty || range.head !== line.to || !line.text.endsWith('\r')) return range
    moved = true
    return EditorSelection.cursor(range.head - 1, range.assoc, range.bidiLevel ?? undefined, range.goalColumn)
  })
  if (!moved) return tr
  return [tr, { selection: EditorSelection.create(ranges, tr.newSelection.mainIndex), sequential: true }]
})

export const trailingCR: Extension = [restBeforeCR, Prec.high(keymap.of([{ key: 'ArrowRight', run: cursorRight }]))]
