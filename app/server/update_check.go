package main

// 检查更新（服务端代理 Gitee 发行版）
//
// 为什么走服务端：浏览器直连 gitee.com 会被 CORS 拦、还得为它放宽 CSP connect-src；
// 由 NAS 端代取一次，前端只请求同源相对路径 api/update-check。
//
// 契约（永远 HTTP 200，异常一律转成 ok:false，绝不抛成 500）：
//   成功 { ok:true, current, latest, hasUpdate, releaseUrl, notes, publishedAt }
//   失败 { ok:false, current, reason, message, releaseUrl }
//   reason ∈ network | no-release | config | empty
//
// 取不到更新源（无外网 / 源返回 404 / JSON 非法）时前端会降级成
// 「请到飞牛应用中心更新」并给出发行版地址——不白屏、不报错。

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

const (
	giteeOwner = "cool_fashion_palace_2514978304"
	giteeRepo  = "kwink-guide"

	updateCheckTimeout = 6 * time.Second
	updateNotesMax     = 1500
	updateBodyMax      = 512 << 10
)

// 地址一律用常量拼：上游返回值未必带 html_url，不能依赖它。
var (
	updateReleaseURL = "https://gitee.com/" + giteeOwner + "/" + giteeRepo + "/releases"
	updateLatestAPI  = "https://gitee.com/api/v5/repos/" + giteeOwner + "/" + giteeRepo + "/releases/latest"
)

// updateCheckResult 扁平结构（前端按扁平对象读，不再拆一层包装）。
type updateCheckResult struct {
	OK          bool   `json:"ok"`
	Current     string `json:"current"`
	Latest      string `json:"latest,omitempty"`
	HasUpdate   bool   `json:"hasUpdate"`
	ReleaseURL  string `json:"releaseUrl"`
	Notes       string `json:"notes,omitempty"`
	PublishedAt string `json:"publishedAt,omitempty"`
	Reason      string `json:"reason,omitempty"`
	Message     string `json:"message,omitempty"`
}

// giteeRelease 只取用得到的三个字段。
type giteeRelease struct {
	TagName   string `json:"tag_name"`
	Body      string `json:"body"`
	CreatedAt string `json:"created_at"`
}

func updateFail(current, reason, message string) updateCheckResult {
	return updateCheckResult{
		OK:         false,
		Current:    current,
		ReleaseURL: updateReleaseURL,
		Reason:     reason,
		Message:    message,
	}
}

// leadingDigits 取字符串开头的连续数字（"50-rc1" → "50"）。
func leadingDigits(s string) string {
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return s[:i]
		}
	}
	return s
}

// parseVer 把 "v1.2.3-rc1" 解析成 [1,2,3]：只看数字段，忽略后缀，缺段按 0。
func parseVer(v string) ([3]int, bool) {
	var out [3]int
	s := strings.TrimSpace(v)
	if s == "" {
		return out, false
	}
	s = strings.TrimLeft(s, "vV")
	fields := strings.Split(s, ".")
	for i := 0; i < len(fields) && i < 3; i++ {
		d := leadingDigits(fields[i])
		if d == "" {
			if i == 0 {
				return out, false
			}
			break
		}
		n, err := strconv.Atoi(d)
		if err != nil {
			return out, false
		}
		out[i] = n
	}
	return out, true
}

// compareVer 逐段比大小：a<b → -1，a==b → 0，a>b → 1。
// 任一侧解析不出来时返回 0（无法判定就当没更新，避免误报"有新版本"）。
func compareVer(a, b string) int {
	pa, oka := parseVer(a)
	pb, okb := parseVer(b)
	if !oka || !okb {
		return 0
	}
	for i := 0; i < 3; i++ {
		if pa[i] != pb[i] {
			if pa[i] < pb[i] {
				return -1
			}
			return 1
		}
	}
	return 0
}

// normalizeTag tag_name → latest：去掉 v/V 前缀。
func normalizeTag(tag string) string {
	return strings.TrimLeft(strings.TrimSpace(tag), "vV")
}

// truncateRunes 按字符（不是字节）截断，中文不会被切坏。
func truncateRunes(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max]) + "…"
}

// fetchLatestRelease 取 Gitee releases/latest（公开仓库免 token）。
// 返回 HTTP 状态码，便于把 404 归为「没有发行版」而不是网络故障。
func fetchLatestRelease() (giteeRelease, int, error) {
	var out giteeRelease

	req, err := http.NewRequest(http.MethodGet, updateLatestAPI, nil)
	if err != nil {
		return out, 0, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "kwinkguide-update-check")

	client := &http.Client{Timeout: updateCheckTimeout}
	resp, err := client.Do(req)
	if err != nil {
		return out, 0, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return out, resp.StatusCode, fmt.Errorf("更新源返回 HTTP %d", resp.StatusCode)
	}
	// 多读 1 字节用来判定「是否超上限」：直接 LimitReader(max) 会静默截断，
	// 超限响应最后只会表现为「JSON 非法」，看不出真实原因（与其余 6 个应用的
	// 512 KiB 口径保持一致；实测现网发行版接口响应 2820 字节）。
	body, err := io.ReadAll(io.LimitReader(resp.Body, updateBodyMax+1))
	if err != nil {
		return out, resp.StatusCode, err
	}
	if len(body) > updateBodyMax {
		return out, resp.StatusCode, fmt.Errorf("更新源响应过大（超过 %d KiB）", updateBodyMax>>10)
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return out, resp.StatusCode, fmt.Errorf("更新源响应不是合法 JSON")
	}
	return out, resp.StatusCode, nil
}

// describeUpdateErr 把内部错误翻译成用户能照着做的说明（不外泄堆栈）。
func describeUpdateErr(status int, err error) string {
	if status == http.StatusNotFound {
		return "更新源没有已发布的发行版"
	}
	msg := ""
	if err != nil {
		msg = err.Error()
	}
	switch {
	case strings.Contains(msg, "Client.Timeout"), strings.Contains(msg, "deadline exceeded"):
		return "更新源响应超时（6 秒），请确认 NAS 可以访问外网"
	case strings.Contains(msg, "no such host"), strings.Contains(msg, "connection refused"),
		strings.Contains(msg, "connect: network is unreachable"), strings.Contains(msg, "i/o timeout"):
		return "连不上更新源，请确认 NAS 可以访问外网"
	case msg == "":
		return "检查更新失败"
	default:
		return "检查更新失败：" + msg
	}
}

// runUpdateCheck 执行一次检查，永不 panic、永不返回错误——失败也返回契约对象。
func runUpdateCheck(current string) updateCheckResult {
	rel, status, err := fetchLatestRelease()
	if err != nil {
		reason := "network"
		if status == http.StatusNotFound {
			reason = "no-release"
		}
		return updateFail(current, reason, describeUpdateErr(status, err))
	}

	latest := normalizeTag(rel.TagName)
	if latest == "" {
		return updateFail(current, "empty", "更新源没有返回版本号")
	}

	return updateCheckResult{
		OK:          true,
		Current:     current,
		Latest:      latest,
		HasUpdate:   compareVer(latest, current) > 0,
		ReleaseURL:  updateReleaseURL,
		Notes:       truncateRunes(strings.TrimSpace(rel.Body), updateNotesMax),
		PublishedAt: rel.CreatedAt,
	}
}

// handleUpdateCheck /api/update-check：无鉴权公开只读（与 /health 同组）。
func handleUpdateCheck() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.JSON(http.StatusOK, runUpdateCheck(appVersion()))
	}
}
