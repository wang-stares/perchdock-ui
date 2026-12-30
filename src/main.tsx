import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { migrateLegacyPrefs } from './storage'
import { warmUiFonts } from './fontWarmup'
import 'misans/lib/Normal/MiSansVF.min.css'
// 顺序即层序：theme.css 定义全部根级令牌，global.css 只读它们，launch.css 叠启动画面。
import './styles/theme.css'
import './styles/global.css'
import './styles/launch.css'

migrateLegacyPrefs()

warmUiFonts()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
