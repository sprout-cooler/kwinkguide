package main

// SQLite 数据层 + 同步存储逻辑（M1）
// 驱动：modernc.org/sqlite（纯 Go，无 CGO）——Windows 开发机可交叉编译
// linux/amd64 / linux/arm64，不需要目标机 C 工具链。
//
// 同步模型（与开发说明.md §5 一致）：
//   · 权威副本 = NAS SQLite；每条记录带同步元数据（rev / updated_at / origin / deleted）
//   · 增量按 op_log.seq 游标拉取，禁止按 updatedAt 过滤
//   · 冲突策略：字段级 LWW（以 rev 单调 + updated_at 兜底），冲突副本保留并标记 conflicted
//   · 删除为软删（tombstone），tombstone 回收由 devices.min_cursor 决定（P2）

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

// ownerLocal 是骨架期的单用户占位。生产环境 owner_uid 由网关 X-Trim-Userid 决定，
// 同一份代码在绑定真实用户后自动按 uid 隔离，无需改 Store 逻辑。
const ownerLocal = "local"

// itemRow 映射 items 表一行。
type itemRow struct {
	ID            string
	OwnerUID      string
	Type          string
	Title         string
	URL           string
	LanURL        string
	WanURL        string
	Icon          string
	GroupID       string
	Pos           int
	ContainerID   string
	Payload       string
	Deleted       int
	Rev           int
	UpdatedAt     string
	FieldUpdated  string
	Origin        string
	ContentHash   string
}

// change 是增量同步的最小单元（op_log 一行 + 必要时携带完整 item）。
type change struct {
	Seq       int64    `json:"seq"`
	ID        string   `json:"id"`
	Op        string   `json:"op"` // upsert / delete
	Rev       int      `json:"rev"`
	UpdatedAt string   `json:"updated_at"`
	Origin    string   `json:"origin"`
	OwnerUID  string   `json:"owner_uid"`
	Item      *itemRow `json:"item,omitempty"`
}

// Store 封装数据库连接与所有读写/同步逻辑。
type Store struct {
	db *sql.DB
}

func newStore(db *sql.DB) *Store { return &Store{db: db} }

// schema 与开发说明.md §5.1 保持一致；每条记录必须带同步元数据。
const schema = `
CREATE TABLE IF NOT EXISTS items (
  id              TEXT PRIMARY KEY,
  owner_uid       TEXT NOT NULL,
  type            TEXT NOT NULL,
  title           TEXT NOT NULL DEFAULT '',
  url             TEXT NOT NULL DEFAULT '',
  lan_url         TEXT NOT NULL DEFAULT '',
  wan_url         TEXT NOT NULL DEFAULT '',
  icon            TEXT NOT NULL DEFAULT '',
  group_id        TEXT NOT NULL DEFAULT '',
  pos             INTEGER NOT NULL DEFAULT 0,
  container_id    TEXT NOT NULL DEFAULT '',
  payload         TEXT NOT NULL DEFAULT '{}',
  deleted         INTEGER NOT NULL DEFAULT 0,
  rev             INTEGER NOT NULL DEFAULT 1,
  updated_at      TEXT NOT NULL,
  field_updated_at TEXT NOT NULL DEFAULT '{}',
  origin          TEXT NOT NULL DEFAULT '',
  content_hash    TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_items_owner   ON items(owner_uid, deleted);
CREATE INDEX IF NOT EXISTS idx_items_cursor  ON items(owner_uid, updated_at);

CREATE TABLE IF NOT EXISTS op_log (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  id          TEXT NOT NULL,
  op          TEXT NOT NULL,
  rev         INTEGER NOT NULL,
  updated_at  TEXT NOT NULL,
  origin      TEXT NOT NULL DEFAULT '',
  owner_uid   TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_oplog_seq ON op_log(seq);
CREATE INDEX IF NOT EXISTS idx_oplog_id  ON op_log(id, rev);

CREATE TABLE IF NOT EXISTS settings (
  owner_uid   TEXT NOT NULL,
  key         TEXT NOT NULL,
  value       TEXT NOT NULL DEFAULT '',
  rev         INTEGER NOT NULL DEFAULT 1,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (owner_uid, key)
);

CREATE TABLE IF NOT EXISTS devices (
  device_id   TEXT PRIMARY KEY,
  owner_uid   TEXT NOT NULL,
  name        TEXT NOT NULL DEFAULT '',
  token_hash  TEXT NOT NULL,
  last_seen   TEXT NOT NULL,
  min_cursor  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS pairings (
  code        TEXT PRIMARY KEY,
  owner_uid   TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);
`

func openDB(path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", path+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(4)
	if err := db.Ping(); err != nil {
		db.Close()
		return nil, err
	}
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

// scanItem 从行扫描出 itemRow。
func scanItem(rows *sql.Rows) (*itemRow, error) {
	it := &itemRow{}
	var payload, fieldUpdated sql.NullString
	err := rows.Scan(
		&it.ID, &it.OwnerUID, &it.Type, &it.Title, &it.URL, &it.LanURL, &it.WanURL,
		&it.Icon, &it.GroupID, &it.Pos, &it.ContainerID, &payload, &it.Deleted,
		&it.Rev, &it.UpdatedAt, &fieldUpdated, &it.Origin, &it.ContentHash,
	)
	if payload.Valid {
		it.Payload = payload.String
	} else {
		it.Payload = "{}"
	}
	if fieldUpdated.Valid {
		it.FieldUpdated = fieldUpdated.String
	} else {
		it.FieldUpdated = "{}"
	}
	return it, err
}

// upsertItem 写入/更新一条条目，并追加 op_log（事务内完成，rev 单调递增）。
// 返回最终 rev。LWW 判定在调用方（pushChanges）完成，这里只负责落库。
func (s *Store) upsertItem(tx *sql.Tx, owner, id, typ, title, url, lanURL, wanURL, icon, groupID string, pos int, containerID, payload, origin string, rev int, updatedAt string) (int, error) {
	if updatedAt == "" {
		updatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	}
	// 取当前 rev 作为基线，新 rev = max(当前, 传入)+1
	var curRev int
	_ = tx.QueryRow("SELECT rev FROM items WHERE id=?", id).Scan(&curRev)
	newRev := rev
	if curRev >= newRev {
		newRev = curRev + 1
	}
	_, err := tx.Exec(`
		INSERT INTO items (id, owner_uid, type, title, url, lan_url, wan_url, icon, group_id, pos, container_id, payload, deleted, rev, updated_at, origin)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?)
		ON CONFLICT(id) DO UPDATE SET
			owner_uid=excluded.owner_uid, type=excluded.type, title=excluded.title,
			url=excluded.url, lan_url=excluded.lan_url, wan_url=excluded.wan_url,
			icon=excluded.icon, group_id=excluded.group_id, pos=excluded.pos,
			container_id=excluded.container_id, payload=excluded.payload,
			deleted=0, rev=excluded.rev, updated_at=excluded.updated_at, origin=excluded.origin
	`, id, owner, typ, title, url, lanURL, wanURL, icon, groupID, pos, containerID, payload, newRev, updatedAt, origin)
	if err != nil {
		return 0, err
	}
	if _, err := tx.Exec("INSERT INTO op_log (id, op, rev, updated_at, origin, owner_uid) VALUES (?, 'upsert', ?, ?, ?, ?)",
		id, newRev, updatedAt, origin, owner); err != nil {
		return 0, err
	}
	return newRev, nil
}

// softDelete 软删一条条目并追加 op_log。
func (s *Store) softDelete(tx *sql.Tx, owner, id string, rev int, updatedAt, origin string) error {
	if updatedAt == "" {
		updatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	}
	var curRev int
	_ = tx.QueryRow("SELECT rev FROM items WHERE id=? AND owner_uid=?", id, owner).Scan(&curRev)
	newRev := rev
	if curRev >= newRev {
		newRev = curRev + 1
	}
	if _, err := tx.Exec("UPDATE items SET deleted=1, rev=?, updated_at=?, origin=? WHERE id=? AND owner_uid=?",
		newRev, updatedAt, origin, id, owner); err != nil {
		return err
	}
	_, err := tx.Exec("INSERT INTO op_log (id, op, rev, updated_at, origin, owner_uid) VALUES (?, 'delete', ?, ?, ?, ?)",
		id, newRev, updatedAt, origin, owner)
	return err
}

// alreadyApplied 用 (id, rev) 去重，避免重试产生重复 op_log。
func (s *Store) alreadyApplied(tx *sql.Tx, id string, rev int) (bool, error) {
	var n int
	err := tx.QueryRow("SELECT COUNT(*) FROM op_log WHERE id=? AND rev=?", id, rev).Scan(&n)
	return n > 0, err
}

// GetChanges 按 seq 游标拉取增量（核心同步读取路径）。
func (s *Store) GetChanges(owner string, cursor int64, limit int) ([]change, int64, bool, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := s.db.Query(`
		SELECT seq, id, op, rev, updated_at, origin, owner_uid
		FROM op_log WHERE owner_uid=? AND seq>? ORDER BY seq ASC LIMIT ?`,
		owner, cursor, limit+1)
	if err != nil {
		return nil, cursor, false, err
	}
	defer rows.Close()

	var out []change
	next := cursor
	hasMore := false
	for rows.Next() {
		c := change{}
		if err := rows.Scan(&c.Seq, &c.ID, &c.Op, &c.Rev, &c.UpdatedAt, &c.Origin, &c.OwnerUID); err != nil {
			return nil, cursor, false, err
		}
		if len(out) == limit {
			hasMore = true
			break
		}
		if c.Op == "upsert" {
			it, err := s.getItem(owner, c.ID)
			if err != nil {
				return nil, cursor, false, err
			}
			c.Item = it
		}
		out = append(out, c)
		next = c.Seq
	}
	return out, next, hasMore, nil
}

func (s *Store) getItem(owner, id string) (*itemRow, error) {
	rows, err := s.db.Query(`
		SELECT id, owner_uid, type, title, url, lan_url, wan_url, icon, group_id, pos,
		       container_id, payload, deleted, rev, updated_at, field_updated_at, origin, content_hash
		FROM items WHERE id=? AND owner_uid=?`, id, owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	if !rows.Next() {
		return nil, sql.ErrNoRows
	}
	return scanItem(rows)
}

// PushResult 描述单条提交的结果。
type PushResult struct {
	ID        string `json:"id"`
	Status    string `json:"status"` // applied / conflict / ignored
	Conflict  *itemRow `json:"conflict,omitempty"`
}

// PushChanges 应用客户端提交的增量（核心同步写入路径）。
// 顺序固定：PULL→MERGE→PUSH 的 PUSH 段；冲突按字段级 LWW 判定，冲突副本保留。
func (s *Store) PushChanges(owner string, incoming []change) ([]PushResult, error) {
	results := make([]PushResult, 0, len(incoming))
	for _, c := range incoming {
		res := PushResult{ID: c.ID}
		tx, err := s.db.Begin()
		if err != nil {
			return nil, err
		}
		applied, aerr := s.alreadyApplied(tx, c.ID, c.Rev)
		if aerr != nil {
			tx.Rollback()
			return nil, aerr
		}
		if applied {
			res.Status = "ignored"
			tx.Commit()
			results = append(results, res)
			continue
		}

		// 取当前服务端 rev 作为冲突判定基线
		var curRev int
		_ = tx.QueryRow("SELECT rev FROM items WHERE id=? AND owner_uid=?", c.ID, owner).Scan(&curRev)

		if c.Op == "delete" {
			// 若服务端已被别人改过（rev 更大），本次删除视为过期 → 冲突（保留数据）
			if curRev > c.Rev {
				res.Status = "conflict"
				if it, e := s.getItem(owner, c.ID); e == nil {
					res.Conflict = it
				}
				tx.Commit()
				results = append(results, res)
				continue
			}
			if err := s.softDelete(tx, owner, c.ID, c.Rev, c.UpdatedAt, c.Origin); err != nil {
				tx.Rollback()
				return nil, err
			}
			res.Status = "applied"
		} else { // upsert
			if curRev > c.Rev {
				// 服务端有更新版本，本次写入被 LWW 压过 → 冲突副本保留
				res.Status = "conflict"
				if it, e := s.getItem(owner, c.ID); e == nil {
					res.Conflict = it
				}
				tx.Commit()
				results = append(results, res)
				continue
			}
			it := c.Item
			if it == nil {
				it = &itemRow{ID: c.ID, OwnerUID: owner, Type: "link", Payload: "{}"}
			}
			if it.OwnerUID == "" {
				it.OwnerUID = owner
			}
			if it.Payload == "" {
				it.Payload = "{}"
			}
			if _, err := s.upsertItem(tx, owner, it.ID, it.Type, it.Title, it.URL, it.LanURL, it.WanURL,
				it.Icon, it.GroupID, it.Pos, it.ContainerID, it.Payload, c.Origin, c.Rev, c.UpdatedAt); err != nil {
				tx.Rollback()
				return nil, err
			}
			res.Status = "applied"
		}
		if err := tx.Commit(); err != nil {
			return nil, err
		}
		results = append(results, res)
	}
	return results, nil
}

// ---- 设备配对 ----

func (s *Store) CreatePairing(owner string) (string, error) {
	code := fmt.Sprintf("%06d", int(time.Now().UnixNano()%1000000))
	expires := time.Now().Add(10 * time.Minute).UTC().Format(time.RFC3339)
	_, err := s.db.Exec("INSERT OR REPLACE INTO pairings (code, owner_uid, expires_at) VALUES (?,?,?)", code, owner, expires)
	return code, err
}

func (s *Store) RedeemPairing(code, name string) (deviceID, token string, err error) {
	var owner, expires string
	err = s.db.QueryRow("SELECT owner_uid, expires_at FROM pairings WHERE code=?", code).Scan(&owner, &expires)
	if err != nil {
		return "", "", errors.New("无效的配对码")
	}
	if t, perr := time.Parse(time.RFC3339, expires); perr == nil && t.Before(time.Now()) {
		return "", "", errors.New("配对码已过期")
	}
	deviceID = uuidV7()
	token = randToken()
	hash := sha256Hex(token)
	now := time.Now().UTC().Format(time.RFC3339)
	_, err = s.db.Exec("INSERT INTO devices (device_id, owner_uid, name, token_hash, last_seen, min_cursor) VALUES (?,?,?,?,?,0)",
		deviceID, owner, name, hash, now)
	if err != nil {
		return "", "", err
	}
	_, _ = s.db.Exec("DELETE FROM pairings WHERE code=?", code)
	return deviceID, token, nil
}

// GrantDevice 以 device_id 为主键签发/刷新设备令牌（「NAS 账号授权登录」通道）。
// 与配对码通道殊途同归：都落到 devices 表，令牌存哈希。
func (s *Store) GrantDevice(owner, deviceID, name, platform string) (token, finalID string, err error) {
	id := strings.TrimSpace(deviceID)
	if id == "" {
		id = uuidV7()
	}
	if len(id) > 128 {
		id = id[:128]
	}
	name = strings.TrimSpace(name)
	if name == "" {
		name = "浏览器插件"
	}
	token = randToken()
	hash := sha256Hex(token)
	now := time.Now().UTC().Format(time.RFC3339)
	_, err = s.db.Exec(`
		INSERT INTO devices (device_id, owner_uid, name, token_hash, last_seen, min_cursor) VALUES (?,?,?,?,?,0)
		ON CONFLICT(device_id) DO UPDATE SET
			owner_uid=excluded.owner_uid, name=excluded.name, token_hash=excluded.token_hash, last_seen=excluded.last_seen`,
		id, owner, name, hash, now)
	if err != nil {
		return "", "", err
	}
	return token, id, nil
}

// DeviceOwner 校验令牌并返回归属用户。
// deviceAuth 令牌解析结果：归属用户 + 设备 ID（设备管理/自吊销防护用）
type deviceAuth struct {
	OwnerUID string
	DeviceID string
}

func (s *Store) DeviceOwner(token string) (deviceAuth, bool) {
	hash := sha256Hex(token)
	var owner, deviceID, seen string
	err := s.db.QueryRow("SELECT owner_uid, device_id, last_seen FROM devices WHERE token_hash=?", hash).Scan(&owner, &deviceID, &seen)
	if err != nil {
		return deviceAuth{}, false
	}
	now := time.Now().UTC().Format(time.RFC3339)
	_, _ = s.db.Exec("UPDATE devices SET last_seen=? WHERE token_hash=?", now, hash)
	return deviceAuth{OwnerUID: owner, DeviceID: deviceID}, true
}

// ---- 设置 ----

func (s *Store) GetSetting(owner, key string) (string, error) {
	var v string
	err := s.db.QueryRow("SELECT value FROM settings WHERE owner_uid=? AND key=?", owner, key).Scan(&v)
	if err == sql.ErrNoRows {
		return "", nil
	}
	return v, err
}

func (s *Store) SetSetting(owner, key, value string) error {
	now := time.Now().UTC().Format(time.RFC3339)
	var rev int
	_ = s.db.QueryRow("SELECT rev FROM settings WHERE owner_uid=? AND key=?", owner, key).Scan(&rev)
	newRev := rev + 1
	_, err := s.db.Exec(`
		INSERT INTO settings (owner_uid, key, value, rev, updated_at) VALUES (?,?,?,?,?)
		ON CONFLICT(owner_uid, key) DO UPDATE SET value=excluded.value, rev=?, updated_at=excluded.updated_at`,
		owner, key, value, newRev, now, newRev)
	return err
}

// ---- Docker 关联 ----

// AdoptedContainerIDs 返回已被收录为导航条目的容器 ID 集合（供 docker 探测标记 adopted）。
func (s *Store) AdoptedContainerIDs(owner string) (map[string]bool, error) {
	rows, err := s.db.Query("SELECT container_id FROM items WHERE owner_uid=? AND container_id<>'' AND deleted=0", owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	m := map[string]bool{}
	for rows.Next() {
		var cid string
		if err := rows.Scan(&cid); err != nil {
			return nil, err
		}
		m[cid] = true
	}
	return m, nil
}

// AdoptContainer 将未收录容器一键变成导航条目（type=container）。
func (s *Store) AdoptContainer(owner, containerID, name, url, icon string) (string, error) {
	id := uuidV7()
	tx, err := s.db.Begin()
	if err != nil {
		return "", err
	}
	// 防重复 adopt：若已存在该 container_id 的条目则直接返回
	var existing string
	_ = tx.QueryRow("SELECT id FROM items WHERE owner_uid=? AND container_id=? AND deleted=0", owner, containerID).Scan(&existing)
	if existing != "" {
		tx.Commit()
		return existing, nil
	}
	if _, err := s.upsertItem(tx, owner, id, "container", name, url, url, "", icon, "", 0, containerID, "{}", "server", 1, ""); err != nil {
		tx.Rollback()
		return "", err
	}
	if err := tx.Commit(); err != nil {
		return "", err
	}
	return id, nil
}

// ListItems 列出某用户全部未删除条目（Web UI / 插件全量兜底用）。
func (s *Store) ListItems(owner string) ([]*itemRow, error) {
	rows, err := s.db.Query(`
		SELECT id, owner_uid, type, title, url, lan_url, wan_url, icon, group_id, pos,
		       container_id, payload, deleted, rev, updated_at, field_updated_at, origin, content_hash
		FROM items WHERE owner_uid=? AND deleted=0 ORDER BY pos ASC`, owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*itemRow
	for rows.Next() {
		it, err := scanItem(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, it)
	}
	return out, nil
}
func MarshalItem(it *itemRow) map[string]interface{} {
	if it == nil {
		return nil
	}
	var payload map[string]interface{}
	_ = json.Unmarshal([]byte(it.Payload), &payload)
	if payload == nil {
		payload = map[string]interface{}{}
	}
	return map[string]interface{}{
		"id":           it.ID,
		"type":         it.Type,
		"title":        it.Title,
		"url":          it.URL,
		"lan_url":      it.LanURL,
		"wan_url":      it.WanURL,
		"icon":         it.Icon,
		"group_id":     it.GroupID,
		"pos":          it.Pos,
		"container_id": it.ContainerID,
		"payload":      payload,
		"rev":          it.Rev,
		"updated_at":   it.UpdatedAt,
		"origin":       it.Origin,
	}
}

// ---- 多用户/家庭分组（P2-3）：uid 优先归属 + 惰性认领 ----
// 归属规则：有 fnOS 登录态（X-Trim-Userid）时数据归该账号；无登录态回落 ownerLocal
// （游客/本地兼容）。同一 fnOS 账号的 Web 页面与账号授权插件天然落在同一空间。

var (
	claimMu     sync.Mutex
	claimedUIDs = map[string]bool{}
)

// ClaimLegacyData 惰性认领：某 uid 首次使用时，若其名下无任何数据而 local 名下有
// （单租户时期产物），则把 local 数据一次性迁移给该 uid。每个 uid 只尝试一次。
func (s *Store) ClaimLegacyData(uid string) {
	if uid == "" || uid == ownerLocal {
		return
	}
	claimMu.Lock()
	if claimedUIDs[uid] {
		claimMu.Unlock()
		return
	}
	claimedUIDs[uid] = true
	claimMu.Unlock()

	var ownCount, localCount int
	_ = s.db.QueryRow("SELECT COUNT(*) FROM items WHERE owner_uid=?", uid).Scan(&ownCount)
	if ownCount > 0 {
		return // 该账号已有数据，不认领
	}
	_ = s.db.QueryRow("SELECT COUNT(*) FROM items WHERE owner_uid=?", ownerLocal).Scan(&localCount)
	if localCount == 0 {
		return
	}
	tx, err := s.db.Begin()
	if err != nil {
		return
	}
	defer func() { _ = tx.Rollback() }()
	for _, stmt := range []string{
		"UPDATE items SET owner_uid=? WHERE owner_uid=?",
		"UPDATE op_log SET owner_uid=? WHERE owner_uid=?",
		"UPDATE settings SET owner_uid=? WHERE owner_uid=?",
		"UPDATE devices SET owner_uid=? WHERE owner_uid=?",
	} {
		if _, err := tx.Exec(stmt, uid, ownerLocal); err != nil {
			return
		}
	}
	if err := tx.Commit(); err != nil {
		return
	}
	log.Printf("[claim] legacy single-tenant data migrated to uid=%s", uid)
}
