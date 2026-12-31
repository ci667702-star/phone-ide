// 꺾인 줄이 제 줄의 들여쓰기 아래에 이어지게 한다. 줄마다 --hang(글자 수)만 알려 주고 모양은 styles/editor.css가 만든다
import { RangeSetBuilder, type Extension } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'

const MAX_INDENT = 16

/** 꺾인 줄을 몇 글자 들여 이을지. 탭이 있는 줄은 0이다. 음수 text-indent는 그 뒤의 탭이 멈추는 자리를 모두 옮긴다 */
export function hangingIndent(line: string): number {
  return line.includes('\t') ? 0 : Math.min(/^ */.exec(line)![0].length, MAX_INDENT) + 2
}

// 같은 값은 같은 장식을 써야, 줄 안에서 글자를 칠 때 줄의 속성을 다시 쓰지 않는다(쓰면 안드로이드에서 한글 조합이 끊긴다)
const hangs = Array.from({ length: MAX_INDENT + 3 }, (_, hang) =>
  Decoration.line({ attributes: { style: `--hang: ${hang}` } }),
)

function decorate(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>()
  let last = -1
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = view.state.doc.lineAt(pos)
      const hang = hangingIndent(line.text)
      if (line.from > last && hang > 0) builder.add(line.from, line.from, hangs[hang])
      last = line.from
      pos = line.to + 1
    }
  }
  return builder.finish()
}

export const wrapIndent: Extension = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = decorate(view)
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) this.decorations = decorate(update.view)
    }
  },
  { decorations: (plugin) => plugin.decorations },
)
