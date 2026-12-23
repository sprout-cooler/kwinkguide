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
	"strconv"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

// ownerLocal 是骨架期的单用户占位。生产环境 owner_uid 由网关 X-Trim-Userid 决定，
// 同一份代码在绑定真实用户后自动按 uid 隔离，无需改 Store 逻辑。
const ownerLocal = "local"

// itemRow 映射 items 表一行。
//
// ⚠️ JSON tag 是**线上协议的一部分**，不要随手改成小写：
// 变更增量里的 change.item 用的是 Go 字段名（ID / LanURL / Deleted …），
// 两端客户端（插件 shared/sync.js、Web src/sync.js）都按这套名字读；
// 而全量接口 /api/items 走 MarshalItem 的小写蛇形。两套形状各司其职，改一处必须改两处。
type itemRow struct {
	ID           string   `json:"ID"`
	OwnerUID     string   `json:"OwnerUID"`
	Type         string   `json:"Type"`
	Title        string   `json:"Title"`
	URL          string   `json:"URL"`
	LanURL       string   `json:"LanURL"`
	WanURL       string   `json:"WanURL"`
	Icon         string   `json:"Icon"`
	GroupID      string   `json:"GroupID"`
	Tags         []string `json:"Tags"`
	Pos          int      `json:"Pos"`
	ContainerID  string   `json:"ContainerID"`
	Payload      string   `json:"Payload"`
	Deleted      int      `json:"Deleted"`
	Rev          int      `json:"Rev"`
	UpdatedAt    string   `json:"UpdatedAt"`
	FieldUpdated string   `json:"FieldUpdated"`
	Origin       string   `json:"Origin"`
	ContentHash  string   `json:"ContentHash"`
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
  tags            TEXT NOT NULL DEFAULT '[]',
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
-- 按 owner + seq 的增量拉取索引（游标推进时避免全表扫 seq）
CREATE INDEX IF NOT EXISTS idx_oplog_owner_seq ON op_log(owner_uid, seq);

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
	// 旧库补列（条目 tags，0.5.64 新增）：SQLite 的 ALTER TABLE 没有 IF NOT EXISTS，
	// 先用 PRAGMA 判断列是否存在，避免把"列已存在"当错误忽略掉真正的失败。
	if err := ensureColumn(db, "items", "tags", "tags TEXT NOT NULL DEFAULT '[]'"); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

// ensureColumn 若表缺少某列则补上（用于跨版本升级的轻量迁移）。
func ensureColumn(db *sql.DB, table, column, ddl string) error {
	rows, err := db.Query("PRAGMA table_info(" + table + ")")
	if err != nil {
		return err
	}
	found := false
	for rows.Next() {
		var cid, notNull, pk int
		var name, typ string
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &typ, &notNull, &dflt, &pk); err != nil {
			rows.Close()
			return err
		}
		if name == column {
			found = true
		}
	}
	rows.Close()
	if found {
		return nil
	}
	_, err = db.Exec("ALTER TABLE " + table + " ADD COLUMN " + ddl)
	return err
}

// scanItem 从行扫描出 itemRow。
func scanItem(rows *sql.Rows) (*itemRow, error) {
	it := &itemRow{}
	var payload, fieldUpdated, tagsRaw sql.NullString
	err := rows.Scan(
		&it.ID, &it.OwnerUID, &it.Type, &it.Title, &it.URL, &it.LanURL, &it.WanURL,
		&it.Icon, &it.GroupID, &tagsRaw, &it.Pos, &it.ContainerID, &payload, &it.Deleted,
		&it.Rev, &it.UpdatedAt, &fieldUpdated, &it.Origin, &it.ContentHash,
	)
	it.Tags = parseTags(tagsRaw.String)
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
func (s *Store) upsertItem(tx *sql.Tx, owner, id, typ, title, url, lanURL, wanURL, icon, groupID, tags string, pos int, containerID, payload, origin string, rev int, updatedAt string) (int, error) {
	if updatedAt == "" {
		updatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	}
	tags = tagsJSON(parseTags(tags))
	// 取当前 rev 作为基线，新 rev = max(当前, 传入)+1
	var curRev int
	_ = tx.QueryRow("SELECT rev FROM items WHERE id=?", id).Scan(&curRev)
	newRev := rev
	if curRev >= newRev {
		newRev = curRev + 1
	}
	_, err := tx.Exec(`
		INSERT INTO items (id, owner_uid, type, title, url, lan_url, wan_url, icon, group_id, tags, pos, container_id, payload, deleted, rev, updated_at, origin, content_hash)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?)
		ON CONFLICT(id) DO UPDATE SET
			owner_uid=excluded.owner_uid, type=excluded.type, title=excluded.title,
			url=excluded.url, lan_url=excluded.lan_url, wan_url=excluded.wan_url,
			icon=excluded.icon, group_id=excluded.group_id, tags=excluded.tags, pos=excluded.pos,
			container_id=excluded.container_id, payload=excluded.payload,
			deleted=0, rev=excluded.rev, updated_at=excluded.updated_at, origin=excluded.origin,
			content_hash=excluded.content_hash
	`, id, owner, typ, title, url, lanURL, wanURL, icon, groupID, tags, pos, containerID, payload, newRev, updatedAt, origin,
		itemContentHash(typ, title, url, lanURL, wanURL, icon, groupID, tags, pos, containerID))
	if err != nil {
		return 0, err
	}
	if _, err := tx.Exec("INSERT INTO op_log (id, op, rev, updated_at, origin, owner_uid) VALUES (?, 'upsert', ?, ?, ?, ?)",
		id, newRev, updatedAt, origin, owner); err != nil {
		return 0, err
	}
	return newRev, nil
}

// softDelete 软删一条条目并追加 op_log，返回最终 rev。
func (s *Store) softDelete(tx *sql.Tx, owner, id string, rev int, updatedAt, origin string) (int, error) {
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
		return 0, err
	}
	if _, err := tx.Exec("INSERT INTO op_log (id, op, rev, updated_at, origin, owner_uid) VALUES (?, 'delete', ?, ?, ?, ?)",
		id, newRev, updatedAt, origin, owner); err != nil {
		return 0, err
	}
	return newRev, nil
}

// MaxSeq 返回 op_log 当前最大 seq（全局单调，用于客户端初始化/校准游标）。
// 客户端发现自己的 cursor 大于它 → 说明服务端数据被重建/回滚，必须重置游标补拉。
func (s *Store) MaxSeq() (int64, error) {
	var n int64
	err := s.db.QueryRow("SELECT COALESCE(MAX(seq),0) FROM op_log").Scan(&n)
	return n, err
}

// GetChanges 按 seq 游标拉取增量（核心同步读取路径）。
// 响应附带 max_seq：客户端据此判断"游标是否超前于服务端"（数据重建场景）。
func (s *Store) GetChanges(owner string, cursor int64, limit int) ([]change, int64, bool, int64, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	maxSeq, err := s.MaxSeq()
	if err != nil {
		return nil, cursor, false, 0, err
	}
	rows, err := s.db.Query(`
		SELECT seq, id, op, rev, updated_at, origin, owner_uid
		FROM op_log WHERE owner_uid=? AND seq>? ORDER BY seq ASC LIMIT ?`,
		owner, cursor, limit+1)
	if err != nil {
		return nil, cursor, false, maxSeq, err
	}
	defer rows.Close()

	// 始终初始化为空切片：无增量时序列化成 [] 而不是 null（客户端可以直接 for...of）
	out := make([]change, 0, limit)
	next := cursor
	hasMore := false
	for rows.Next() {
		c := change{}
		if err := rows.Scan(&c.Seq, &c.ID, &c.Op, &c.Rev, &c.UpdatedAt, &c.Origin, &c.OwnerUID); err != nil {
			return nil, cursor, false, maxSeq, err
		}
		if len(out) == limit {
			hasMore = true
			break
		}
		if c.Op == "upsert" {
			it, err := s.getItem(owner, c.ID)
			if err != nil {
				return nil, cursor, false, maxSeq, err
			}
			c.Item = it
		}
		out = append(out, c)
		next = c.Seq
	}
	return out, next, hasMore, maxSeq, nil
}

// TouchDeviceCursor 记录某设备已同步到的 seq（tombstone 回收的依据：所有设备都过了才可清）。
func (s *Store) TouchDeviceCursor(deviceID string, cursor int64) {
	if deviceID == "" || cursor <= 0 {
		return
	}
	_, _ = s.db.Exec("UPDATE devices SET min_cursor=?, last_seen=? WHERE device_id=?",
		cursor, time.Now().UTC().Format(time.RFC3339), deviceID)
}

// ---- op_log 历史回收（tombstone / 变更日志不无限增长）----

// ChangeStats 历史变更统计：总条数、按策略可清理条数、以及判定依据。
type ChangeStats struct {
	Total         int64 `json:"total"`
	Prunable      int64 `json:"prunable"`
	MinCursor     int64 `json:"minCursor"`
	ActiveDevices int   `json:"activeDevices"`
	RetainDays    int   `json:"retainDays"`
	MaxSeq        int64 `json:"maxSeq"`
}

// activeDeviceFloor 取「最近 7 天活跃设备」里最慢的同步游标。
// ⚠️ 只有所有活跃设备的游标都过了某条记录，那条记录才可以删——否则离线设备回来时
// 会重新拉到已删的 tombstone 之前的历史，导致"删掉的条目复活"。返回 0 表示不可清理。
func (s *Store) activeDeviceFloor(owner string) (minCursor int64, active int) {
	cutoff := time.Now().UTC().AddDate(0, 0, -7).Format(time.RFC3339)
	_ = s.db.QueryRow(`SELECT COUNT(*), COALESCE(MIN(min_cursor),0) FROM devices
		WHERE owner_uid=? AND last_seen>=?`, owner, cutoff).Scan(&active, &minCursor)
	return
}

// ChangeStats 统计变更历史（retainDays 少于 7 天按 7 天兜底，避免误删）。
func (s *Store) ChangeStats(owner string, retainDays int) (ChangeStats, error) {
	if retainDays < 7 {
		retainDays = 7
	}
	st := ChangeStats{RetainDays: retainDays}
	if err := s.db.QueryRow("SELECT COUNT(*) FROM op_log WHERE owner_uid=?", owner).Scan(&st.Total); err != nil {
		return st, err
	}
	st.MaxSeq, _ = s.MaxSeq()
	st.MinCursor, st.ActiveDevices = s.activeDeviceFloor(owner)
	if st.MinCursor > 0 {
		cutoff := time.Now().UTC().AddDate(0, 0, -retainDays).Format(time.RFC3339Nano)
		_ = s.db.QueryRow(`SELECT COUNT(*) FROM op_log WHERE owner_uid=? AND seq<=? AND updated_at<?`,
			owner, st.MinCursor, cutoff).Scan(&st.Prunable)
	}
	return st, nil
}

// PruneChanges 清理历史变更记录，返回删除条数。
// 双重保险：① 至少保留 retainDays 天；② 只删 seq <= 最慢活跃设备游标的部分。
func (s *Store) PruneChanges(owner string, retainDays int) (int64, error) {
	if retainDays < 7 {
		retainDays = 7
	}
	minCursor, active := s.activeDeviceFloor(owner)
	if minCursor <= 0 || active == 0 {
		return 0, nil // 没有活跃设备同步进度可依据 → 不动任何历史
	}
	cutoff := time.Now().UTC().AddDate(0, 0, -retainDays).Format(time.RFC3339Nano)
	res, err := s.db.Exec(`DELETE FROM op_log WHERE owner_uid=? AND seq<=? AND updated_at<?`,
		owner, minCursor, cutoff)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	if n > 0 {
		log.Printf("[prune] owner=%s deleted %d op_log rows (<=seq %d, older than %dd, active devices=%d)",
			owner, n, minCursor, retainDays, active)
	}
	return n, nil
}

func (s *Store) getItem(owner, id string) (*itemRow, error) {
	rows, err := s.db.Query(`
		SELECT id, owner_uid, type, title, url, lan_url, wan_url, icon, group_id, tags, pos,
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
// Rev 是服务端最终采用的版本号（权威值）：客户端必须用它更新本地记账，
// 否则本地 rev 与服务端漂移 → 之后每次推送都误判 conflict（表现为"改了却同步不上"）。
type PushResult struct {
	ID       string   `json:"id"`
	Status   string   `json:"status"` // applied / conflict / ignored
	Rev      int      `json:"rev"`
	Conflict *itemRow `json:"conflict,omitempty"`
}

// currentRev 读取某条目当前 rev（不存在返回 0）。
func (s *Store) currentRev(tx *sql.Tx, owner, id string) int {
	rev, _, _, _ := s.itemState(tx, owner, id)
	return rev
}

// itemContentHash 条目内容哈希（幂等判定用：同 rev 且内容一致 = 真正的网络重试）。
// 只覆盖用户可见字段；删除态不参与（删除是单独一类操作）。
func itemContentHash(typ, title, url, lanURL, wanURL, icon, groupID, tags string, pos int, containerID string) string {
	raw := strings.Join([]string{typ, title, url, lanURL, wanURL, icon, groupID, tags, strconv.Itoa(pos), containerID}, "\x00")
	return sha256Hex(raw)
}

// itemState 读取条目的 (rev, deleted, content_hash, 是否存在)——
// 判定推送是"网络重试"还是"过期/撞版本写入"的关键。
func (s *Store) itemState(tx *sql.Tx, owner, id string) (rev int, deleted int, hash string, exists bool) {
	err := tx.QueryRow("SELECT rev, deleted, content_hash FROM items WHERE id=? AND owner_uid=?", id, owner).
		Scan(&rev, &deleted, &hash)
	if err != nil {
		return 0, 0, "", false
	}
	return rev, deleted, hash, true
}

// itemTagsOf 读取条目已有标签（旧客户端推送缺省 Tags 时用于保留）。
func (s *Store) itemTagsOf(tx *sql.Tx, owner, id string) []string {
	var raw string
	if err := tx.QueryRow("SELECT tags FROM items WHERE id=? AND owner_uid=?", id, owner).Scan(&raw); err != nil {
		return nil
	}
	return parseTags(raw)
}

// resolveTags 兼容旧客户端：Tags 缺省（nil）时沿用服务端已有标签；
// 显式传 [] 才表示清空。nil 与空数组必须区分，不能合并处理。
func (s *Store) resolveTags(tx *sql.Tx, owner, id string, in []string) []string {
	if in != nil {
		return in
	}
	return s.itemTagsOf(tx, owner, id)
}

// PushChanges 应用客户端提交的增量（核心同步写入路径）。
// 顺序固定：PULL→MERGE→PUSH 的 PUSH 段；冲突按 LWW 判定，冲突副本保留。
// 每条结果都回传服务端最终 rev，客户端据此校准本地版本号。
//
// 幂等判定基于「条目当前状态」而不是 op_log 历史：
//
//	rev <  cur → 过期写入 → conflict（带回服务端副本）
//	rev == cur → 同类型操作视为网络重试 → ignored；不同类型（upsert/delete 相冲）→ conflict
//	rev >  cur → 正常写入 → applied（newRev = rev，与客户端记账一致）
//
// ⚠️ 旧实现用 "op_log 里是否已有 (id,rev)" 判幂等，会把「很早以前的同号 rev」也当重试忽略：
//
//	客户端版本号一旦回退（重装插件 / 换设备 / 页面重载丢失 rev），新编辑会被静默丢弃。
func (s *Store) PushChanges(owner string, incoming []change) ([]PushResult, error) {
	results := make([]PushResult, 0, len(incoming))
	for _, c := range incoming {
		res := PushResult{ID: c.ID}
		tx, err := s.db.Begin()
		if err != nil {
			return nil, err
		}
		curRev, deleted, curHash, exists := s.itemState(tx, owner, c.ID)

		// 幂等 / 过期 / 撞版本 判定
		if exists && c.Rev <= curRev {
			retryLike := false
			if c.Rev == curRev {
				if c.Op == "delete" {
					retryLike = deleted == 1
				} else if in := c.Item; in != nil && deleted == 0 {
					// 同 rev 且内容一致 → 真正的网络重试；
					// 同 rev 但内容不同 → 两端撞版本，必须判 conflict（不能静默丢写）
					retryLike = itemContentHash(in.Type, in.Title, in.URL, in.LanURL, in.WanURL,
						in.Icon, in.GroupID,
						tagsJSON(s.resolveTags(tx, owner, c.ID, in.Tags)), in.Pos, in.ContainerID) == curHash
				}
			}
			if retryLike {
				res.Status, res.Rev = "ignored", curRev
			} else {
				res.Status, res.Rev = "conflict", curRev
				if it, e := s.getItem(owner, c.ID); e == nil {
					res.Conflict = it
				}
			}
			tx.Commit()
			results = append(results, res)
			continue
		}

		if c.Op == "delete" {
			newRev, derr := s.softDelete(tx, owner, c.ID, c.Rev, c.UpdatedAt, c.Origin)
			if derr != nil {
				tx.Rollback()
				return nil, derr
			}
			res.Status, res.Rev = "applied", newRev
		} else { // upsert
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
			newRev, uerr := s.upsertItem(tx, owner, it.ID, it.Type, it.Title, it.URL, it.LanURL, it.WanURL,
				it.Icon, it.GroupID, tagsJSON(s.resolveTags(tx, owner, it.ID, it.Tags)),
				it.Pos, it.ContainerID, it.Payload, c.Origin, c.Rev, c.UpdatedAt)
			if uerr != nil {
				tx.Rollback()
				return nil, uerr
			}
			res.Status, res.Rev = "applied", newRev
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

func (s *Store) GetSetting(owner, key string) (string, int, error) {
	var v string
	var rev int
	err := s.db.QueryRow("SELECT value, rev FROM settings WHERE owner_uid=? AND key=?", owner, key).Scan(&v, &rev)
	if err == sql.ErrNoRows {
		return "", 0, nil
	}
	return v, rev, err
}

// SettingRev 读取某设置当前版本号（不存在返回 0）。
func (s *Store) SettingRev(owner, key string) (int, error) {
	var rev int
	err := s.db.QueryRow("SELECT rev FROM settings WHERE owner_uid=? AND key=?", owner, key).Scan(&rev)
	if err == sql.ErrNoRows {
		return 0, nil
	}
	return rev, err
}

// SetSetting 写入设置，返回写入后的版本号。
// ifRev > 0 时做乐观并发校验：与当前版本不一致返回 ErrSettingConflict（调用方回 409）。
var ErrSettingConflict = errors.New("setting rev mismatch")

func (s *Store) SetSetting(owner, key, value string, ifRev int) (int, error) {
	now := time.Now().UTC().Format(time.RFC3339)
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()
	var rev int
	_ = tx.QueryRow("SELECT rev FROM settings WHERE owner_uid=? AND key=?", owner, key).Scan(&rev)
	if ifRev > 0 && rev > 0 && rev != ifRev {
		return rev, ErrSettingConflict
	}
	newRev := rev + 1
	if _, err := tx.Exec(`
		INSERT INTO settings (owner_uid, key, value, rev, updated_at) VALUES (?,?,?,?,?)
		ON CONFLICT(owner_uid, key) DO UPDATE SET value=excluded.value, rev=?, updated_at=excluded.updated_at`,
		owner, key, value, newRev, now, newRev); err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return newRev, nil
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
	if _, err := s.upsertItem(tx, owner, id, "container", name, url, url, "", icon, "", "[]", 0, containerID, "{}", "server", 1, ""); err != nil {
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
		SELECT id, owner_uid, type, title, url, lan_url, wan_url, icon, group_id, tags, pos,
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

// MarshalItem 条目直出（Web UI 全量 / 增量 upsert 共用）。
// ⚠️ 必须带 deleted：客户端对 upsert 一律按"存活"落库，若该 id 当前已是 tombstone
// （同一页增量里 upsert 在前、delete 在后，或客户端只应用到一半），不下发删除态
// 就会把已删除的条目在客户端"复活"。
func MarshalItem(it *itemRow) map[string]interface{} {
	if it == nil {
		return nil
	}
	var payload map[string]interface{}
	_ = json.Unmarshal([]byte(it.Payload), &payload)
	if payload == nil {
		payload = map[string]interface{}{}
	}
	tags := it.Tags
	if tags == nil {
		tags = []string{} // 旧条目没有标签时下发 []，客户端无需判空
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
		"tags":         tags,
		"pos":          it.Pos,
		"container_id": it.ContainerID,
		"payload":      payload,
		"rev":          it.Rev,
		"updated_at":   it.UpdatedAt,
		"origin":       it.Origin,
		"deleted":      it.Deleted,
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

// ---- 定时清理：找出开启了自动清理的 owner ----

// ownersWithAutoPrune 返回开启了自动清理的 owner 列表。
// ⚠️ 默认关闭（oplog.autoPrune 缺省即不清理）——自动删历史不可逆，必须用户显式开启。
func (s *Store) ownersWithAutoPrune() []struct {
	owner string
} {
	out := []struct{ owner string }{}
	rows, err := s.db.Query(`SELECT DISTINCT owner_uid FROM settings WHERE key='oplog.autoPrune' AND value='1'`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var o string
		if rows.Scan(&o) == nil {
			out = append(out, struct{ owner string }{owner: o})
		}
	}
	return out
}

// RemoveAdoptedContainer 取消收录：把该容器对应的导航条目软删（走 op_log，各端同步删除）。
// 返回被移除的条目数。
func (s *Store) RemoveAdoptedContainer(owner, containerID string) (int, error) {
	if containerID == "" {
		return 0, nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()
	rows, err := tx.Query("SELECT id, rev FROM items WHERE owner_uid=? AND container_id=? AND deleted=0", owner, containerID)
	if err != nil {
		return 0, err
	}
	type row struct {
		id  string
		rev int
	}
	var list []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.id, &r.rev); err == nil {
			list = append(list, r)
		}
	}
	rows.Close()
	now := time.Now().UTC().Format(time.RFC3339Nano)
	for _, r := range list {
		if _, err := s.softDelete(tx, owner, r.id, r.rev+1, now, "server"); err != nil {
			return 0, err
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return len(list), nil
}
