// 把 vite 不处理的静态文件拷进 dist：
//   manifest.json / background.js / src/shared/*（SW 运行时以原生 ESM 引用）/ icons
import { cpSync, mkdirSync } from 'node:fs'

mkdirSync('dist/icons', { recursive: true })
mkdirSync('dist/shared', { recursive: true })
cpSync('manifest.json', 'dist/manifest.json')
cpSync('background.js', 'dist/background.js')
cpSync('src/shared', 'dist/shared', { recursive: true })
cpSync('../app/ui/images/icon_16.png', 'dist/icons/icon16.png')
cpSync('../app/ui/images/icon_48.png', 'dist/icons/icon48.png')
cpSync('../app/ui/images/icon_128.png', 'dist/icons/icon128.png')
console.log('[copy] manifest / background / shared / icons -> dist/')
