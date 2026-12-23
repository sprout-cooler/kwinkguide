package main

// 条目标签（多标签，随条目同步）。
//
// 存储：items.tags 存 JSON 数组文本（如 ["工作","常用"]），旧库由 openDB 补列，默认 '[]'。
// 同步：change.item 里是 Go 字段名 `Tags`（[]string）；全量接口 /api/items 里是小写 `tags`。
//
// 兼容策略（必须遵守，否则旧端编辑会丢标签或旧数据报错）：
//   · 旧库没有 tags 列 → 启动时 ALTER TABLE 补列，默认 '[]'（旧条目自然得到空标签）；
//   · 旧客户端不认识 Tags → 推送时该字段缺省（nil）→ 服务端**保留已有标签**，不抹掉；
//   · 新客户端显式传 [] 才表示"清空标签"（nil 与空数组语义不同，不能合并处理）。

import (
	"encoding/json"
	"strings"
	"unicode/utf8"
)

const (
	// maxTagCount / maxTagRunes 服务端上限：标签是展示用的小标记，不承载长文本。
	maxTagCount = 8
	maxTagRunes = 24
)

// normalizeTags 规整标签：去首尾空白与前置 #、去空、去重（保序）、限长限量。
func normalizeTags(in []string) []string {
	out := make([]string, 0, len(in))
	seen := map[string]bool{}
	for _, raw := range in {
		t := strings.TrimSpace(strings.TrimLeft(raw, "#＃"))
		t = strings.TrimSpace(t)
		if t == "" {
			continue
		}
		if utf8.RuneCountInString(t) > maxTagRunes {
			t = strings.TrimSpace(string([]rune(t)[:maxTagRunes]))
		}
		if t == "" || seen[t] {
			continue
		}
		seen[t] = true
		out = append(out, t)
		if len(out) >= maxTagCount {
			break
		}
	}
	return out
}

// tagsJSON 把标签规整后序列化成落库/哈希用的 JSON 文本（永不返回空串）。
func tagsJSON(tags []string) string {
	b, err := json.Marshal(normalizeTags(tags))
	if err != nil {
		return "[]"
	}
	return string(b)
}

// parseTags 读取落库的 JSON 文本；非法/空值一律回落空数组（旧数据不能报错）。
func parseTags(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return []string{}
	}
	var arr []string
	if err := json.Unmarshal([]byte(raw), &arr); err != nil {
		return []string{}
	}
	return normalizeTags(arr)
}
