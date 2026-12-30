import { cursorCharLeft, indentMore, undo } from '@codemirror/commands'
import { indentUnit } from '@codemirror/language'
import type { EditorView } from '@codemirror/view'
import type { SyntheticEvent } from 'react'
import { cursorRight } from './trailingCR'

// 'input.type'이어야 '}'를 칠 때 키보드로 친 것처럼 다시 들여써진다
function type(view: EditorView, text: string) {
  view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.type', scrollIntoView: true })
}

function tab(view: EditorView) {
  if (view.state.selection.ranges.every((range) => range.empty)) type(view, view.state.facet(indentUnit))
  else indentMore(view)
}

const keys: { face: string; label?: string; run(view: EditorView): void }[] = [
  { face: 'Tab', label: '들여쓰기', run: tab },
  ...['{', '}', '(', ')', ';', '"'].map((face) => ({ face, run: (view: EditorView) => type(view, face) })),
  { face: '←', label: '왼쪽으로', run: cursorCharLeft },
  { face: '→', label: '오른쪽으로', run: cursorRight },
  { face: '↶', label: '되돌리기', run: undo },
]

// 포커스가 편집기를 떠나면 화면 키보드가 닫힌다
const keepFocus = (event: SyntheticEvent) => event.preventDefault()

export function KeyBar({ view }: { view: EditorView | null }) {
  return (
    <div className="keybar" role="toolbar" aria-label="기호">
      {keys.map(({ face, label, run }) => (
        <button
          key={face}
          type="button"
          className="keybar-key"
          aria-label={label}
          disabled={!view}
          onPointerDown={keepFocus}
          onMouseDown={keepFocus}
          onClick={() => view && run(view)}
        >
          {face}
        </button>
      ))}
    </div>
  )
}
