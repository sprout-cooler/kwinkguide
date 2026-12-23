package main

// 条目标签：规整规则、旧库迁移、旧客户端兼容（缺省 Tags 不抹掉已有标签）。
// 审核/用户要求：旧条目没有标签时不能报错、不能丢数据。

import (
	"database/sql"
	"path/filepath"
	"testing"
)

func TestNormalizeTags(t *testing.T) {
	got := normalizeTags([]string{" 工作 ", "#常用", "工作", "", "  ", "＃影视"})
	want := []string{"工作", "常用", "影视"}
	if len(got) != len(want) {
		t.Fatalf("归一化结果 %v，期望 %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("归一化结果 %v，期望 %v", got, want)
		}
	}
	// 超长标签截断到上限，数量截断到上限
	long := make([]rune, maxTagRunes+10)
	for i := range long {
		long[i] = '标'
	}
	got = normalizeTags([]string{string(long)})
	if len([]rune(got[0])) != maxTagRunes {
		t.Fatalf("超长标签应截断到 %d 个字符，实际 %d", maxTagRunes, len([]rune(got[0])))
	}
	many := make([]string, 0, maxTagCount+5)
	for i := 0; i < maxTagCount+5; i++ {
		many = append(many, string(rune('a'+i)))
	}
	if n := len(normalizeTags(many)); n != maxTagCount {
		t.Fatalf("标签数量应限制为 %d，实际 %d", maxTagCount, n)
	}
}

func TestTagsJSONAndParse(t *testing.T) {
	if s := tagsJSON(nil); s != "[]" {
		t.Fatalf("nil 标签应序列化成 []，实际 %q", s)
	}
	if got := parseTags(""); len(got) != 0 {
		t.Fatalf("空文本应得到空数组，实际 %v", got)
	}
	if got := parseTags("不是JSON"); len(got) != 0 {
		t.Fatalf("非法 JSON 应回落空数组（不能报错），实际 %v", got)
	}
	if got := parseTags(`[" 工作 ","#常用"]`); len(got) != 2 || got[0] != "工作" || got[1] != "常用" {
		t.Fatalf("解析结果异常: %v", got)
	}
}

// TestOpenDBMigratesLegacyItems 旧库（items 没有 tags 列）启动后自动补列，
// 旧条目读出来是空标签而不是报错。
func TestOpenDBMigratesLegacyItems(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.db")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	// 旧结构：与 schema 相同，但没有 tags 列
	if _, err := raw.Exec(`
CREATE TABLE items (
  id TEXT PRIMARY KEY, owner_uid TEXT NOT NULL, type TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '',
  lan_url TEXT NOT NULL DEFAULT '', wan_url TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT '', group_id TEXT NOT NULL DEFAULT '',
  pos INTEGER NOT NULL DEFAULT 0, container_id TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL DEFAULT '{}', deleted INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL,
  field_updated_at TEXT NOT NULL DEFAULT '{}', origin TEXT NOT NULL DEFAULT '',
  content_hash TEXT NOT NULL DEFAULT ''
);`); err != nil {
		t.Fatal(err)
	}
	if _, err := raw.Exec(`INSERT INTO items (id, owner_uid, type, title, updated_at)
		VALUES ('old-1', 'local', 'link', '旧条目', '2026-01-01T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	_ = raw.Close()

	db, err := openDB(path)
	if err != nil {
		t.Fatalf("旧库升级失败: %v", err)
	}
	defer db.Close()
	store := newStore(db)
	list, err := store.ListItems("local")
	if err != nil {
		t.Fatalf("旧库读取失败: %v", err)
	}
	if len(list) != 1 || list[0].Tags == nil || len(list[0].Tags) != 0 {
		t.Fatalf("旧条目应读出空标签数组，实际 %+v", list)
	}
}

// TestPushKeepsTagsForLegacyClients 旧客户端推送不携带 Tags（nil）时保留已有标签；
// 新客户端显式传 [] 才清空。
func TestPushKeepsTagsForLegacyClients(t *testing.T) {
	db, err := openDB(filepath.Join(t.TempDir(), "tags.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	store := newStore(db)

	item := func(title string, tags []string) change {
		return change{ID: "i1", Op: "upsert", Rev: 1, UpdatedAt: "2026-01-01T00:00:00Z", Origin: "test",
			Item: &itemRow{ID: "i1", Type: "link", Title: title, URL: "http://a", Tags: tags}}
	}
	if _, err := store.PushChanges("local", []change{item("标题A", []string{"工作", "#常用"})}); err != nil {
		t.Fatal(err)
	}
	// rev2：旧客户端（Tags 缺省 = nil）改标题
	c := item("标题B", nil)
	c.Rev = 2
	if _, err := store.PushChanges("local", []change{c}); err != nil {
		t.Fatal(err)
	}
	it, err := store.getItem("local", "i1")
	if err != nil {
		t.Fatal(err)
	}
	if it.Title != "标题B" || len(it.Tags) != 2 || it.Tags[0] != "工作" || it.Tags[1] != "常用" {
		t.Fatalf("旧客户端推送后标签应保留，实际 title=%q tags=%v", it.Title, it.Tags)
	}
	// rev3：新客户端显式清空
	c = item("标题C", []string{})
	c.Rev = 3
	if _, err := store.PushChanges("local", []change{c}); err != nil {
		t.Fatal(err)
	}
	it, err = store.getItem("local", "i1")
	if err != nil {
		t.Fatal(err)
	}
	if len(it.Tags) != 0 {
		t.Fatalf("显式传空数组应清空标签，实际 %v", it.Tags)
	}
}

// TestMarshalItemTagsAlwaysArray 全量接口对旧条目下发 []，客户端无需判空。
func TestMarshalItemTagsAlwaysArray(t *testing.T) {
	m := MarshalItem(&itemRow{ID: "x", Type: "link"})
	tags, ok := m["tags"].([]string)
	if !ok || tags == nil || len(tags) != 0 {
		t.Fatalf("tags 字段必须是空数组而不是 nil，实际 %#v", m["tags"])
	}
}
