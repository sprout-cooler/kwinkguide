package main

// 书签导入（P2-2）：Chrome/Edge 导出的 Netscape 书签 HTML + WeTab 等工具导出的 JSON。
//
// 设计要点：
//  1. **文件夹 → 分类**：Netscape 的 <DL>/<H3> 层级天然对应导航分类，导入时并入 settings 的
//     `nav.groups`（[{id,name,icon}]，与两端 UI 同构），条目 group_id 指向新建/已有分类 id。
//  2. **幂等去重**：按规范化 URL（去末尾斜杠、小写 host、忽略 fragment）判重——重复导入同一份文件
//     不会产生第二份条目，这是"导入"最容易被投诉的点。
//  3. **宽容解析**：Netscape 书签文件不是合法 XML（<DT>/<p> 不闭合），用行级容错扫描而非严格解析器；
//     JSON 侧递归遍历任意结构，凡是带 url + title 的对象都收，兼容 WeTab 等各家导出差异。
//  4. **一次性成本**：仅在用户手动上传时解析，无常驻开销、无定时任务。

import (
	"database/sql"
	"encoding/json"
	"html"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
)

const (
	importMaxBookmarks = 2000
	importMaxBytes     = 8 << 20
)

type importBookmark struct {
	Title string
	URL   string
	Icon  string
	Path  []string // 所属文件夹层级（最外层在前）
}

type importStats struct {
	Total     int      `json:"total"`     // 文件里解析出的书签总数
	Imported  int      `json:"imported"`  // 新建成功
	Skipped   int      `json:"skipped"`   // 重复/非法被跳过
	GroupsNew int      `json:"groupsNew"` // 新建分类数
	Truncated bool     `json:"truncated"` // 是否因超过上限被截断
	Notes     []string `json:"notes"`     // 面向用户的提示（如"未识别到书签"）
}

// ---- Netscape（Chrome/Edge/Firefox 书签 HTML）解析 ----

var (
	reH3    = regexp.MustCompile(`(?is)<DT><H3[^>]*>(.*?)</H3>`)
	reA     = regexp.MustCompile(`(?is)<DT><A\s[^>]*HREF="([^"]*)"[^>]*>(.*?)</A>`)
	reClose = regexp.MustCompile(`(?is)</DL>`)
	reTags  = regexp.MustCompile(`(?is)<[^>]+>`) // 标题里的残留标签
)

// parseNetscapeBookmarks 容错解析书签 HTML：逐行扫描 + <DL> 层级栈。
func parseNetscapeBookmarks(raw string) []importBookmark {
	var out []importBookmark
	var stack []string
	for _, line := range strings.Split(raw, "\n") {
		if m := reH3.FindStringSubmatch(line); m != nil {
			name := strings.TrimSpace(cleanHTMLText(m[1]))
			if name != "" {
				stack = append(stack, name) // 进入子文件夹
			}
			continue
		}
		if m := reA.FindStringSubmatch(line); m != nil {
			href := strings.TrimSpace(html.UnescapeString(m[1]))
			title := strings.TrimSpace(cleanHTMLText(m[2]))
			if title == "" {
				title = href // 无标题时用地址兜底
			}
			if href != "" && (strings.HasPrefix(href, "http://") || strings.HasPrefix(href, "https://")) {
				out = append(out, importBookmark{
					Title: title, URL: href,
					Path: append([]string{}, stack...),
				})
			}
			continue
		}
		if reClose.MatchString(line) && len(stack) > 0 {
			stack = stack[:len(stack)-1]
		}
	}
	return out
}

// cleanHTMLText 去标签 + 还原实体（Netscape 文件里标题常带 &amp; 之类）。
func cleanHTMLText(s string) string {
	s = reTags.ReplaceAllString(s, "")
	return html.UnescapeString(s)
}

// ---- JSON（WeTab 等）容错解析 ----

// parseJSONBookmarks 递归遍历任意 JSON 结构，收集带 url 的对象。
// 各家导出结构差异很大（children/category/list/…），因此不写死路径。
func parseJSONBookmarks(raw []byte) []importBookmark {
	var root any
	if err := json.Unmarshal(raw, &root); err != nil {
		return nil
	}
	var out []importBookmark
	var walk func(node any, path []string)
	walk = func(node any, path []string) {
		switch v := node.(type) {
		case map[string]any:
			// 先确认自己是不是一个书签
			if u := pickString(v, "url", "link", "href", "website"); u != "" {
				if isHTTPURL(u) {
					title := pickString(v, "title", "name", "text", "label")
					if title == "" {
						title = u
					}
					out = append(out, importBookmark{
						Title: title, URL: u, Icon: pickString(v, "icon", "favicon", "logo"),
						Path: append([]string{}, path...),
					})
				}
			}
			// 再往下走：优先找子集合与分类名
			folder := pickString(v, "group", "folder", "category", "groupName", "folderName")
			next := path
			if folder != "" && folder != "root" {
				next = append(append([]string{}, path...), folder)
			}
			for _, k := range []string{"children", "items", "list", "data", "bookmarks", "groups", "sites", "nodes"} {
				if child, ok := v[k]; ok {
					walk(child, next)
				}
			}
		case []any:
			for _, it := range v {
				walk(it, path)
			}
		}
	}
	walk(root, nil)
	return out
}

func pickString(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if s, ok := m[k].(string); ok {
			if t := strings.TrimSpace(s); t != "" {
				return t
			}
		}
	}
	return ""
}

func isHTTPURL(s string) bool {
	return strings.HasPrefix(s, "http://") || strings.HasPrefix(s, "https://")
}

// normalizeURL 判重口径：统一小写 host、去 fragment、去末尾斜杠。
func normalizeURL(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return strings.TrimSpace(raw)
	}
	u.Fragment = ""
	u.Scheme = strings.ToLower(u.Scheme)
	u.Host = strings.ToLower(u.Host)
	p := strings.TrimSuffix(u.Path, "/")
	u.Path = p
	u.RawQuery = "" // query 常带时间戳/会话，不参与判重
	return u.String()
}

// ---- 导入主流程 ----

// ImportBookmarks 解析并写入书签，返回统计。
// dryRun=true 时只解析不落库（用于"先看看会导入多少"的预览）。
func (s *Store) ImportBookmarks(owner string, data []byte, filename string, dryRun bool) (importStats, error) {
	st := importStats{}
	if len(data) > importMaxBytes {
		st.Notes = append(st.Notes, "文件超过 8MB，请拆分后再导入")
		return st, nil
	}

	var books []importBookmark
	trimmed := strings.TrimSpace(string(data))
	switch {
	case strings.HasPrefix(trimmed, "<") || strings.Contains(trimmed, "NETSCAPE-Bookmark"):
		books = parseNetscapeBookmarks(trimmed)
	default:
		books = parseJSONBookmarks(data)
	}
	if len(books) == 0 {
		st.Notes = append(st.Notes, "未识别到书签（支持 Chrome/Edge 导出的 .html 与 WeTab 等导出的 .json）")
		return st, nil
	}
	if len(books) > importMaxBookmarks {
		st.Truncated = true
		books = books[:importMaxBookmarks]
		st.Notes = append(st.Notes, "单次最多导入 2000 条，已截断")
	}
	st.Total = len(books)

	// 现有 URL 集合（按规范化口径判重）
	existing := map[string]bool{}
	rows, err := s.db.Query(`SELECT url FROM items WHERE owner_uid=? AND deleted=0 AND url<>''`, owner)
	if err != nil {
		return st, err
	}
	for rows.Next() {
		var u string
		if rows.Scan(&u) == nil {
			existing[normalizeURL(u)] = true
		}
	}
	rows.Close()

	// 分类：文件夹名并入 nav.groups（已存在的按名字复用）
	groups, groupIDs, newGroups := s.ensureImportGroups(owner, books)
	st.GroupsNew = newGroups

	// 先算清楚"哪些是新的"——预览与正式导入共用同一判定，避免两套口径打架
	toAdd := make([]importBookmark, 0, len(books))
	for _, b := range books {
		if existing[normalizeURL(b.URL)] {
			st.Skipped++
			continue
		}
		toAdd = append(toAdd, b)
	}
	if dryRun {
		st.Imported = len(toAdd) // 仅统计，不落库
		st.GroupsNew = newGroups
		st.Notes = append(st.Notes, "预览模式：未写入任何数据")
		return st, nil
	}

	now := time.Now().UTC().Format(time.RFC3339Nano)
	tx, err := s.db.Begin()
	if err != nil {
		return st, err
	}
	pos := s.nextPos(owner, tx)
	for _, b := range toAdd {
		gid := ""
		if len(b.Path) > 0 {
			gid = groupIDs[b.Path[len(b.Path)-1]] // 取最深层文件夹
		}
		if _, err := s.upsertItem(tx, owner, uuidV7(), "link", b.Title, b.URL, "", "", b.Icon, gid, "[]", pos, "", "{}", "import:"+filename, 1, now); err != nil {
			_ = tx.Rollback()
			return st, err
		}
		pos++
		st.Imported++
	}
	if err := tx.Commit(); err != nil {
		return st, err
	}
	if st.GroupsNew > 0 {
		if raw, err := json.Marshal(groups); err == nil {
			_, _ = s.SetSetting(owner, "nav.groups", string(raw), 0)
		}
	}
	if st.Imported > 0 {
		st.Notes = append(st.Notes, "已写入，可在各端点「同步刷新」看到")
	}
	return st, nil
}

// ensureImportGroups 把书签的文件夹层级并入分类，返回分类列表、名字→id 映射与新建数量。
func (s *Store) ensureImportGroups(owner string, books []importBookmark) ([]map[string]any, map[string]string, int) {
	groups := []map[string]any{}
	if raw, _, err := s.GetSetting(owner, "nav.groups"); err == nil && raw != "" {
		var parsed []map[string]any
		if json.Unmarshal([]byte(raw), &parsed) == nil {
			groups = parsed
		}
	}
	byName := map[string]string{}
	for _, g := range groups {
		if n, ok := g["name"].(string); ok {
			byName[n] = fmtID(g["id"])
		}
	}
	newCount := 0
	for _, b := range books {
		if len(b.Path) == 0 {
			continue
		}
		folder := strings.TrimSpace(b.Path[len(b.Path)-1])
		if folder == "" || folder == "书签栏" || folder == "Bookmarks bar" || folder == "Other bookmarks" || folder == "其他书签" {
			continue // 浏览器内置的顶层分组不建分类
		}
		if _, ok := byName[folder]; ok {
			continue
		}
		id := uuidV7()
		byName[folder] = id
		groups = append(groups, map[string]any{"id": id, "name": folder, "icon": "📁"})
		newCount++
	}
	// 保持稳定顺序（map 遍历无序，这里按名字排一次，避免每次导入顺序抖动）
	sort.SliceStable(groups, func(i, j int) bool {
		return fmtID(groups[i]["id"]) < fmtID(groups[j]["id"])
	})
	return groups, byName, newCount
}

// nextPos 追加到现有条目之后（Pos 从 1 递增；导入的条目排在用户自建之后）。
func (s *Store) nextPos(owner string, tx *sql.Tx) int {
	var maxPos int
	_ = tx.QueryRow("SELECT COALESCE(MAX(pos),0) FROM items WHERE owner_uid=?", owner).Scan(&maxPos)
	return maxPos + 1
}

func fmtID(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}
