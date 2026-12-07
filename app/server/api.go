package main

// REST API 层（M1）：设备配对、增量同步（拉/推）、设置、Docker 一键 adopt、鉴权中间件。
// 路由全部位于 gatewayPrefix 之下（main.go 已做前缀归一化），因此这里无需关心 /app/kwinkguide。

import (
	"errors"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

// authMiddleware 校验 Bearer 令牌，把归属用户写入上下文。
// 骨架期 owner 恒为 ownerLocal（单用户）；生产由网关 X-Trim-Userid 决定，逻辑不变。
func authMiddleware(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		token := c.GetHeader("Authorization")
		if len(token) > 7 && token[:7] == "Bearer " {
			token = token[7:]
		}
		if token == "" {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "missing token"})
			return
		}
		owner, ok := store.DeviceOwner(token)
		if !ok {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "invalid token"})
			return
		}
		c.Set("device_id", owner.DeviceID)
		c.Set("owner", owner.OwnerUID)
		c.Next()
	}
}

func ownerOf(c *gin.Context) string {
	if v, ok := c.Get("owner"); ok {
		if s, ok := v.(string); ok {
			return s
		}
	}
	return ownerLocal
}

// ---- 配对 ----

type pairStartReq struct {
	Owner string `json:"owner"` // 生产由网关注入；骨架期忽略，固定 ownerLocal
}

func handlePairStart(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		// 多用户（P2-3）：有 fnOS 登录态归该账号，无则回落单租户 local
		owner := c.GetHeader("X-Trim-Userid")
		if owner == "" {
			owner = ownerLocal
		} else {
			store.ClaimLegacyData(owner)
		}
		code, err := store.CreatePairing(owner)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": code, "expires_in": 600})
	}
}

type pairRedeemReq struct {
	Code string `json:"code"`
	Name string `json:"name"`
}

func handlePairRedeem(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		// 防爆破：6 位配对码可被枚举，按客户端 IP 限制失败次数（成功即清零）。
		ip := c.ClientIP()
		if redeemLimiter.blocked(ip, time.Now()) {
			c.JSON(http.StatusTooManyRequests, gin.H{"error": "尝试次数过多，请稍后再试", "code": "RATE_LIMITED"})
			return
		}
		var req pairRedeemReq
		if err := c.ShouldBindJSON(&req); err != nil || req.Code == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "code required"})
			return
		}
		deviceID, token, err := store.RedeemPairing(req.Code, req.Name)
		if err != nil {
			redeemLimiter.recordFail(ip, time.Now())
			c.JSON(http.StatusForbidden, gin.H{"error": err.Error()})
			return
		}
		redeemLimiter.reset(ip)
		c.JSON(http.StatusOK, gin.H{"device_id": deviceID, "token": token})
	}
}

// ---- 增量同步 ----

func handleChangesGet(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		owner := ownerOf(c)
		var cursor int64
		if v := c.Query("cursor"); v != "" {
			if n, err := strconv.ParseInt(v, 10, 64); err == nil {
				cursor = n
			}
		}
		limit := 50
		if v := c.Query("limit"); v != "" {
			if n, err := strconv.Atoi(v); err == nil {
				limit = n
			}
		}
		changes, next, hasMore, maxSeq, err := store.GetChanges(owner, cursor, limit)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		// 设备游标埋点：tombstone 回收的依据（所有设备都同步过才可清理）
		// ⚠️ 写入前必须夹到服务端范围内：客户端游标超前（服务端数据被重建/回滚）时
		// GetChanges 会原样返回那个虚高值，写进 min_cursor 会污染回收判定。
		progress := next
		if progress > maxSeq {
			progress = maxSeq
		}
		if deviceID, ok := c.Get("device_id"); ok {
			if id, isStr := deviceID.(string); isStr && id != "" {
				store.TouchDeviceCursor(id, progress)
			}
		}
		c.JSON(http.StatusOK, gin.H{
			"changes":    changes,
			"nextCursor": next,
			"maxSeq":     maxSeq,
			"serverTime": time.Now().UTC().Format(time.RFC3339Nano),
			"hasMore":    hasMore,
		})
	}
}

type pushBody struct {
	Changes []change `json:"changes"`
}

// ---- 书签导入（P2-2）----

// handleImportBookmarks POST /api/import/bookmarks
// 形参二选一：multipart/form-data 的 file 字段，或直接 POST 原始文件字节（curl 方便）。
// dry_run=1 时只解析不落库，用于"先看看会导入多少"。
func handleImportBookmarks(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		owner := ownerOf(c)
		dryRun := c.Query("dry_run") == "1" || c.PostForm("dry_run") == "1"

		var (
			data     []byte
			filename = c.Query("filename")
		)
		if fh, err := c.FormFile("file"); err == nil {
			f, err := fh.Open()
			if err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": "无法读取上传文件"})
				return
			}
			defer f.Close()
			data, err = io.ReadAll(io.LimitReader(f, importMaxBytes+1))
			if err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": "读取文件失败"})
				return
			}
			if filename == "" {
				filename = fh.Filename
			}
		} else {
			// 非 multipart：直接读原始请求体（curl -d @bookmarks.html 方便）
			if b, err := io.ReadAll(io.LimitReader(c.Request.Body, importMaxBytes+1)); err == nil {
				data = b
			}
		}
		if len(data) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "未收到文件内容"})
			return
		}
		if len(data) > importMaxBytes {
			c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "文件超过 8MB"})
			return
		}

		stats, err := store.ImportBookmarks(owner, data, filename, dryRun)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		if stats.Imported > 0 && !dryRun {
			// 广播变更：其他设备与页面可立即增量拉到新条目
			hub.publish(owner, gin.H{"type": "change", "scope": "items", "reason": "import"})
		}
		statsMap := map[string]any{
			"total": stats.Total, "imported": stats.Imported, "skipped": stats.Skipped,
			"groupsNew": stats.GroupsNew, "truncated": stats.Truncated, "notes": stats.Notes,
			"dryRun": dryRun,
		}
		c.JSON(http.StatusOK, statsMap)
	}
}

// ---- 变更历史统计 / 清理（手工触发，避免误删）----

// 变更历史回收策略（settings 键，可跨端配置；query 可临时覆盖一次）
//   oplog.retainDays —— 保留天数，下限 7（防手滑把历史一次删光）
//   oplog.autoPrune  —— 是否由后台定时器自动清理（默认关）
//   oplog.pruneHour  —— 自动清理时刻（0–23 本地小时，默认 4点）
func retainDaysOf(c *gin.Context, store *Store, owner string) int {
	d := 90
	if raw, _, err := store.GetSetting(owner, "oplog.retainDays"); err == nil && raw != "" {
		if n, err := strconv.Atoi(strings.TrimSpace(raw)); err == nil && n > 0 {
			d = n
		}
	}
	if v := c.Query("days"); v != "" { // 临时覆盖
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			d = n
		}
	}
	if d < 7 {
		d = 7
	}
	return d
}

func intSetting(store *Store, owner, key string, def int) int {
	raw, _, err := store.GetSetting(owner, key)
	if err != nil || strings.TrimSpace(raw) == "" {
		return def
	}
	if n, err := strconv.Atoi(strings.TrimSpace(raw)); err == nil {
		return n
	}
	return def
}

func handleChangesStats(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		st, err := store.ChangeStats(ownerOf(c), retainDaysOf(c, store, ownerOf(c)))
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		owner := ownerOf(c)
		c.JSON(http.StatusOK, gin.H{
			"total":         st.Total,
			"prunable":      st.Prunable,
			"minCursor":     st.MinCursor,
			"activeDevices": st.ActiveDevices,
			"retainDays":    st.RetainDays,
			"maxSeq":        st.MaxSeq,
			"autoPrune":     intSetting(store, owner, "oplog.autoPrune", 0) == 1,
			"pruneHour":     intSetting(store, owner, "oplog.pruneHour", 4),
		})
	}
}

func handleChangesPrune(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		days := retainDaysOf(c, store, ownerOf(c))
		deleted, err := store.PruneChanges(ownerOf(c), days)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"deleted": deleted, "retain_days": days})
	}
}

func handleChangesPost(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		owner := ownerOf(c)
		var body pushBody
		if err := c.ShouldBindJSON(&body); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid body"})
			return
		}
		results, err := store.PushChanges(owner, body.Changes)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		// WebSocket 实时广播：同 owner 的在线连接立即拉取增量（1.2）
		hub.publish(owner, gin.H{"type": "change", "at": time.Now().UTC().Format(time.RFC3339)})
		c.JSON(http.StatusOK, gin.H{"results": results})
	}
}

// ---- 设置 ----

type settingBody struct {
	Key   string `json:"key"`
	Value string `json:"value"`
	IfRev int    `json:"if_rev,omitempty"` // 乐观并发校验：>0 时必须等于当前版本，否则 409
}

func handleSettingsGet(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		owner := ownerOf(c)
		key := c.Query("key")
		if key == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "key required"})
			return
		}
		v, rev, err := store.GetSetting(owner, key)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"key": key, "value": v, "rev": rev})
	}
}

func handleSettingsPut(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		owner := ownerOf(c)
		var body settingBody
		if err := c.ShouldBindJSON(&body); err != nil || body.Key == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "key required"})
			return
		}
		newRev, err := store.SetSetting(owner, body.Key, body.Value, body.IfRev)
		if errors.Is(err, ErrSettingConflict) {
			// 并发改同一设置：回 409 + 服务端现值，客户端重读后自行决定（不静默覆盖）
			cur, curRev, _ := store.GetSetting(owner, body.Key)
			c.JSON(http.StatusConflict, gin.H{
				"error":   "setting_conflict",
				"message": "该设置已被其他端修改，请基于最新值重试",
				"current": gin.H{"value": cur, "rev": curRev},
			})
			return
		}
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		// 实时广播：设置也是同步数据（分类/纪念日/壁纸等），Web 改完插件要立刻知道
		hub.publish(owner, gin.H{"type": "change", "scope": "settings", "key": body.Key})
		c.JSON(http.StatusOK, gin.H{"ok": true, "rev": newRev})
	}
}

// ---- 全量兜底（Web UI / 插件首次全量）----

func handleListItems(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		owner := ownerOf(c)
		items, err := store.ListItems(owner)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		out := make([]map[string]interface{}, 0, len(items))
		for _, it := range items {
			out = append(out, MarshalItem(it))
		}
		// max_seq 供客户端在"全量加载后"初始化增量游标：之后只拉更新的变更，
		// 不必每次刷新都重放整个 op_log（Web 端增量同步的起点）。
		maxSeq, _ := store.MaxSeq()
		c.JSON(http.StatusOK, gin.H{"items": out, "max_seq": maxSeq})
	}
}

// ---- Docker 一键 adopt ----

func handleContainerAdopt(store *Store, sock string) gin.HandlerFunc {
	return func(c *gin.Context) {
		owner := ownerOf(c)
		id := c.Param("id")
		containers, err := listContainers(sock)
		if err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": "docker unavailable: " + err.Error()})
			return
		}
		var target *containerInfo
		for i := range containers {
			if containers[i].ID == id {
				target = &containers[i]
				break
			}
		}
		if target == nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "container not found"})
			return
		}
		url := deriveContainerURL(target)
		itemID, err := store.AdoptContainer(owner, target.ID, target.Name, url, "")
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		// 服务端自身写库也要广播：否则插件要等下一次轮询才知道容器被收录
		hub.publish(owner, gin.H{"type": "change", "scope": "items", "id": itemID})
		c.JSON(http.StatusOK, gin.H{"id": itemID, "status": "adopted", "url": url})
	}
}

// deriveContainerURL 从容器端口推导可访问地址。骨架期用本机首个非回环 IPv4 作 NAS 地址占位，
// 生产应改用 fnOS 提供的局域网 IP / 反代域名。
func deriveContainerURL(c *containerInfo) string {
	port := 0
	for _, p := range c.Ports {
		if p.PublicPort != 0 {
			port = p.PublicPort
			break
		}
		if p.PrivatePort != 0 {
			port = p.PrivatePort
		}
	}
	if port == 0 {
		return ""
	}
	return "http://" + lanIPv4() + ":" + strconv.Itoa(port)
}

// lanIPv4 返回本机首个非回环 IPv4（骨架期占位，生产由网关/配置提供）。
func lanIPv4() string {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return "localhost"
	}
	for _, a := range addrs {
		if ipnet, ok := a.(*net.IPNet); ok && !ipnet.IP.IsLoopback() {
			if v4 := ipnet.IP.To4(); v4 != nil {
				return v4.String()
			}
		}
	}
	return "localhost"
}
