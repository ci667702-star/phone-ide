import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { CrashScreen } from './CrashScreen'
import { saveEverything } from './editor/autosave'
import './styles.css'
import { UpdateNotice } from './UpdateNotice'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* 앱 위에 둔다. 아래에 두면 기호줄과 화면 키보드 사이에 끼어든다 */}
    <UpdateNotice beforeReload={saveEverything} />
    <CrashScreen>
      <App />
    </CrashScreen>
  </StrictMode>,
)
