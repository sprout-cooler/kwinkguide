package main

// REST API 层（M1）：设备配对、增量同步（拉/推）、设置、Docker 一键 adopt、鉴权中间件。
// 路由全部位于 gatewayPrefix 之下（main.go 已做前缀归一化），因此这里无需关心 /app/kwinkguide。

import (
	"net"
	"net/http"
	"strconv"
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
		var req pairRedeemReq
		if err := c.ShouldBindJSON(&req); err != nil || req.Code == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "code required"})
			return
		}
		deviceID, token, err := store.RedeemPairing(req.Code, req.Name)
		if err != nil {
			c.JSON(http.StatusForbidden, gin.H{"error": err.Error()})
			return
		}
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
		changes, next, hasMore, err := store.GetChanges(owner, cursor, limit)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{
			"changes":    changes,
			"nextCursor": next,
			"serverTime": time.Now().UTC().Format(time.RFC3339Nano),
			"hasMore":    hasMore,
		})
	}
}

type pushBody struct {
	Changes []change `json:"changes"`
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

func handleSettingsGet(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		owner := ownerOf(c)
		key := c.Query("key")
		if key == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "key required"})
			return
		}
		v, err := store.GetSetting(owner, key)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"key": key, "value": v})
	}
}

type settingBody struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

func handleSettingsPut(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		owner := ownerOf(c)
		var body settingBody
		if err := c.ShouldBindJSON(&body); err != nil || body.Key == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "key required"})
			return
		}
		if err := store.SetSetting(owner, body.Key, body.Value); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true})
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
		c.JSON(http.StatusOK, gin.H{"items": out})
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
