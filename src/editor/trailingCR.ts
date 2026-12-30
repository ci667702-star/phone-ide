// 줄바꿈이 섞인 파일은 '\n'으로만 줄을 나눠서, CRLF 줄의 '\r'이 줄 끝의 보이지 않는 글자로 남는다
import { cursorCharRight } from '@codemirror/commands'
import { ChangeSet, EditorSelection, EditorState, Prec, type Extension, type Transaction } from '@codemirror/state'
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

/** 이 변경이 줄을 합치면서 줄 가운데에 남긴 '\r'을 지우는 변경 */
function strandedCRs(tr: Transaction): ChangeSet {
  const stranded: { from: number; to: number }[] = []
  tr.changes.iterChangedRanges((fromA, toA, fromB) => {
    // '\r'은 남기고 그 뒤의 줄바꿈부터 바꾼 경우만 본다
    const before = tr.startState.doc.lineAt(fromA)
    if (toA === fromA || fromA !== before.to || !before.text.endsWith('\r')) return
    const cr = fromB - 1
    if (cr < tr.newDoc.lineAt(cr).to - 1) stranded.push({ from: cr, to: cr + 1 })
  })
  return ChangeSet.of(stranded, tr.newDoc.length)
}

// 남는 '\r'을 지우고, 커서가 줄 끝 '\r' 뒤에 놓이면 앞으로 당긴다. 거기서 친 글자는 '\r'과 '\n' 사이에 들어간다
const tidyCR = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection && !tr.docChanged) return tr
  const changes = strandedCRs(tr)
  const doc = changes.apply(tr.newDoc)
  const selection = tr.newSelection.map(changes)
  let moved = false
  const ranges = selection.ranges.map((range) => {
    const line = doc.lineAt(range.head)
    if (!range.empty || range.head !== line.to || !line.text.endsWith('\r')) return range
    moved = true
    return EditorSelection.cursor(range.head - 1, range.assoc, range.bidiLevel ?? undefined, range.goalColumn)
  })
  if (changes.empty && !moved) return tr
  return [tr, { changes, selection: EditorSelection.create(ranges, selection.mainIndex), sequential: true }]
})

export const trailingCR: Extension = [tidyCR, Prec.high(keymap.of([{ key: 'ArrowRight', run: cursorRight }]))]
