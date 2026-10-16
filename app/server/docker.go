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
	Name    string          `json:"name"`
	Image   string          `json:"image"`
	State   string          `json:"state"`   // running / exited / ...
	Status  string          `json:"status"`  // 人类可读状态串
	Ports   []containerPort `json:"ports"`
	Adopted bool            `json:"adopted"` // 是否已收录为导航条目（M3 关联 items.container_id）
}

type dockerContainer struct {
	ID     string   `json:"Id"`
	Names  []string `json:"Names"`
	Image  string   `json:"Image"`
	State  string   `json:"State"`
	Status string   `json:"Status"`
	Ports  []struct {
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
		out = append(out, containerInfo{
			ID:     c.ID,
			Name:   name,
			Image:  c.Image,
			State:  c.State,
			Status: c.Status,
			Ports:  ports,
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
