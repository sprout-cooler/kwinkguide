package main

// 今日头条组件服务端：RSS 抓取 + 内存缓存（30 分钟）。
// 数据源为公开免钥 RSS（新浪滚动 / 36氪），不依赖任何第三方聚合 API；
// 抓取失败保留上次缓存（stale 可用），连续失败返回 502 供前端降级隐藏。

import (
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

type newsItem struct {
	Title   string `json:"title"`
	Link    string `json:"link"`
	PubDate string `json:"pub_date,omitempty"`
}

var newsSources = map[string]string{
	"sina": "https://rss.sina.com.cn/news/marquee/ddt.xml", // 新浪滚动新闻
	"36kr": "https://36kr.com/feed",                        // 36氪快讯
}
var newsSourceOrder = []string{"sina", "36kr"}

type newsCacheEntry struct {
	items   []newsItem
	fetched time.Time
	err     string
}

var (
	newsMu    sync.Mutex
	newsCache = map[string]newsCacheEntry{}
)

type rssFeed struct {
	Channel struct {
		Items []struct {
			Title   string `xml:"title"`
			Link    string `xml:"link"`
			PubDate string `xml:"pubDate"`
		} `xml:"item"`
	} `xml:"channel"`
}

func fetchRSS(rssURL string) ([]newsItem, error) {
	client := &http.Client{Timeout: 10 * time.Second}
	req, err := http.NewRequest("GET", rssURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; KwinkGuide/0.4)")
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20)) // 2MB 上限
	if err != nil {
		return nil, err
	}
	var feed rssFeed
	if err := xml.Unmarshal(body, &feed); err != nil {
		return nil, fmt.Errorf("RSS 解析失败: %w", err)
	}
	out := make([]newsItem, 0, len(feed.Channel.Items))
	for _, it := range feed.Channel.Items {
		title := strings.TrimSpace(it.Title)
		if title == "" {
			continue
		}
		out = append(out, newsItem{
			Title:   title,
			Link:    strings.TrimSpace(it.Link),
			PubDate: strings.TrimSpace(it.PubDate),
		})
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("RSS 无条目")
	}
	return out, nil
}

// handleNews GET /api/news?source=sina（需 Bearer；网关/设备双引擎共用）。
func handleNews(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		source := c.Query("source")
		if source == "" {
			if v, _, _ := store.GetSetting(ownerOf(c), "news.source"); v != "" {
				source = v
			} else {
				source = "sina"
			}
		}
		rssURL, ok := newsSources[source]
		if !ok {
			source = newsSourceOrder[0]
			rssURL = newsSources[source]
		}

		newsMu.Lock()
		defer newsMu.Unlock()
		ent, cached := newsCache[source]
		if !cached || time.Since(ent.fetched) > 30*time.Minute {
			items, err := fetchRSS(rssURL)
			if err == nil {
				ent = newsCacheEntry{items: items, fetched: time.Now()}
			} else if cached && len(ent.items) > 0 {
				// 抓取失败但有过期缓存：陈旧数据可用，标记错误但不置空
				ent.err = err.Error()
				ent.fetched = time.Now()
			} else {
				ent = newsCacheEntry{fetched: time.Now(), err: err.Error()}
			}
			newsCache[source] = ent
		}

		if len(ent.items) == 0 {
			c.JSON(http.StatusBadGateway, gin.H{"error": "新闻源不可用: " + ent.err, "source": source})
			return
		}
		out := ent.items
		if len(out) > 20 {
			out = out[:20]
		}
		stale := time.Since(ent.fetched) > 35*time.Minute
		c.JSON(http.StatusOK, gin.H{
			"source":     source,
			"items":      out,
			"fetched_at": ent.fetched.Format(time.RFC3339),
			"stale":      stale,
		})
	}
}
