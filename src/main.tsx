import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { migrateLegacyPrefs } from './storage'
import 'misans/lib/Normal/MiSansVF.min.css'
// 顺序即层序：theme.css 定义全部根级令牌，global.css 只读它们，glass.css 在组件之上叠液态玻璃。
import './styles/theme.css'
import './styles/global.css'
import './styles/glass.css'
import './styles/launch.css'

migrateLegacyPrefs()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
