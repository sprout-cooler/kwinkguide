package main

// 设备管理（P2-1）：设备列表 + 吊销（删除设备行，其令牌立即失效）。
// 仅网关引擎注册（Web 设置页使用）；单租户阶段列出全部设备。

import (
	"log"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
)

type deviceRow struct {
	DeviceID string `json:"device_id"`
	Name     string `json:"name"`
	LastSeen string `json:"last_seen"`
	Current  bool   `json:"current"`
}

// handleDevicesList GET /api/devices（按归属用户过滤：家庭成员只见自己的设备）
func handleDevicesList(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		rows, err := store.db.Query(
			`SELECT device_id, name, last_seen FROM devices WHERE owner_uid=? ORDER BY last_seen DESC`, ownerOf(c))
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		defer rows.Close()
		cur, _ := c.Get("device_id")
		curID, _ := cur.(string)
		out := make([]deviceRow, 0, 8)
		for rows.Next() {
			var d deviceRow
			if err := rows.Scan(&d.DeviceID, &d.Name, &d.LastSeen); err != nil {
				continue
			}
			d.Current = d.DeviceID == curID
			out = append(out, d)
		}
		c.JSON(http.StatusOK, gin.H{"devices": out})
	}
}

// handleDeviceRevoke DELETE /api/devices/:id（禁止吊销当前设备）
func handleDeviceRevoke(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		id := c.Param("id")
		if id == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "id required"})
			return
		}
		if cur, _ := c.Get("device_id"); cur == id {
			c.JSON(http.StatusBadRequest, gin.H{"error": "不能吊销当前设备（会导致本页面掉登录）"})
			return
		}
		// 仅允许吊销自己归属下的设备
		res, err := store.db.Exec(`DELETE FROM devices WHERE device_id=? AND owner_uid=?`, id, ownerOf(c))
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		if n, _ := res.RowsAffected(); n == 0 {
			c.JSON(http.StatusNotFound, gin.H{"error": "设备不存在"})
			return
		}
		// 广播变更无意义（设备表不同步），但刷新 Web 列表由前端重新拉取
		log.Printf("[devices] revoked %s at %s", id, time.Now().UTC().Format(time.RFC3339))
		c.JSON(http.StatusOK, gin.H{"ok": true})
	}
}
