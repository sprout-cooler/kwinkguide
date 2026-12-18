package main

// 检查更新的负向用例：契约要求「永远 HTTP 200，异常一律转成 ok:false」，
// 上游 404 / 断网 / 返回空数据时必须降级成 updateCheckResult，而不能 panic 或让
// handleUpdateCheck 变成空响应。
//
// 打桩只停在网络层：把包级 var updateLatestAPI 指向 httptest 假服务，
// 不改 runUpdateCheck / fetchLatestRelease 的签名与结构。

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// runWithDeadline 在 d 内跑一次 runUpdateCheck；超时判为「挂住」直接失败。
// 用来把「Promise/请求永不返回」这类问题暴露成测试失败，而不是把 go test 卡死。
func runWithDeadline(t *testing.T, current string, d time.Duration) updateCheckResult {
	t.Helper()
	done := make(chan updateCheckResult, 1)
	go func() { done <- runUpdateCheck(current) }()
	select {
	case got := <-done:
		return got
	case <-time.After(d):
		t.Fatalf("runUpdateCheck 在 %s 内没有返回（疑似挂住）", d)
		return updateCheckResult{}
	}
}

// withUpdateAPI 把包级 var updateLatestAPI 指向指定地址，用例结束恢复原值。
func withUpdateAPI(t *testing.T, url string) {
	t.Helper()
	orig := updateLatestAPI
	updateLatestAPI = url
	t.Cleanup(func() { updateLatestAPI = orig })
}

// serveUpdateAPI 起一个固定状态码 + 固定响应体的假更新源。
func serveUpdateAPI(t *testing.T, status int, body string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestRunUpdateCheckNoRelease(t *testing.T) {
	srv := serveUpdateAPI(t, http.StatusNotFound, `{"message":"Not Found"}`)
	withUpdateAPI(t, srv.URL)

	got := runUpdateCheck("0.4.0")

	if got.OK {
		t.Fatalf("上游 404 必须降级为 ok:false，实际 %+v", got)
	}
	if got.Reason != "no-release" {
		t.Fatalf("上游 404 的 reason 应为 no-release，实际 %q", got.Reason)
	}
	if got.ReleaseURL == "" {
		t.Fatalf("降级结果必须带 releaseUrl（前端靠它给下载入口），实际 %+v", got)
	}
	if got.ReleaseURL != updateReleaseURL {
		t.Fatalf("releaseUrl 应为常量 %q，实际 %q", updateReleaseURL, got.ReleaseURL)
	}
	if got.Message == "" {
		t.Fatalf("降级结果必须带可读 message，实际 %+v", got)
	}
	if got.Current != "0.4.0" {
		t.Fatalf("current 应原样回传，实际 %q", got.Current)
	}
}

func TestRunUpdateCheckNetworkError(t *testing.T) {
	// 先建后关：端口随即释放，客户端连接必然失败（等价于断网 / 源不可达）。
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	deadURL := srv.URL
	srv.Close()
	withUpdateAPI(t, deadURL)

	got := runUpdateCheck("0.4.0")

	if got.OK {
		t.Fatalf("连不上更新源必须降级为 ok:false，实际 %+v", got)
	}
	if got.Reason != "network" {
		t.Fatalf("网络失败（非 404）的 reason 应为 network，实际 %q（message=%q）", got.Reason, got.Message)
	}
	if got.ReleaseURL == "" {
		t.Fatalf("降级结果必须带 releaseUrl，实际 %+v", got)
	}
	if got.Message == "" {
		t.Fatalf("降级结果必须带可读 message，实际 %+v", got)
	}
}

func TestRunUpdateCheckServerErrorIsNetwork(t *testing.T) {
	srv := serveUpdateAPI(t, http.StatusInternalServerError, `{"message":"boom"}`)
	withUpdateAPI(t, srv.URL)

	got := runUpdateCheck("0.4.0")

	if got.OK || got.Reason != "network" {
		t.Fatalf("上游 500 应降级为 network，实际 %+v", got)
	}
}

func TestRunUpdateCheckEmptyTag(t *testing.T) {
	srv := serveUpdateAPI(t, http.StatusOK, `{}`)
	withUpdateAPI(t, srv.URL)

	got := runUpdateCheck("0.4.0")

	if got.OK {
		t.Fatalf("没有 tag_name 不得当成「有更新」，实际 %+v", got)
	}
	if got.Reason != "empty" {
		t.Fatalf("空版本号的 reason 应为 empty，实际 %q", got.Reason)
	}
	if got.Latest != "" {
		t.Fatalf("降级分支不应带 latest，实际 %q", got.Latest)
	}
	if got.ReleaseURL != updateReleaseURL {
		t.Fatalf("降级结果必须带 releaseUrl，实际 %q", got.ReleaseURL)
	}
}

// 超时分支单独测 describeUpdateErr 的文案映射：
// fetchLatestRelease 的 client.Timeout 固定 6 秒，在单测里真等 6 秒既慢又依赖
// 目标机器「能连上但不应答」的网络条件，无法稳定复现。因此这里直接断言
// 「错误文本 → 超时文案」这一层映射；至于超时会被归到 reason=network 这一层，
// 已由 TestRunUpdateCheckNetworkError（任何非 404 错误都走 network）覆盖。
func TestDescribeUpdateErrTimeout(t *testing.T) {
	timeoutTexts := []string{
		`Get "https://gitee.com/x": context deadline exceeded (Client.Timeout exceeded while awaiting headers)`,
		"Client.Timeout exceeded while awaiting headers",
		"context deadline exceeded",
	}
	for _, msg := range timeoutTexts {
		got := describeUpdateErr(0, errors.New(msg))
		if !strings.Contains(got, "超时") {
			t.Fatalf("超时错误应映射成超时文案，msg=%q 实际得到 %q", msg, got)
		}
	}

	// 404 即便带了超时字样，也必须优先说「没有发行版」（状态码优先级高于错误文本）
	if got := describeUpdateErr(http.StatusNotFound, errors.New("context deadline exceeded")); strings.Contains(got, "超时") {
		t.Fatalf("404 应优先归为「没有发行版」，实际 %q", got)
	}
}

func TestRunUpdateCheckHasUpdate(t *testing.T) {
	srv := serveUpdateAPI(t, http.StatusOK,
		`{"tag_name":"v0.5.0","body":"修复若干问题","created_at":"2026-12-01T00:00:00Z"}`)
	withUpdateAPI(t, srv.URL)

	got := runUpdateCheck("0.4.0")

	if !got.OK {
		t.Fatalf("合法响应应 ok:true，实际 %+v", got)
	}
	if got.Latest != "0.5.0" {
		t.Fatalf("latest 应去掉 v 前缀，实际 %q", got.Latest)
	}
	if !got.HasUpdate {
		t.Fatalf("0.5.0 > 0.4.0 应 hasUpdate:true，实际 %+v", got)
	}
	if got.Notes != "修复若干问题" || got.PublishedAt != "2026-12-01T00:00:00Z" {
		t.Fatalf("notes/publishedAt 解析不符，实际 %+v", got)
	}
	if got.ReleaseURL != updateReleaseURL {
		t.Fatalf("releaseUrl 应为常量，实际 %q", got.ReleaseURL)
	}
}

// 版本比较边界：按数字段比大小（不是字符串比较），trim 之后才剥 v 前缀。
func TestCompareVerBoundaries(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"1.0.10", "1.0.9", 1},
		{"1.0.9", "1.0.10", -1},
		{"0.2", "0.2.0", 0},
		{" v1.2.3 ", "1.2.3", 0}, // 带空白的 tag 不能被当成 0.x
		{"V2.0.0", "1.9.9", 1},
		{"v0.5.61", "0.5.61", 0},
		{"weird", "1.0.0", 0}, // 解析不出就不判有更新
		{"", "1.0.0", 0},
	}
	for _, c := range cases {
		if got := compareVer(c.a, c.b); got != c.want {
			t.Fatalf("compareVer(%q, %q) = %d，期望 %d", c.a, c.b, got, c.want)
		}
	}
}

// 响应体超上限：必须明确降级为「响应过大」，而不是被静默截断后报「JSON 非法」。
func TestRunUpdateCheckOversizedBody(t *testing.T) {
	huge := `{"tag_name":"v9.9.9","body":"` + strings.Repeat("x", 600<<10) + `"}`
	srv := serveUpdateAPI(t, http.StatusOK, huge)
	withUpdateAPI(t, srv.URL)

	got := runWithDeadline(t, "0.5.61", 3*time.Second)

	if got.OK {
		t.Fatalf("超过 %d 字节的响应必须降级，实际 %+v", updateBodyMax, got)
	}
	if got.Reason != "network" {
		t.Fatalf("超上限应归为 network，实际 %q", got.Reason)
	}
	if !strings.Contains(got.Message, "过大") {
		t.Fatalf("message 应说明是响应过大，实际 %q", got.Message)
	}
}

// 响应体中途被上游复位（声明 100 字节只发一半就断开）：
// 必须收敛成 ok:false 并在秒级返回，绝不能挂住。
func TestRunUpdateCheckBodyInterrupted(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hijacker, ok := w.(http.Hijacker)
		if !ok {
			t.Errorf("ResponseWriter 不支持 Hijack，无法模拟中途断连")
			return
		}
		conn, buf, err := hijacker.Hijack()
		if err != nil {
			t.Errorf("Hijack 失败: %v", err)
			return
		}
		defer conn.Close()
		_, _ = buf.WriteString("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{\"tag_name\":\"v9.9.")
		_ = buf.Flush()
		// 处理函数返回 → 连接被关闭，客户端读到 unexpected EOF
	}))
	t.Cleanup(srv.Close)
	withUpdateAPI(t, srv.URL)

	got := runWithDeadline(t, "0.5.61", 3*time.Second)

	if got.OK {
		t.Fatalf("中途断连必须降级为 ok:false，实际 %+v", got)
	}
	if got.Reason != "network" {
		t.Fatalf("中途断连应归为 network，实际 %q（message=%q）", got.Reason, got.Message)
	}
	if got.ReleaseURL != updateReleaseURL {
		t.Fatalf("降级结果必须带 releaseUrl，实际 %q", got.ReleaseURL)
	}
}
