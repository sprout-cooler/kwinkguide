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
)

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
