import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// base: './' —— 产物经 fnOS 统一网关在 /app/kwinkguide 子路径下服务，
// 相对引用才能同时兼容网关前缀与本地 dev 两种场景。
export default defineConfig({
  plugins: [vue()],
  base: './',
  build: {
    outDir: '../app/www',
    emptyOutDir: true,
  },
  server: {
    // 本地开发：配 Go 服务端 dev 模式（SOCKET_PATH 为空，DEV_PORT=8080）
    proxy: {
      '/api': 'http://localhost:8080',
    },
  },
})
