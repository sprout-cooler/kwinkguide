import { createApp } from 'vue'
import '../../../shared/theme.css'
import '../../../shared/controls.css' // 与 Web 端共用同一份主题变量（shared/theme.css）
import '../../../shared/dock.css'   // Dock 栏样式与 Web 端同源（shared/dock.css）
import '../../../shared/empty-state.css' // 空态「添加导航」按钮与 Web 端同源（shared/empty-state.css）
import App from './App.vue'

createApp(App).mount('#app')
