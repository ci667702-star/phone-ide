import { EditorState } from '@codemirror/state'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { StrictMode, useState } from 'react'
import { App } from './App'
import { CrashScreen } from './CrashScreen'
import { A, alerts, B, editorWith, expectSaved, gh, listIsOpen, openFile, tap, type, usedPhone } from './test-app'

const CRASHED = '화면을 그리다가 문제가 생겼어요. 저장한 코드는 폰에 남아 있어요다시 열기'

/** 화면을 그리다가 나는 오류. 부르면 다음에 그릴 때 죽는다 */
let crash: () => void
function Crash() {
  const [crashing, setCrashing] = useState(false)
  crash = () => act(() => setCrashing(true))
  if (crashing) throw new Error('그리다가 죽음')
  return null
}

const reload = vi.fn()
/** 잡힌 오류. 주지 않으면 React가 콘솔에 찍는다. 그 밖의 오류는 그대로 찍힌다 */
let caught: string[]

beforeEach(() => {
  caught = []
  reload.mockClear()
  vi.stubGlobal('location', { reload })
})
afterEach(() => vi.unstubAllGlobals())

function openApp() {
  render(
    <StrictMode>
      <CrashScreen>
        <App makeGitHub={() => gh} />
        <Crash />
      </CrashScreen>
    </StrictMode>,
    { onCaughtError: (error) => void caught.push((error as Error).message) },
  )
}

test('오류가 없으면 앱을 그대로 보여준다', async () => {
  await usedPhone({ openFile: A })
  openApp()
  await editorWith('class A {}\n')
  expect(alerts()).toEqual([])
})

test('그리다가 죽으면 빈 화면 대신 알리고, 다시 열기는 새로고침한다', async () => {
  await usedPhone({ openFile: A })
  openApp()
  await editorWith('class A {}\n')
  crash()
  expect(alerts()).toEqual([CRASHED])
  expect(reload).not.toHaveBeenCalled()
  await tap('다시 열기')
  expect(reload).toHaveBeenCalledTimes(1)
  expect(caught).toEqual(['그리다가 죽음'])
})

test('자동 저장을 기다리던 글도 죽기 전에 저장한다', async () => {
  await usedPhone({ openFile: A })
  openApp()
  type(await editorWith('class A {}\n'), '// 방금 친 글')
  crash()
  await expectSaved('class A {}\n// 방금 친 글')
})

/** 이 글이 든 파일의 편집기는 만들다가 죽는다 */
function breakEditor(marker: string) {
  const create = EditorState.create
  vi.spyOn(EditorState, 'create').mockImplementation((config) => {
    if (String(config?.doc).includes(marker)) throw new Error('편집기가 죽음')
    return create(config)
  })
}

test.each([
  ['목록에서 연 파일', async () => {
    await usedPhone({ openFile: A })
    openApp()
    await editorWith('class A {}\n')
    breakEditor('class B')
    await tap('파일 목록')
    await tap(/B\.java/)
  }],
  ['다시 연 파일', async () => {
    await usedPhone({ openFile: B })
    breakEditor('class B')
    openApp()
  }],
])('열다가 죽은 파일은 다음에 저절로 열지 않는다: %s', async (_, arrive) => {
  await arrive()
  await screen.findByRole('button', { name: '다시 열기' })
  expect(new Set(caught)).toEqual(new Set(['편집기가 죽음']))

  cleanup()
  openApp()
  await waitFor(() => expect(listIsOpen()).toBe(true))
  expect(screen.queryByRole('textbox', { name: '코드 편집기' })).toBeNull()
  await openFile(A, 'class A {}\n')
})
