import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { flushAutosaves } from './editor/autosave'
import './styles.css'
import { UpdateNotice } from './UpdateNotice'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <UpdateNotice beforeReload={flushAutosaves} />
  </StrictMode>,
)
