import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import { java } from '@codemirror/lang-java'
import { javascript, jsxLanguage, tsxLanguage } from '@codemirror/lang-javascript'
import { bracketMatching, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language'
import { EditorState, type Extension } from '@codemirror/state'
import { drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view'
import { classHighlighter } from '@lezer/highlight'
import { useLayoutEffect, useRef } from 'react'
import { detectEol } from '../lib/text'
import { trailingCR } from './trailingCR'
import { wrapIndent } from './wrapIndent'

// 색은 CSS가 입힌다
const structure = EditorView.theme({
  '&': { height: '100%', fontSize: '16px' }, // 16px보다 작으면 아이폰이 화면을 확대한다
  '.cm-scroller': { overflow: 'auto', fontFamily: 'var(--font-code)', lineHeight: '1.5' },
})

function languageFor(path: string): Extension {
  const extension = /\.([^./]+)$/.exec(path)?.[1].toLowerCase()
  switch (extension) {
    case 'java':
      return java()
    case 'js':
    case 'mjs':
    case 'cjs':
      return javascript()
    // javascript({ jsx: true })와 html()은 태그를 저절로 닫아, 치지 않은 글자가 파일에 들어간다
    case 'jsx':
      return jsxLanguage
    case 'ts':
      return javascript({ typescript: true })
    case 'tsx':
      return tsxLanguage
    case 'html':
    case 'htm':
      return html({ autoCloseTags: false })
    case 'css':
      return css()
    default:
      return []
  }
}

/** 파일에서 처음 들여쓴 코드 줄을 따른다 */
function detectIndentUnit(path: string, text: string): string {
  // Javadoc의 ' * ' 줄은 들여쓰기가 아니다
  const indent = /^([ \t]+)(?=[^ \t\r\n*])/m.exec(text)?.[1]
  if (indent?.startsWith('\t')) return '\t'
  if (indent === '  ' || indent === '    ') return indent
  return /\.java$/i.test(path) ? '    ' : '  '
}

/** 화면 키보드가 열려 편집기가 낮아질 때, 방금 누른 줄이 그 밑에 숨지 않게 한다 */
function keepCursorVisible(): Extension {
  let height = 0
  return EditorView.updateListener.of(({ view, docChanged, geometryChanged }) => {
    if (docChanged || !geometryChanged) return
    const editor = view.scrollDOM.getBoundingClientRect()
    const before = height
    height = editor.height
    if (height >= before || !view.hasFocus) return
    const { head } = view.state.selection.main
    const cursor = view.coordsAtPos(head)
    // 커서를 두고 다른 곳을 보고 있었으면 그대로 둔다
    if (!cursor || cursor.top < editor.top || cursor.bottom > editor.top + before) return
    view.dispatch({ effects: EditorView.scrollIntoView(head) })
  })
}

export function createEditorState(path: string, fileText: string, onChange: (text: string) => void): EditorState {
  // 파일 맨 앞의 BOM은 보이지 않아, 그 앞에 글자를 치면 BOM이 파일 가운데에 남는다. 빼 두었다가 저장할 글에 도로 붙인다
  const bom = fileText.startsWith('\uFEFF') ? '\uFEFF' : ''
  const text = fileText.slice(bom.length)
  const eol = detectEol(text)
  return EditorState.create({
    doc: text,
    extensions: [
      EditorState.lineSeparator.of(eol),
      eol === '\n' && text.includes('\r') ? trailingCR : [],
      // 붙여넣은 글의 줄바꿈이 달라도 파일의 것으로 맞춘다
      EditorView.clipboardInputFilter.of((pasted, state) => pasted.replace(/\r\n?|\n/g, state.lineBreak)),
      lineNumbers(),
      history(),
      drawSelection(),
      highlightActiveLine(),
      indentOnInput(),
      bracketMatching(),
      EditorView.lineWrapping,
      wrapIndent,
      keymap.of([...defaultKeymap, ...historyKeymap]),
      syntaxHighlighting(classHighlighter),
      indentUnit.of(detectIndentUnit(path, text)),
      languageFor(path),
      structure,
      keepCursorVisible(),
      EditorView.contentAttributes.of({
        'aria-label': '코드 편집기',
        autocapitalize: 'off',
        autocorrect: 'off',
        spellcheck: 'false',
      }),
      EditorView.updateListener.of((update) => {
        // doc.toString()은 줄바꿈을 '\n'으로 바꾼다
        if (update.docChanged) onChange(bom + update.state.sliceDoc())
      }),
    ],
  })
}

interface EditorProps {
  path: string
  /** 처음 열 때와 path가 바뀔 때만 읽는다. 다시 읽히려면 key를 바꾼다 */
  text: string
  onChange(text: string): void
  onView(view: EditorView | null): void
}

export function Editor(props: EditorProps) {
  const host = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  // useLayoutEffect: 옛 파일의 편집기가 새 파일의 onChange를 부를 틈이 없어야 한다
  useLayoutEffect(() => {
    latest.current = props
  })
  useLayoutEffect(() => {
    const view = new EditorView({
      state: createEditorState(props.path, latest.current.text, (text) => latest.current.onChange(text)),
      parent: host.current!,
    })
    latest.current.onView(view)
    return () => {
      latest.current.onView(null)
      view.destroy()
    }
  }, [props.path])
  return <div className="editor" ref={host} />
}
