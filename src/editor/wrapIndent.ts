// 꺾인 줄이 제 줄의 들여쓰기 아래에 이어지게 한다. 줄마다 --hang(글자 수)만 알려 주고 모양은 styles.css가 만든다
import { RangeSetBuilder, type Extension } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'

const MAX_INDENT = 16

// 같은 값은 같은 장식을 써야, 줄 안에서 글자를 칠 때 줄의 속성을 다시 쓰지 않는다(쓰면 안드로이드에서 한글 조합이 끊긴다)
const hangs = Array.from({ length: MAX_INDENT + 1 }, (_, indent) =>
  Decoration.line({ attributes: { style: `--hang: ${indent + 2}` } }),
)

function decorate(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>()
  let last = -1
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = view.state.doc.lineAt(pos)
      const space = /^[ \t]*/.exec(line.text)![0]
      // 탭이 있으면 두지 않는다. 음수 text-indent는 탭이 멈추는 자리를 옮긴다
      if (line.from > last && !space.includes('\t')) {
        builder.add(line.from, line.from, hangs[Math.min(space.length, MAX_INDENT)])
      }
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
