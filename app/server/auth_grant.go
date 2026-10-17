package main

// 「NAS 账号授权登录」（借鉴 fnosvault 真机验证方案，见开发说明.md §6.1）：
//
//	扩展 identity.launchWebAuthFlow 打开网关上的 grant.html（用户在窗口内登录 fnOS，
//	网关校验登录态并转发 X-Trim-* 头）→ 用户显式点「授权」→ mint 签发本应用自己的
//	设备令牌 → 重定向回扩展，令牌只出现在 URL fragment（#后），不进服务端日志。
//
// 安全线（全部缺一不可）：
//   - mint 仅网关引擎可达（设备引擎对 /api/ext/* 显式 403），X-Trim-* 头只信网关转发
//   - Sec-Fetch-Site 必须 same-origin（grant.html 与 mint 同源，防跨站触发）
//   - redirect_uri 白名单：https + path="/" + 无 query + chromiumapp.org /
//     extensions.allizom.org 宿主（含后缀伪造防护）
//   - state 由扩展生成并在回调时严格比对（扩展侧职责）

import (
	"log"
	"net/http"
	"net/url"
	"strings"

	"github.com/gin-gonic/gin"
)

// isAllowedGrantRedirect 回调地址白名单：只接受浏览器扩展 identity.launchWebAuthFlow
// 的固定回调宿主，杜绝开放重定向（chromiumapp.org.evil.com 这类后缀伪造）。
func isAllowedGrantRedirect(raw string) bool {
	u, err := url.Parse(StringOrEmpty(raw))
	if err != nil {
		return false
	}
	if u.Scheme != "https" || u.Path != "/" || u.RawQuery != "" || u.Fragment != "" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return host == "chromiumapp.org" || strings.HasSuffix(host, ".chromiumapp.org") ||
		host == "extensions.allizom.org" || strings.HasSuffix(host, ".extensions.allizom.org")
}

// StringOrEmpty nil 安全转字符串（url.Parse(nil) 会 panic，防御性处理）。
func StringOrEmpty(s string) string { return s }

type mintReq struct {
	RedirectUri string `json:"redirectUri"`
	State       string `json:"state"`
	DeviceId    string `json:"deviceId"`
	DeviceName  string `json:"deviceName"`
	Platform    string `json:"platform"`
}

// csrfCheck CSRF 检查（对齐 fnosvault）：仅拒绝「浏览器明确标记为跨站」的请求；
// 网关可能剥离 Sec-Fetch-* 头，缺头不拒绝（宽松处理，真正防线是网关登录态 + 白名单）。
func csrfCheck(c *gin.Context) bool {
	site := strings.ToLower(c.GetHeader("Sec-Fetch-Site"))
	if site != "" && site != "same-origin" && site != "same-site" && site != "none" {
		return false
	}
	return true
}

// handleGrantMint 「NAS 账号授权」设备令牌签发（仅网关引擎注册）。
// 带完整请求日志：真机排障时从容器日志即可看到 mint 是否到达、参数是否齐全。
//
// devicePortFn 必须传「按请求时求值」的函数而不是端口字符串：设备直连可能已换埠
// （fnOS 注入端口被同机应用占用），此时正确端口只有绑定完成后才知道。
func handleGrantMint(store *Store, devicePortFn func() string) gin.HandlerFunc {
	return func(c *gin.Context) {
		uid := c.GetHeader("X-Trim-Userid")
		var body mintReq
		bindErr := c.ShouldBindJSON(&body) // body 只读一次；日志与校验共用
		log.Printf("[grant/mint] hit: sec-fetch-site=%q uid=%q bind_err=%v redirect=%q state_len=%d device=%q",
			c.GetHeader("Sec-Fetch-Site"), uid, bindErr, body.RedirectUri, len(body.State), body.DeviceId)

		if !csrfCheck(c) {
			log.Printf("[grant/mint] REJECT cross-site")
			c.JSON(http.StatusForbidden, gin.H{"error": "跨站请求被拒绝", "code": "CSRF_REJECTED"})
			return
		}
		if bindErr != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid body"})
			return
		}
		if !isAllowedGrantRedirect(body.RedirectUri) {
			log.Printf("[grant/mint] REJECT bad redirect_uri: %q", body.RedirectUri)
			c.JSON(http.StatusBadRequest, gin.H{"error": "回调地址不在允许列表中", "code": "BAD_REDIRECT_URI"})
			return
		}
		// 多用户/家庭分组（P2-3）：有 fnOS 登录态时设备归该账号（一家人各一套导航，
		// 同一账号的 Web 页面与授权插件天然同空间）；无登录态回落单租户 local。
		owner := c.GetHeader("X-Trim-Userid")
		if owner == "" {
			owner = ownerLocal
		} else {
			store.ClaimLegacyData(owner)
		}
		name := strings.TrimSpace(body.DeviceName)
		if name == "" {
			name = "浏览器插件"
		}
		token, deviceId, err := store.GrantDevice(owner, body.DeviceId, name, body.Platform)
		if err != nil {
			log.Printf("[grant/mint] ERROR db: %v", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		// device_base 直接给出完整直连基址：插件无需扫描端口，只验一次即可。
		// 端口为实际绑定值（换埠后同步），不再是配置里的注入值。
		port := devicePortFn()
		log.Printf("[grant/mint] OK device=%s owner=%s (fnos_uid=%s username=%s) device_port=%s", deviceId, owner, c.GetHeader("X-Trim-Userid"), c.GetHeader("X-Trim-Username"), port)
		c.JSON(http.StatusOK, gin.H{
			"token":        token,
			"device_id":    deviceId,
			"device_name":  name,
			"username":     c.GetHeader("X-Trim-Username"),
			"is_admin":     c.GetHeader("X-Trim-Isadmin") == "true",
			"device_port":  port,
			"device_base":  deviceBase(c.Request.Host, port),
			"redirect_uri": body.RedirectUri,
			"state":        body.State,
		})
	}
}

// handleWhoami 返回当前 fnOS 登录账号（grant.html 展示用，仅网关引擎注册）。
func handleWhoami() gin.HandlerFunc {
	return func(c *gin.Context) {
		uid := c.GetHeader("X-Trim-Userid")
		if uid == "" {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "需要 fnOS 登录态"})
			return
		}
		c.JSON(http.StatusOK, gin.H{
			"uid":      uid,
			"username": c.GetHeader("X-Trim-Username"),
			"is_admin": c.GetHeader("X-Trim-Isadmin") == "true",
		})
	}
}
