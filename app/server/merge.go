package main

// 冲突字段级合并（P2 收尾）：把"整条以服务端为准"升级为"逐字段挑选"。
//
// 场景：插件和网页同时改了同一条导航的不同字段（例如一端改标题、另一端改内网地址），
// 整条 LWW 会把其中一端的改动整条抹掉。合并接口让用户（或客户端）按字段选择保留哪一侧，
// 合并结果以**服务端当前 rev + 1** 写入，天然满足同步协议，不会再撞 conflict。
//
// ⚠️ 合并只允许改「内容字段」，rev / 删除态 / 归属一律由服务端掌控，避免被当成提权通道。

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

// mergeFields 允许合并的字段（左右两侧同名，任一侧胜出）。
var mergeFields = []string{"title", "url", "lan_url", "wan_url", "icon", "group_id", "pos", "container_id"}

type mergeBody struct {
	Local  map[string]any `json:"local"`  // 本地侧字段值
	Server map[string]any `json:"server"` // 服务端侧字段值
	// Take  指定哪些字段用本地值（true）或服务端值（false）；未列出的字段默认取服务端。
	Take map[string]bool `json:"take"`
}

func handleMergeItem(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		owner := ownerOf(c)
		id := c.Param("id")
		if id == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "id required"})
			return
		}
		var body mergeBody
		if err := c.ShouldBindJSON(&body); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "参数不合法"})
			return
		}
		it, err := store.getItem(owner, id)
		if err != nil || it == nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "条目不存在"})
			return
		}
		// 以服务端当前值为基底，逐字段按 take 决定来源
		merged := map[string]string{
			"title": it.Title, "url": it.URL, "lan_url": it.LanURL, "wan_url": it.WanURL,
			"icon": it.Icon, "group_id": it.GroupID, "pos": itoa(it.Pos), "container_id": it.ContainerID,
		}
		for _, f := range mergeFields {
			if body.Take[f] { // 采用本地值
				if v, ok := body.Local[f]; ok {
					if sv := toStringValue(v); sv != "" {
						merged[f] = sv
					}
				}
			} else if v, ok := body.Server[f]; ok {
				// 显式传服务端值时以传入为准（便于客户端把"另一端看到的值"带回来）
				if sv := toStringValue(v); sv != "" {
					merged[f] = sv
				}
			}
		}
		pos := it.Pos
		if n, err := parseIntSafe(merged["pos"]); err == nil {
			pos = n
		}
		now := time.Now().UTC().Format(time.RFC3339Nano)
		tx, err := store.db.Begin()
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		newRev, err := store.upsertItem(tx, owner, id, it.Type, merged["title"], merged["url"],
			merged["lan_url"], merged["wan_url"], merged["icon"], merged["group_id"],
			tagsJSON(it.Tags), pos, merged["container_id"], payloadOrEmpty(it.Payload), "merge", it.Rev+1, now)
		if err != nil {
			_ = tx.Rollback()
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		if err := tx.Commit(); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		hub.publish(owner, gin.H{"type": "change", "scope": "items", "id": id, "reason": "merge"})
		c.JSON(http.StatusOK, gin.H{"id": id, "rev": newRev, "merged": merged})
	}
}

func toStringValue(v any) string {
	switch t := v.(type) {
	case string:
		return strings.TrimSpace(t)
	case float64:
		return itoa(int(t))
	case int:
		return itoa(t)
	case bool:
		if t {
			return "1"
		}
		return "0"
	}
	return ""
}

// itoa / parseIntSafe：合并只处理字符串与整数，避免引入多余依赖。
func itoa(n int) string { return strconv.Itoa(n) }

func parseIntSafe(s string) (int, error) { return strconv.Atoi(strings.TrimSpace(s)) }

func payloadOrEmpty(p string) string {
	if strings.TrimSpace(p) == "" {
		return "{}"
	}
	return p
}
