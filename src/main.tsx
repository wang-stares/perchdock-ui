import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { migrateLegacyPrefs } from './storage'
import 'misans/lib/Normal/MiSansVF.min.css'
import './styles/global.css'
import './styles/mica.css'
import './styles/launch.css'

migrateLegacyPrefs()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
