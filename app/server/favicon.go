package main

// favicon 代理 + 磁盘缓存（P2-3：favicon 自动抓取）。
//
// ① 为什么放在服务端：
//    - 浏览器 <img> 无法携带 Authorization 头，插件/网页都得直接吃图片字节；
//    - 同一站点的图标**只抓一次**，所有设备共享缓存——外网请求是本项目唯一的对外流量成本，
//      每台设备各抓一遍等于成倍浪费。
// ② 抓取策略（便宜优先）：先试 <origin>/favicon.ico（多数站点命中且响应极小），
//    未命中再取首页 HTML 解析 <link rel="icon">，最多跟 1 次跳转解析相对地址。
// ③ 安全边界（⚠️ 端点对内网公开，必须限制）：
//    只允许 http/https、拒绝 URL 内嵌凭据（user:pass@）、限制单文件 ≤2MB、请求超时 6s、
//    非 image/* 一律拒绝、失败一律 404（客户端静默回退字母头像，不打扰用户）。
// ④ 缓存：${DATA_DIR}/favicon-cache/<sha256>.ico，用文件 mtime 判 TTL（默认 7 天），
//    写临时文件后 rename（原子），避免并发半截文件被读到。

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

const (
	faviconTTL      = 7 * 24 * time.Hour
	faviconMaxBytes = 2 << 20
	faviconTimeout  = 4 * time.Second
	// 单次请求的**总预算**：先试 /favicon.ico、再解析首页是串行的，若不给总预算，
	// 慢站点会变成 2×timeout（实测 GitHub 12s），页面图标迟迟不出来。
	faviconBudget = 5 * time.Second
)

// 同一 key 的并发抓取只放一个在跑，其余直接等结果（避免一屏图标同时触发 N 次外网请求）
var faviconInFlight sync.Map

var linkIconRe = regexp.MustCompile(`(?is)<link[^>]+rel=["'][^"']*icon[^"']*["'][^>]*>`)
var hrefRe = regexp.MustCompile(`(?is)href=["']([^"']+)["']`)

func faviconCacheDir(cfg config) string {
	return filepath.Join(cfg.DataDir, "favicon-cache")
}

// faviconKey 以「scheme://host/路径」为键；同一站点的不同页面共享一份图标。
func faviconKey(u *url.URL) string {
	scheme, host := u.Scheme, u.Host
	if host == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(scheme + "://" + strings.ToLower(host)))
	return hex.EncodeToString(sum[:16])
}

// normalizeSiteURL 校验并归一化站点地址：只允许 http/https、拒绝内嵌凭据。
func normalizeSiteURL(raw string) (*url.URL, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, false
	}
	if !strings.HasPrefix(raw, "http://") && !strings.HasPrefix(raw, "https://") {
		if !strings.HasPrefix(raw, "//") {
			// 没写协议时按 http 补全（用户手填地址常见）
			raw = "http://" + raw
		} else {
			raw = "http:" + raw
		}
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return nil, false
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, false
	}
	if u.User != nil {
		return nil, false // 不代理带凭据的 URL
	}
	return u, true
}

func serveCached(c *gin.Context, path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || st.Size() == 0 || st.Size() > faviconMaxBytes {
		return false
	}
	if time.Since(st.ModTime()) > faviconTTL {
		return false // 过期：交给调用方重新抓
	}
	data, err := io.ReadAll(f)
	if err != nil {
		return false
	}
	ct := http.DetectContentType(data)
	if !strings.HasPrefix(ct, "image/") {
		return false
	}
	// 客户端再缓存一天：同一浏览器反复渲染不会重复回源
	c.Header("Cache-Control", "public, max-age=86400")
	c.Data(http.StatusOK, ct, data)
	return true
}

// fetchImage 抓取并返回图片字节；非 2xx / 非图片 / 超限 一律视为失败。
func fetchImage(ctx context.Context, client *http.Client, target string) ([]byte, string, bool) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, "", false
	}
	req.Header.Set("User-Agent", "KwinkGuide/1.0 (+favicon)")
	req.Header.Set("Accept", "image/*")
	resp, err := client.Do(req)
	if err != nil {
		return nil, "", false
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, "", false
	}
	if ct := resp.Header.Get("Content-Type"); ct != "" && !strings.HasPrefix(ct, "image/") {
		return nil, "", false
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, faviconMaxBytes+1))
	if err != nil || len(data) == 0 || len(data) > faviconMaxBytes {
		return nil, "", false
	}
	if ct := http.DetectContentType(data); !strings.HasPrefix(ct, "image/") {
		return nil, "", false
	}
	return data, target, true
}

// fetchHTML 抓首页 HTML（限量 512KB），用于解析 <link rel="icon">。
func fetchHTML(ctx context.Context, client *http.Client, target string) (string, bool) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return "", false
	}
	req.Header.Set("User-Agent", "KwinkGuide/1.0 (+favicon)")
	resp, err := client.Do(req)
	if err != nil {
		return "", false
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", false
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 512<<10))
	if err != nil {
		return "", false
	}
	return string(body), true
}

// grabFavicon 按"便宜优先"策略取图标，落盘后返回文件路径。
func grabFavicon(cacheDir, key string, site *url.URL) string {
	client := &http.Client{Timeout: faviconTimeout}
	// 整体预算：两步串行也只花 faviconBudget，超时即放弃（图标可有可无，不值得拖慢页面）
	ctx, cancel := context.WithTimeout(context.Background(), faviconBudget)
	defer cancel()
	var data []byte

	if d, _, ok := fetchImage(ctx, client, site.Scheme+"://"+site.Host+"/favicon.ico"); ok {
		data = d
	} else if html, ok := fetchHTML(ctx, client, site.Scheme+"://"+site.Host+"/"); ok {
		if tag := linkIconRe.FindString(html); tag != "" {
			if m := hrefRe.FindStringSubmatch(tag); len(m) == 2 {
				if ref, err := url.Parse(strings.TrimSpace(m[1])); err == nil {
					icon := site.ResolveReference(ref)
					// 只跟随到 http/https，避免 link 里塞进 javascript:/data:
					if icon.Scheme == "http" || icon.Scheme == "https" {
						if d, _, ok := fetchImage(ctx, client, icon.String()); ok {
							data = d
						}
					}
				}
			}
		}
	}
	if len(data) == 0 {
		return ""
	}

	// 原子写：先写临时文件再 rename，避免并发读到半截文件
	final := filepath.Join(cacheDir, key+".ico")
	tmp := final + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return ""
	}
	if err := os.Rename(tmp, final); err != nil {
		_ = os.Remove(tmp)
		return ""
	}
	return final
}

func handleFavicon(cfg config) gin.HandlerFunc {
	cacheDir := faviconCacheDir(cfg)
	// ⚠️ 必须先建目录：DataDir 存在不代表 favicon-cache 子目录存在；
	// 写盘失败会让每次渲染都回源（负缓存也失效），等于把缓存功能整个废掉。
	_ = os.MkdirAll(cacheDir, 0o755)
	return func(c *gin.Context) {
		site, ok := normalizeSiteURL(c.Query("url"))
		if !ok {
			c.JSON(http.StatusBadRequest, gin.H{"error": "url required"})
			return
		}
		key := faviconKey(site)
		path := filepath.Join(cacheDir, key+".ico")

		// 负缓存：刚试过没抓到，短期内不再回源（否则一屏图标能刷出几十次外网请求）
		if miss, err := os.Stat(path + ".miss"); err == nil && time.Since(miss.ModTime()) < faviconTTL {
			c.JSON(http.StatusNotFound, gin.H{"error": "favicon unavailable"})
			return
		}
		if serveCached(c, path) {
			return
		}

		// 同 key 并发去重：后来的直接等前面的结果
		v, loaded := faviconInFlight.LoadOrStore(key, struct{}{})
		if loaded {
			_ = v
			for i := 0; i < 25; i++ { // 最多等 ~3s
				if serveCached(c, path) {
					return
				}
				time.Sleep(120 * time.Millisecond)
			}
			c.JSON(http.StatusNotFound, gin.H{"error": "favicon unavailable"})
			return
		}
		defer faviconInFlight.Delete(key)

		if got := grabFavicon(cacheDir, key, site); got != "" {
			serveCached(c, got)
			return
		}
		// 抓不到就记一次负缓存（空文件），避免每次渲染都去外网试一遍
		_ = os.WriteFile(path+".miss", []byte(time.Now().Format(time.RFC3339)), 0o644)
		c.JSON(http.StatusNotFound, gin.H{"error": "favicon unavailable"})
	}
}
