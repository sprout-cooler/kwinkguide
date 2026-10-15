<script setup>
// 组件行：纪念日卡（取最近一条放大）+ 今日资讯卡（RSS 滚动列表）
// 原创实现：仅借鉴"组件化信息卡"的产品形态，视觉与代码全部自绘，不使用任何 WeTab 素材。
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { api } from '../api.js'
import { memorialDays } from '../settings.js'

const props = defineProps({
  memorials: { type: Array, default: () => [] },
  newsEnabled: { type: Boolean, default: false },
  newsSource: { type: String, default: 'sina' },
})
const emit = defineEmits(['open-settings'])

// ---- 纪念日 ----
const memorialsView = computed(() => {
  const today = new Date()
  return props.memorials
    .map((m) => {
      const r = memorialDays(m.date, today)
      if (!r) return null
      return {
        ...m,
        days: r.days,
        kind: r.kind,
        label: r.kind === 'since' ? `第 ${r.days} 天` : (r.days === 0 ? '就是今天' : `${r.days} 天后`),
      }
    })
    .filter(Boolean)
    .sort((a, b) => (a.kind === 'countdown' ? a.days : a.days + 100000) - (b.kind === 'countdown' ? b.days : b.days + 100000))
})
const heroMemorial = computed(() => memorialsView.value[0] || null)

// ---- 今日资讯 ----
const news = ref([])
const newsErr = ref('')
const newsLoading = ref(false)
let newsTimer = 0

async function loadNews() {
  if (!props.newsEnabled) return
  newsLoading.value = true
  try {
    const d = await api.news(props.newsSource)
    news.value = d.items || []
    newsErr.value = ''
  } catch (e) {
    newsErr.value = e.message
    news.value = []
  }
  newsLoading.value = false
}

onMounted(() => {
  loadNews()
  newsTimer = setInterval(loadNews, 10 * 60 * 1000) // 10 分钟刷新（服务端另有 30min 缓存）
})
onBeforeUnmount(() => clearInterval(newsTimer))
</script>

<template>
  <div class="widget-row">
    <!-- 纪念日 -->
    <div v-if="memorialsView.length" class="widget memorial" @click="emit('open-settings', 'widgets')">
      <div class="w-head">
        <span class="w-title">{{ heroMemorial.icon || '📌' }} {{ heroMemorial.name }}</span>
        <span class="w-more" v-if="memorialsView.length > 1">+{{ memorialsView.length - 1 }}</span>
      </div>
      <div class="m-days" :class="{ today: heroMemorial.days === 0 && heroMemorial.kind === 'countdown' }">
        {{ heroMemorial.kind === 'since' ? heroMemorial.days.toLocaleString() : heroMemorial.label }}
      </div>
      <div class="m-sub">
        {{ heroMemorial.kind === 'since'
          ? `${heroMemorial.date} 起相伴 · ${heroMemorial.label}`
          : (heroMemorial.days === 0 ? '今天就是日子' : `距离 ${heroMemorial.date}`) }}
      </div>
      <div class="m-list" v-if="memorialsView.length > 1">
        <span v-for="m in memorialsView.slice(1, 4)" :key="m.id" class="m-chip">
          {{ m.icon || '📌' }} {{ m.name }} {{ m.label }}
        </span>
      </div>
    </div>

    <!-- 今日资讯 -->
    <div v-if="newsEnabled" class="widget news">
      <div class="w-head">
        <span class="w-title">📰 今日资讯</span>
        <button class="w-refresh" title="刷新" @click.stop="loadNews">↻</button>
      </div>
      <div v-if="newsLoading && !news.length" class="n-loading">加载中…</div>
      <div v-else-if="newsErr && !news.length" class="n-loading">资讯源暂不可用</div>
      <ol class="n-list">
        <li v-for="(n, i) in news.slice(0, 6)" :key="i">
          <a :href="n.link" target="_blank" rel="noopener noreferrer">{{ n.title }}</a>
        </li>
      </ol>
    </div>
  </div>
</template>

<style scoped>
.widget-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 16px;
  max-width: 1080px;
  margin: 0 auto 22px;
}
.widget {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 14px 16px;
  cursor: pointer;
  transition: transform .15s, box-shadow .15s;
  min-height: 128px;
}
.widget:hover { transform: translateY(-2px); box-shadow: var(--shadow); }
.w-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.w-title { font-size: 13px; font-weight: 600; color: var(--text); }
.w-more { font-size: 11px; color: var(--text-dim); }
.w-refresh { font-size: 13px; color: var(--text-dim); }
.w-refresh:hover { color: var(--accent); }

.m-days {
  font-size: 34px; font-weight: 800; line-height: 1.15;
  color: var(--accent); font-variant-numeric: tabular-nums;
}
.m-days.today { color: var(--danger); }
.m-sub { font-size: 12px; color: var(--text-dim); margin-top: 2px; }
.m-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.m-chip {
  font-size: 11px; padding: 3px 8px; border-radius: 999px;
  background: var(--accent-weak); color: var(--text-dim);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 130px;
}

.n-list { list-style: none; margin: 0; padding: 0; counter-reset: news; }
.n-list li { padding: 5px 0; border-bottom: 1px dashed var(--row-border); counter-increment: news; }
.n-list li:last-child { border-bottom: none; }
.n-list a {
  font-size: 13px; color: var(--text); text-decoration: none;
  display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.n-list a::before {
  content: counter(news);
  display: inline-block; width: 18px; height: 18px; line-height: 18px; text-align: center;
  background: var(--accent-weak); color: var(--accent);
  border-radius: 6px; font-size: 11px; margin-right: 8px;
}
.n-list a:hover { color: var(--accent); }
.n-loading { font-size: 12px; color: var(--text-dim); padding: 12px 0; }
</style>
