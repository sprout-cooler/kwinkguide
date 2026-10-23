import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import '../../shared/controls.css'
import '../../shared/dock.css'   // Dock 栏样式与插件端同源（shared/dock.css）
import '../../shared/empty-state.css' // 空态「添加导航」按钮与插件端同源（shared/empty-state.css）

createApp(App).mount('#app')
