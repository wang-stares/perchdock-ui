import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    strictPort: true,
    host: '127.0.0.1',
  },
  build: {
    target: 'chrome110',
    minify: 'oxc',
    // CSS 压缩必须走 esbuild：默认的压缩器在这个 target 下会把 `backdrop-filter`
    // 改写成只剩 `-webkit-backdrop-filter`（实测产物里标准属性出现 0 次），
    // WebView2 不认这个前缀，玻璃皮肤的浮层模糊整条静默失效——浮层后面的正文会清晰地透出来。
    cssMinify: 'esbuild',
    sourcemap: false,
  },
})
