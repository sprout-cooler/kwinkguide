package main

// Docker 容器探测（M3 核心，M0 先落地可用实现；需真机验证权限后启用）
// 通道：Docker Engine API over Unix Socket（/var/run/docker.sock）
// ⚠️ docker.sock 等价 root 能力：config/privilege 的 join-groups=docker
// 需在目标 NAS 实测后再加入 manifest，见开发说明.md §3.3 权限三档。

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

type containerPort struct {
	IP          string `json:"ip,omitempty"`
	PrivatePort int    `json:"private_port"`
	PublicPort  int    `json:"public_port,omitempty"`
	Type        string `json:"type,omitempty"`
}

type containerInfo struct {
	ID      string          `json:"id"`
	ShortID string          `json:"shortId"` // 前 12 位，便于展示/复制
	Name    string          `json:"name"`
	Image   string          `json:"image"`
	State   string          `json:"state"`   // running / exited / ...
	Status  string          `json:"status"`  // 人类可读状态串
	Health  string          `json:"health"`  // healthy / unhealthy / starting / ''（无健康检查）
	Compose string          `json:"compose"` // compose 项目名（compose_* 标签）
	Created int64           `json:"created"` // 创建时间（Unix 秒）
	Ports   []containerPort `json:"ports"`
	Adopted bool            `json:"adopted"` // 是否已收录为导航条目（M3 关联 items.container_id）
}

type dockerContainer struct {
	ID      string            `json:"Id"`
	Names   []string          `json:"Names"`
	Image   string            `json:"Image"`
	State   string            `json:"State"`
	Status  string            `json:"Status"`
	Created int64             `json:"Created"`
	Labels  map[string]string `json:"Labels"`
	Health  *struct {
		Status string `json:"Status"`
	} `json:"Health"`
	Ports []struct {
		IP          string `json:"IP"`
		PrivatePort int    `json:"PrivatePort"`
		PublicPort  int    `json:"PublicPort"`
		Type        string `json:"Type"`
	} `json:"Ports"`
}

func dockerClient(sock string) *http.Client {
	return &http.Client{
		Timeout: 5 * time.Second,
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return net.Dial("unix", sock)
			},
		},
	}
}

// listContainers 返回全部容器（含已停止）；sock 不可用时返回错误，由调用方降级。
func listContainers(sock string) ([]containerInfo, error) {
	resp, err := dockerClient(sock).Get("http://docker/containers/json?all=1")
	if err != nil {
		return nil, fmt.Errorf("docker api: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("docker api status %d", resp.StatusCode)
	}

	var raw []dockerContainer
	if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
		return nil, fmt.Errorf("decode: %w", err)
	}

	out := make([]containerInfo, 0, len(raw))
	for _, c := range raw {
		name := ""
		if len(c.Names) > 0 {
			name = strings.TrimPrefix(c.Names[0], "/")
		}
		ports := make([]containerPort, 0, len(c.Ports))
		for _, p := range c.Ports {
			ports = append(ports, containerPort{
				IP:          p.IP,
				PrivatePort: p.PrivatePort,
				PublicPort:  p.PublicPort,
				Type:        p.Type,
			})
		}
		health := ""
		if c.Health != nil {
			health = c.Health.Status
		}
		compose := ""
		for k, v := range c.Labels {
			if strings.HasPrefix(k, "com.docker.compose.project") {
				compose = v
				break
			}
		}
		shortID := c.ID
		if len(shortID) > 12 {
			shortID = shortID[:12]
		}
		out = append(out, containerInfo{
			ID:      c.ID,
			ShortID: shortID,
			Name:    name,
			Image:   c.Image,
			State:   c.State,
			Status:  c.Status,
			Health:  health,
			Compose: compose,
			Created: c.Created,
			Ports:   ports,
		})
	}
	return out, nil
}

func listContainersHandler(sock string, store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		list, err := listContainers(sock)
		if err != nil {
			// 探测失败不崩溃：返回空列表 + 明确原因，UI 退化为手动添加模式
			c.JSON(http.StatusOK, gin.H{
				"containers": []containerInfo{},
				"available":  false,
				"reason":     err.Error(),
			})
			return
		}
		// 标记已收录的容器（与 items.container_id 关联）
		if adopted, aerr := store.AdoptedContainerIDs(ownerLocal); aerr == nil {
			for i := range list {
				if adopted[list[i].ID] {
					list[i].Adopted = true
				}
			}
		}
		c.JSON(http.StatusOK, gin.H{"containers": list, "available": true})
	}
}

// dockerAction 对容器执行 start/stop/restart（经 docker.sock）。
func dockerAction(sock, id, action string) error {
	switch action {
	case "start", "stop", "restart":
	default:
		return fmt.Errorf("unknown action %q", action)
	}
	// 容器 ID 仅允许十六进制（防路径注入）
	if len(id) == 0 || len(id) > 64 || !isHexID(id) {
		return fmt.Errorf("invalid container id")
	}
	resp, err := dockerClient(sock).Post(
		fmt.Sprintf("http://docker/containers/%s/%s", id, action), "application/json", nil)
	if err != nil {
		return fmt.Errorf("docker api: %w", err)
	}
	defer resp.Body.Close()
	// 204 成功；304 已处于目标状态（视为成功）
	if resp.StatusCode != http.StatusNoContent && resp.StatusCode != http.StatusNotModified {
		return fmt.Errorf("docker api status %d", resp.StatusCode)
	}
	return nil
}

func isHexID(s string) bool {
	for _, r := range s {
		if !((r >= '0' && r <= '9') || (r >= 'a' && r <= 'f')) {
			return false
		}
	}
	return true
}

// handleContainerAction POST /api/containers/:id/:action
// action=adopt → 收录为导航条目；start|stop|restart → 容器生命周期操作。
func handleContainerAction(store *Store, sock string) gin.HandlerFunc {
	adopt := handleContainerAdopt(store, sock)
	return func(c *gin.Context) {
		action := c.Param("action")
		if action == "adopt" {
			adopt(c)
			return
		}
		id := c.Param("id")
		if err := dockerAction(sock, id, action); err != nil {
			c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true})
	}
}

// ---- 容器管理增强（2026-10-19）----
// 归属说明：容器管理属于 **NAS 侧资源**（远程启停 NAS 上的进程），与「设备吊销」同类，
// 因此**只在 NAS 端提供**，插件端不重复实现（插件只保留容器条目作为导航入口）。
// 本轮补齐：取消收录、批量启停、状态统计、端口直链所需字段。

// handleContainerBatch POST /api/containers/batch  {ids:[], action:"start"|"stop"|"restart"}
// 单个失败不阻断整批：逐个执行，返回每个容器的结果。
func handleContainerBatch(sock string) gin.HandlerFunc {
	return func(c *gin.Context) {
		var body struct {
			IDs    []string `json:"ids"`
			Action string   `json:"action"`
		}
		if err := c.ShouldBindJSON(&body); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "参数不合法"})
			return
		}
		if len(body.IDs) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "未选择容器"})
			return
		}
		switch body.Action {
		case "start", "stop", "restart":
		default:
			c.JSON(http.StatusBadRequest, gin.H{"error": "不支持的操作"})
			return
		}
		results := make([]gin.H, 0, len(body.IDs))
		okCount := 0
		for _, id := range body.IDs {
			if err := dockerAction(sock, id, body.Action); err != nil {
				results = append(results, gin.H{"id": id, "ok": false, "error": err.Error()})
				continue
			}
			okCount++
			results = append(results, gin.H{"id": id, "ok": true})
		}
		c.JSON(http.StatusOK, gin.H{"results": results, "ok": okCount, "total": len(body.IDs)})
	}
}

// handleContainerUnadopt DELETE /api/containers/:id/adopt
// 取消收录：把该容器对应的导航条目移除（软删，走统一 op_log 以便各端同步）。
func handleContainerUnadopt(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		id := c.Param("id")
		if id == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "缺少容器 id"})
			return
		}
		n, err := store.RemoveAdoptedContainer(ownerOf(c), id)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "removed": n})
	}
}

// handleContainerStats GET /api/containers/stats —— 状态统计（总数/运行中/已停止/异常）
func handleContainerStats(sock string) gin.HandlerFunc {
	return func(c *gin.Context) {
		list, err := listContainers(sock)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"available": false, "total": 0, "running": 0, "stopped": 0, "unhealthy": 0})
			return
		}
		running, stopped, unhealthy := 0, 0, 0
		for _, ct := range list {
			if ct.State == "running" {
				running++
				if ct.Health == "unhealthy" {
					unhealthy++
				}
			} else {
				stopped++
			}
		}
		c.JSON(http.StatusOK, gin.H{
			"available": true, "total": len(list),
			"running": running, "stopped": stopped, "unhealthy": unhealthy,
		})
	}
}
