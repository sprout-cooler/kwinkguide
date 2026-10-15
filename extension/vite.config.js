import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 扩展构建：newtab 与 options 双入口；manifest/background/icons/shared 由 copy.mjs 拷入 dist
export default defineConfig({
  plugins: [vue()],
  base: './',
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        newtab: 'newtab.html',
        options: 'options.html',
      },
    },
  },
})
