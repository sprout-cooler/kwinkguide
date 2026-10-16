package main

// WebSocket 实时通道（1.2）：变更广播。
//  - 路径 /api/ws（网关与设备双引擎均注册；浏览器无法带 Header，token 走 query）
//  - 鉴权：store.DeviceOwner(token)（设备令牌），与 REST 通道同一套身份
//  - 广播：changes 推送成功后向同 owner 的全部连接发 {type:"change", cursor}
//  - 定位是"增强"：连不上/被防火墙拦时静默退避，客户端继续用 alarms 轮询兜底

import (
	"net/http"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

type wsHub struct {
	mu    sync.Mutex
	conns map[string]map[*websocket.Conn]struct{} // owner -> 连接集合
}

var hub = &wsHub{conns: map[string]map[*websocket.Conn]struct{}{}}

func (h *wsHub) add(owner string, c *websocket.Conn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.conns[owner] == nil {
		h.conns[owner] = map[*websocket.Conn]struct{}{}
	}
	h.conns[owner][c] = struct{}{}
}

func (h *wsHub) remove(owner string, c *websocket.Conn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if set := h.conns[owner]; set != nil {
		delete(set, c)
		if len(set) == 0 {
			delete(h.conns, owner)
		}
	}
}

func (h *wsHub) publish(owner string, payload gin.H) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.conns[owner] {
		_ = c.SetWriteDeadline(time.Now().Add(5 * time.Second))
		if err := c.WriteJSON(payload); err != nil {
			c.Close()
			delete(h.conns[owner], c)
		}
	}
}

// CheckOrigin 放行：鉴权靠设备令牌；同源策略由浏览器/网关侧控制
var upgrader = websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return true }}

func handleWS(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		token := c.Query("token")
		auth, ok := store.DeviceOwner(token)
		if !ok {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "invalid token"})
			return
		}
		owner := auth.OwnerUID
		conn, err := upgrader.Upgrade(c.Writer, c.Request, nil)
		if err != nil {
			return // 协议/网络问题，静默结束
		}
		hub.add(owner, conn)
		defer func() {
			hub.remove(owner, conn)
			conn.Close()
		}()
		conn.SetReadLimit(512)
		// 读循环：检测对端断开；无业务上行消息
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				break
			}
		}
	}
}
