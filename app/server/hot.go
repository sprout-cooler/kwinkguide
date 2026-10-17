package main

// 热榜聚合（P2-5）：把公开热榜源抓成一份统一的 JSON，两端共用一张卡片。
//
// ⚠️ 这一块最容易写成"每次刷新都抓源"，那会让导航页变成外网请求放大器：
//   · 服务端聚合 + 30 分钟缓存 + 失败时用上一份陈旧结果兜底（并标注"数据较旧"）；
//   · 客户端只读缓存结果，不再各自抓；
//   · 源本身不稳定（微博/知乎需鉴权、随时改版），因此**可插拔 + 逐源降级**：
//     一个源挂掉只少一块数据，不影响其它源，也不影响页面。
//
// 目前可用源：百度热搜（页面内嵌 JSON，公开可访问）。
// 微博/知乎热榜实测需要 Cookie/鉴权（403/401），已作为"预留源"记录在下方注释里，
// 等日后有稳定公开接口再开——**不写死路径去抓需要登录的源，那只是给自己埋雷**。

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

const hotCacheTTL = 30 * time.Minute

type hotItem struct {
	Rank  int    `json:"rank"`
	Title string `json:"title"`
	Desc  string `json:"desc,omitempty"`
	URL   string `json:"url"`
	Hot   string `json:"hot,omitempty"`
}

type hotSource struct {
	Key   string    `json:"key"`
	Name  string    `json:"name"`
	Items []hotItem `json:"items"`
}

type hotCache struct {
	mu        sync.RWMutex
	sources   []hotSource
	fetchedAt time.Time
}

var hot = &hotCache{}

// sDataRe 百度热搜把榜单数据放在 <!--s-data:{...}--> 里。
var (
	sDataRe = regexp.MustCompile(`(?s)s-data:(\{.*?\})\s*-->`)
	wordRe  = regexp.MustCompile(`"word":"(.*?)"`)
	descRe  = regexp.MustCompile(`"desc":"(.*?)"`)
	hotRe   = regexp.MustCompile(`"hotScore":"(.*?)"`)
	rawURL  = regexp.MustCompile(`"rawUrl":"(.*?)"`)
)

// fetchBaiduHot 解析百度热搜实时榜。
func fetchBaiduHot() ([]hotItem, bool) {
	req, err := http.NewRequest(http.MethodGet, "https://top.baidu.com/board?tab=realtime", nil)
	if err != nil {
		return nil, false
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; KwinkGuide/1.0)")
	client := &http.Client{Timeout: 6 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, false
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, false
	}
	m := sDataRe.FindSubmatch(body)
	if m == nil {
		return nil, false
	}
	// 页面 JSON 里字段顺序不保证，用正则按出现顺序成组取，比写死结构更耐改版
	raw := string(m[1])
	words := wordRe.FindAllStringSubmatch(raw, -1)
	descs := descRe.FindAllStringSubmatch(raw, -1)
	urls := rawURL.FindAllStringSubmatch(raw, -1)
	scores := hotRe.FindAllStringSubmatch(raw, -1)
	out := make([]hotItem, 0, len(words))
	for i, w := range words {
		title := unescapeJSON(w[1])
		if title == "" {
			continue
		}
		it := hotItem{Rank: i + 1, Title: title}
		if i < len(descs) {
			it.Desc = unescapeJSON(descs[i][1])
		}
		if i < len(urls) {
			it.URL = unescapeJSON(urls[i][1])
		} else {
			it.URL = "https://www.baidu.com/s?wd=" + urlQueryEscape(title)
		}
		if i < len(scores) {
			it.Hot = unescapeJSON(scores[i][1])
		}
		out = append(out, it)
		if len(out) >= 30 {
			break
		}
	}
	return out, len(out) > 0
}

// unescapeJSON 还原正则从 JSON 里抓到的字符串转义（\\uXXXX、\\"、\\/ 等）。
// 技巧：把内容包成合法 JSON 字符串再反序列化，比手写转义表稳。
func unescapeJSON(s string) string {
	var out string
	if err := json.Unmarshal([]byte(`"`+s+`"`), &out); err == nil {
		return out
	}
	return s
}

func urlQueryEscape(s string) string { return url.QueryEscape(s) }

// 预留源（实测需鉴权，暂不启用）：
//   微博热搜 https://weibo.com/ajax/side/hotSearch        → 403 Forbidden
//   知乎热榜 https://www.zhihu.com/api/v3/feed/topstory/... → 401 需鉴权
// 启用条件：拿到稳定公开接口（或服务端支持携带用户 Cookie），再在此登记并加入 sources 列表。

func refreshHot() {
	var got []hotSource
	if items, ok := fetchBaiduHot(); ok {
		got = append(got, hotSource{Key: "baidu", Name: "百度热搜", Items: items})
	}
	hot.mu.Lock()
	defer hot.mu.Unlock()
	if len(got) == 0 {
		// 全部源失败：保留上一份结果（前端会显示"数据较旧"），别让卡片直接消失
		return
	}
	hot.sources = got
	hot.fetchedAt = time.Now()
}

func startHotFetcher() {
	hotTimerOnce.Do(func() {
		refreshHot()
		go func() {
			t := time.NewTicker(hotCacheTTL)
			defer t.Stop()
			for range t.C {
				refreshHot()
			}
		}()
	})
}

var hotTimerOnce sync.Once

// handleHot GET /api/hot（需鉴权）——只读缓存；过期且从未成功过时才现场抓一次。
func handleHot() gin.HandlerFunc {
	return func(c *gin.Context) {
		hot.mu.RLock()
		sources := hot.sources
		fetchedAt := hot.fetchedAt
		hot.mu.RUnlock()

		if len(sources) == 0 {
			// 首启还没有任何缓存：现场抓一次（6s 上限），仍失败就返回空 + 说明
			if items, ok := fetchBaiduHot(); ok {
				sources = []hotSource{{Key: "baidu", Name: "百度热搜", Items: items}}
				fetchedAt = time.Now()
			}
		}
		ageSec := 0
		stale := true
		if !fetchedAt.IsZero() {
			ageSec = int(time.Since(fetchedAt).Seconds())
			stale = ageSec > int(hotCacheTTL.Seconds())
		}
		if sources == nil {
			sources = []hotSource{}
		}
		c.JSON(http.StatusOK, gin.H{
			"sources":   sources,
			"fetchedAt": fetchedAt,
			"ageSec":    ageSec,
			"stale":     stale,
			"ttlSec":    int(hotCacheTTL.Seconds()),
			"empty":     len(sources) == 0,
		})
	}
}
