import { createApp } from 'vue'
import '../../../shared/theme.css'
import '../../../shared/controls.css' // 与 Web 端共用同一份主题变量（shared/theme.css）
import App from './App.vue'

createApp(App).mount('#app')
