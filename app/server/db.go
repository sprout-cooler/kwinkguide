package main

// SQLite 数据层（M0 建Schema；CRUD 与 opLog 写入 M1 实现）
// 驱动选型：modernc.org/sqlite（纯 Go，无 CGO）——Windows 开发机可交叉编译
// linux/amd64 与 linux/arm64，不需要目标机 C 工具链。

import (
	"database/sql"

	_ "modernc.org/sqlite"
)

// schema 与开发说明.md §5.1 保持一致；每条记录必须带同步元数据。
const schema = `
CREATE TABLE IF NOT EXISTS items (
  id              TEXT PRIMARY KEY,          -- UUIDv7，端侧可生成
  owner_uid       TEXT NOT NULL,             -- 数据归属（网关 X-Trim-Userid / 令牌绑定 uid）
  type            TEXT NOT NULL,             -- link / container / group / widget
  title           TEXT NOT NULL DEFAULT '',
  url             TEXT NOT NULL DEFAULT '',
  lan_url         TEXT NOT NULL DEFAULT '',  -- 内网地址（智能切换）
  wan_url         TEXT NOT NULL DEFAULT '',  -- 外网地址
  icon            TEXT NOT NULL DEFAULT '',
  group_id        TEXT NOT NULL DEFAULT '',
  pos             INTEGER NOT NULL DEFAULT 0,
  container_id    TEXT NOT NULL DEFAULT '',  -- 关联 Docker 容器
  payload         TEXT NOT NULL DEFAULT '{}',-- 小组件配置 JSON
  deleted         INTEGER NOT NULL DEFAULT 0,-- 软删（tombstone）
  rev             INTEGER NOT NULL DEFAULT 1,-- 单调递增版本
  updated_at      TEXT NOT NULL,             -- 服务端时间为准
  field_updated_at TEXT NOT NULL DEFAULT '{}',
  origin          TEXT NOT NULL DEFAULT '',  -- 最后写入设备
  content_hash    TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_items_owner   ON items(owner_uid, deleted);
CREATE INDEX IF NOT EXISTS idx_items_cursor  ON items(owner_uid, updated_at);

CREATE TABLE IF NOT EXISTS op_log (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  id          TEXT NOT NULL,
  op          TEXT NOT NULL,                 -- upsert / delete
  rev         INTEGER NOT NULL,
  updated_at  TEXT NOT NULL,
  origin      TEXT NOT NULL DEFAULT '',
  owner_uid   TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_oplog_seq ON op_log(seq);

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
  token_hash  TEXT NOT NULL,                 -- 只存 hash，禁止明文令牌
  last_seen   TEXT NOT NULL,
  min_cursor  INTEGER NOT NULL DEFAULT 0     -- tombstone 回收依据
);
`

func openDB(path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", path+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(4) // SQLite 写并发低，控制连接数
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
