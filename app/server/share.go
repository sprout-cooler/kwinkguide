package main

// 访客只读分享（P2-6）：生成一条带令牌的只读链接，发给家人/同事在任意浏览器打开即可看导航。
//
// 安全边界（这是本功能的核心）：
//  1. **只读**：分享端点只有 GET，不接受任何写操作；条目按 owner 过滤 deleted=0。
//  2. **令牌即凭证**：32 字节随机十六进制，不可猜测；可随时撤销（撤销即失效）。
//  3. **可过期**：默认 30 天，也可手动设1/7/30/365 天或永久；过期后接口直接 410。
//  4. **不泄漏身份**：分享接口不返回 owner uid、账号名、设备信息，只有导航内容与分类名。
//  5. **限流**：只做"每令牌每日读取计数"级别的防护不足，这里采用简单手段——
//     分享接口只读本地 SQLite，不产生外网流量与写放大；真正的防滥用交给 fnOS 网关登录态。
//
// 数据归属：share 行记录 owner_uid，所有查询都按它过滤，多用户之间互不可见。

import (
	"database/sql"
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

type shareRow struct {
	Token     string `json:"token"`
	Label     string `json:"label"`
	OwnerUID  string `json:"-"`
	CreatedAt string `json:"createdAt"`
	ExpiresAt string `json:"expiresAt"`
	Revoked   bool   `json:"revoked"`
}

type shareListItem struct {
	Token     string `json:"token"`
	Label     string `json:"label"`
	CreatedAt string `json:"createdAt"`
	ExpiresAt string `json:"expiresAt"`
	Revoked   bool   `json:"revoked"`
	Expired   bool   `json:"expired"`
	Path      string `json:"path"`
}

var shareDDL = `CREATE TABLE IF NOT EXISTS shares (
	token      TEXT PRIMARY KEY,
	owner_uid  TEXT NOT NULL,
	label      TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	expires_at TEXT NOT NULL DEFAULT '',
	revoked    INTEGER NOT NULL DEFAULT 0
)`

func (s *Store) initShares() {
	if _, err := s.db.Exec(shareDDL); err != nil {
		log.Printf("[share] init table failed: %v", err)
	}
	if _, err := s.db.Exec(`CREATE INDEX IF NOT EXISTS idx_shares_owner ON shares(owner_uid)`); err != nil {
		log.Printf("[share] init index failed: %v", err)
	}
}

// ---- 令牌与有效期 ----

// newShareToken 生成 256 位熵的随机十六进制令牌（crypto/rand，与设备令牌同源）。
func newShareToken() string { return randToken() }

// ttlDays 归一化：0 表示永久；其余限制在 1–3650 天。
func normalizeTTLDays(d int) int {
	switch {
	case d <= 0:
		return 0
	case d > 3650:
		return 3650
	default:
		return d
	}
}

// ---- 数据访问 ----

func (s *Store) CreateShare(owner, label string, ttlDays int) (shareListItem, error) {
	token := newShareToken()
	now := time.Now().UTC()
	expires := ""
	if d := normalizeTTLDays(ttlDays); d > 0 {
		expires = now.AddDate(0, 0, d).Format(time.RFC3339)
	}
	if _, err := s.db.Exec(
		`INSERT INTO shares (token, owner_uid, label, created_at, expires_at, revoked) VALUES (?,?,?,?,?,0)`,
		token, owner, strings.TrimSpace(label), now.Format(time.RFC3339), expires); err != nil {
		return shareListItem{}, err
	}
	return shareListItem{
		Token: token, Label: label, CreatedAt: now.Format(time.RFC3339), ExpiresAt: expires,
	}, nil
}

func (s *Store) ListShares(owner string) ([]shareListItem, error) {
	rows, err := s.db.Query(
		`SELECT token, label, created_at, expires_at, revoked FROM shares WHERE owner_uid=? ORDER BY created_at DESC`, owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []shareListItem{}
	now := time.Now().UTC()
	for rows.Next() {
		var it shareListItem
		var revoked int
		if err := rows.Scan(&it.Token, &it.Label, &it.CreatedAt, &it.ExpiresAt, &revoked); err != nil {
			return nil, err
		}
		it.Revoked = revoked == 1
		it.Expired = it.ExpiresAt != "" && it.ExpiresAt < now.Format(time.RFC3339)
		out = append(out, it)
	}
	return out, rows.Err()
}

func (s *Store) RevokeShare(owner, token string) error {
	res, err := s.db.Exec(`UPDATE shares SET revoked=1 WHERE token=? AND owner_uid=?`, token, owner)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return sql.ErrNoRows // 不属于该账号的令牌：一律当作不存在
	}
	return nil
}

// ResolveShare 按令牌取出归属者，并校验撤销/过期。
func (s *Store) ResolveShare(token string) (string, bool) {
	var owner string
	var expires string
	var revoked int
	err := s.db.QueryRow(`SELECT owner_uid, expires_at, revoked FROM shares WHERE token=?`, token).
		Scan(&owner, &expires, &revoked)
	if err != nil || revoked == 1 {
		return "", false
	}
	if expires != "" && expires < time.Now().UTC().Format(time.RFC3339) {
		return "", false
	}
	return owner, true
}

// ---- 接口 ----

func handleShareCreate(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		var body struct {
			Label   string `json:"label"`
			TTLDays int    `json:"ttl_days"`
		}
		_ = c.ShouldBindJSON(&body)
		it, err := store.CreateShare(ownerOf(c), body.Label, body.TTLDays)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		log.Printf("[share] create owner=%s label=%q token=%s…", ownerOf(c), it.Label, it.Token[:8])
		c.JSON(http.StatusOK, it)
	}
}

func handleShareList(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		list, err := store.ListShares(ownerOf(c))
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"shares": list})
	}
}

func handleShareRevoke(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		token := c.Param("token")
		if token == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "token required"})
			return
		}
		if err := store.RevokeShare(ownerOf(c), token); err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "分享不存在或已失效"})
			return
		}
		log.Printf("[share] revoke owner=%s token=%s…", ownerOf(c), token[:8])
		c.JSON(http.StatusOK, gin.H{"ok": true})
	}
}

// handleShareData GET /api/share/:token —— 公开只读：导航内容 + 分类，不含任何身份信息。
func handleShareData(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		token := c.Param("token")
		owner, ok := store.ResolveShare(token)
		if !ok {
			c.JSON(http.StatusNotFound, gin.H{"error": "分享不存在、已撤销或已过期"})
			return
		}
		items, err := store.ListItems(owner)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		out := make([]map[string]interface{}, 0, len(items))
		for _, it := range items {
			m := MarshalItem(it)
			delete(m, "origin") // 分享视图不需要来源标记
			out = append(out, m)
		}
		// 分类名（分享者自建分类才有意义）
		groups := []map[string]interface{}{}
		if raw, _, err := store.GetSetting(owner, "nav.groups"); err == nil && raw != "" {
			_ = json.Unmarshal([]byte(raw), &groups)
		}
		c.JSON(http.StatusOK, gin.H{
			"items":  out,
			"groups": groups,
			"label":  store.shareLabel(token),
			"shared": true,
		})
	}
}

func (s *Store) shareLabel(token string) string {
	var label string
	_ = s.db.QueryRow(`SELECT label FROM shares WHERE token=?`, token).Scan(&label)
	return label
}
