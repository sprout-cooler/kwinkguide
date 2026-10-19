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

// handleDevicesList GET /api/devices
//
// ⚠️ 曾经按 owner_uid 过滤，结果**授权进来的插件设备永远显示不出来**：
// 插件走 /api/ext/grant/mint，owner 是 fnOS 账号 uid；而 Web 页自配对落在 ownerLocal，
// 两者不是同一个 owner → 查询恒空（用户报"已授权设备列表未显示"）。
// 现按单租户定位列出**全部设备**，并用请求方自己的 device_id 标记"本机"。
// 多用户隔离仍由数据层保证：items/settings 的读写一律带 owner 过滤，只有"设备清单"是全量的。
func handleDevicesList(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		rows, err := store.db.Query(
			`SELECT device_id, name, last_seen FROM devices ORDER BY last_seen DESC`)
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

// handleDeviceRevoke DELETE /api/devices/:id（单租户：可见即可吊销；操作写审计日志）（禁止吊销当前设备）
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
		// 单租户：清单里能看到就该能吊销（否则用户看得见却点不动）。
		// 仍禁止吊销当前设备——那会让本页面立刻掉登录。
		res, err := store.db.Exec(`DELETE FROM devices WHERE device_id=?`, id)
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
