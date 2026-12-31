// 줄바꿈이 섞인 파일은 '\n'으로만 줄을 나눠서, CRLF 줄의 '\r'이 줄 끝의 보이지 않는 글자로 남는다
import { cursorCharRight, selectCharRight } from '@codemirror/commands'
import { ChangeSet, EditorSelection, EditorState, Prec, Text, type Extension, type Transaction } from '@codemirror/state'
import { EditorView, keymap, type Command } from '@codemirror/view'

/** pos가 '\r'과 '\n' 사이인지 */
function insideCRLF(doc: Text, pos: number): boolean {
  const line = doc.lineAt(pos)
  return pos === line.to && line.number < doc.lines && line.text.endsWith('\r')
}

// 아래 필터가 '\r' 뒤로 가는 이동을 되돌려 놓아, 오른쪽으로 가는 명령은 줄 끝에 갇힌다. 그때는 다음 줄로 넘긴다
function overCR(command: Command, extend = false): Command {
  return (view) => {
    const before = view.state.selection
    const done = command(view)
    const { doc, selection } = view.state
    const { anchor, head } = selection.main
    if (!selection.eq(before) || selection.ranges.length > 1 || head === doc.length || !insideCRLF(doc, head + 1)) return done
    view.dispatch({
      selection: EditorSelection.single(extend ? anchor : head + 2, head + 2),
      scrollIntoView: true,
      userEvent: 'select',
    })
    return true
  }
}

export const cursorRight = overCR(cursorCharRight)

/** 이 거래가 '\r'과 '\n'을 떼어 놓은 곳을 바로잡는 변경 */
function repairs(tr: Transaction): ChangeSet {
  const fixes: { from: number; to?: number; insert?: string }[] = []
  tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
    const startsInside = insideCRLF(tr.startState.doc, fromA)
    const stranded = startsInside && tr.newDoc.sliceString(fromB, fromB + 1) !== '\n'
    // 마지막 줄이 된 CRLF 줄은 '\r'도 내려놓는다
    if (toB === tr.newDoc.length && inserted.toString().endsWith('\r')) fixes.push({ from: toB - 1, to: toB })
    // '\r'만 가져가고 '\n'을 남겼다. '\n'부터 지운 것은 줄을 통째로 지우거나 옮긴 것이라,
    // 앞의 '\r'이 남으면 '\r'의 수가 맞는다
    const takesCR =
      insideCRLF(tr.startState.doc, toA) &&
      !inserted.toString().includes('\r') &&
      (stranded || (toA > fromA && tr.startState.doc.sliceString(fromA, fromA + 1) !== '\n'))
    // 줄을 합쳤거나 '\r' 뒤에 글을 넣었으면, 줄 가운데 남은 '\r'을 지운다
    if (startsInside && (stranded || takesCR)) fixes.push({ from: fromB - 1, to: fromB })
    if (!takesCR) return
    // 보이는 줄 끝에서 앞으로 지우기는 '\r'만 지운다. 다음 줄과 합친다
    if (toA - fromA === 1 && inserted.length === 0) fixes.push({ from: toB, to: toB + 1 })
    else fixes.push({ from: toB, insert: '\r' })
  })
  return ChangeSet.of(fixes, tr.newDoc.length, '\n')
}

// 화면 키보드는 키 대신 DOM을 고치므로, 명령이 아니라 거래를 고친다. 되돌리기는 filter를 거치지 않는다
const keepCRLF = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection && !tr.docChanged) return tr
  const changes = repairs(tr)
  const doc = changes.apply(tr.newDoc)
  const selection = tr.newSelection.map(changes)
  let moved = false
  // 커서와 선택의 양 끝은 '\r' 앞에 선다. 파일 끝의 '\r' 뒤에도 서지 않는다
  const before = (pos: number) => {
    const line = doc.lineAt(pos)
    if (pos !== line.to || !line.text.endsWith('\r')) return pos
    moved = true
    return pos - 1
  }
  const ranges = selection.ranges.map(({ anchor, head, empty, assoc, goalColumn, bidiLevel }) => {
    const level = bidiLevel ?? undefined
    return empty
      ? EditorSelection.cursor(before(head), assoc, level, goalColumn)
      : EditorSelection.range(before(anchor), before(head), goalColumn, level, assoc)
  })
  if (changes.empty && !moved) return tr
  return [tr, { changes, selection: EditorSelection.create(ranges, selection.mainIndex), sequential: true }]
})

export const trailingCR: Extension = [
  keepCRLF,
  // 복사한 글의 '\r'은 붙일 때 줄바꿈이 되어 빈 줄을 만든다
  EditorView.clipboardOutputFilter.of((text) => text.replace(/\r(?=\n|$)/g, '')),
  Prec.high(keymap.of([{ key: 'ArrowRight', run: cursorRight, shift: overCR(selectCharRight, true) }])),
]
