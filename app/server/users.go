package main

// 多用户管理界面（P3-2.7）的数据接口：谁的哪些数据在自己名下。
//
// ⚠️ 只做**归属总览**，不做跨用户数据操作：
//   - 不提供"查看他人条目/删除他人条目"的接口——数据归属是同步模型的底线，
//     一旦开了越权口子，多用户隔离就形同虚设；
//   - 管理员也只能看到**统计信息**（条目数、最近活跃时间），看不到内容；
//   - 非管理员只看到自己；这与 fnOS 网关注入的 X-Trim-Isadmin 一致。
//
// 本机/局域网模式下没有 fnOS 登录态，接口返回 local 模式说明而非报错。

import (
	"net/http"

	"github.com/gin-gonic/gin"
)

// ownerStats 单个用户的归属统计。
type ownerStats struct {
	Owner    string `json:"owner"`
	Username string `json:"username,omitempty"`
	IsSelf   bool   `json:"isSelf"`
	IsAdmin  bool   `json:"isAdmin"`
	Items    int    `json:"items"`
	Devices  int    `json:"devices"`
	Shares   int    `json:"shares"`
	LastSeen string `json:"lastSeen,omitempty"`
}

// ListOwners 返回归属总览：管理员看全部（仅统计），普通用户只看自己。
func (s *Store) ListOwners(selfOwner string, isAdmin bool) []ownerStats {
	// 以 settings 表里出现过的 owner 与设备表里的 owner 取并集
	type agg struct {
		items   int
		devices int
		shares  int
		seen    string
	}
	buckets := map[string]*agg{}
	get := func(o string) *agg {
		if buckets[o] == nil {
			buckets[o] = &agg{}
		}
		return buckets[o]
	}

	rows, err := s.db.Query(`SELECT owner_uid, COUNT(*) FROM items WHERE deleted=0 GROUP BY owner_uid`)
	if err == nil {
		for rows.Next() {
			var o string
			var n int
			if rows.Scan(&o, &n) == nil {
				get(o).items = n
			}
		}
		rows.Close()
	}
	drows, err := s.db.Query(`SELECT owner_uid, COUNT(*), COALESCE(MAX(last_seen),'') FROM devices GROUP BY owner_uid`)
	if err == nil {
		for drows.Next() {
			var o, seen string
			var n int
			if drows.Scan(&o, &n, &seen) == nil {
				a := get(o)
				a.devices = n
				if seen > a.seen {
					a.seen = seen
				}
			}
		}
		drows.Close()
	}
	srows, err := s.db.Query(`SELECT owner_uid, COUNT(*) FROM shares WHERE revoked=0 GROUP BY owner_uid`)
	if err == nil {
		for srows.Next() {
			var o string
			var n int
			if srows.Scan(&o, &n) == nil {
				get(o).shares = n
			}
		}
		srows.Close()
	}

	out := []ownerStats{}
	for o, a := range buckets {
		if !isAdmin && o != selfOwner {
			continue // 非管理员只能看自己
		}
		out = append(out, ownerStats{
			Owner: o, IsSelf: o == selfOwner, Items: a.items,
			Devices: a.devices, Shares: a.shares, LastSeen: a.seen,
		})
	}
	// 当前用户即使没有任何数据也要出现（否则空库时界面像坏了）
	found := false
	for _, it := range out {
		if it.IsSelf {
			found = true
			break
		}
	}
	if !found {
		out = append(out, ownerStats{Owner: selfOwner, IsSelf: true})
	}
	sortOwnerStats(out)
	return out
}

func sortOwnerStats(list []ownerStats) {
	// 自己排最前，其余按条目数倒序，再按 owner 字典序（稳定可预期）
	for i := 1; i < len(list); i++ {
		for j := i; j > 0; j-- {
			a, b := list[j-1], list[j]
			less := false
			switch {
			case a.IsSelf != b.IsSelf:
				less = a.IsSelf
			case a.Items != b.Items:
				less = a.Items > b.Items
			default:
				less = a.Owner < b.Owner
			}
			if !less {
				break
			}
			list[j-1], list[j] = list[j], list[j-1]
		}
	}
}

func handleListOwners(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		owner := ownerOf(c)
		isAdmin := c.GetHeader("X-Trim-Isadmin") == "true"
		c.JSON(http.StatusOK, gin.H{
			"owners": store.ListOwners(owner, isAdmin),
			"self":   owner,
			"admin":  isAdmin,
		})
	}
}
