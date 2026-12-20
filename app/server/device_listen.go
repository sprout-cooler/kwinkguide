package main

// 设备直连端口的监听范围 —— 飞牛应用中心 2026-12-20 审核整改。
//
// 审核原文：应用监听公网 IPv6 的 39232/TCP 端口，存在服务直接暴露的安全风险。
// 要求默认关闭公网 IPv6 监听；如确有业务需要，提供用户主动开启/关闭的选项并明确风险。
//
// 整改前的成因（已实测确认）：
//   main.go 用 net.Listen("tcp", ":"+port) 绑定 —— Linux 上 ":" 是 IPv6 通配 [::]（双栈），
//   配合 compose 的 network_mode: host，39232 同时监听公网 IPv4 与公网 IPv6。
//
// 整改后三种模式（设置 → 设备 → 「插件直连端口」）：
//   · lan（默认）：只绑 127.0.0.1 + 本机私网 IPv4（10/8、172.16/12、192.168/16），
//     局域网插件照常直连，**不创建任何 IPv6 监听，也不绑通配地址**；
//   · all：绑 ":"+port（IPv6 通配，公网可达）—— 只能由用户主动开启，界面带风险提示；
//   · off：不监听设备直连端口，只保留 fnOS 统一网关（Web UI / 账号授权照常）。
//
// 模式持久化在 ${DATA_DIR}/device_listen（与 device_port 同目录），修改即时生效。

import (
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/gin-gonic/gin"
)

const (
	deviceListenLAN = "lan"
	deviceListenAll = "all"
	deviceListenOff = "off"
)

// deviceListenFile 监听模式持久化文件（与 device_port 同目录，升级/重建容器后仍保留）。
const deviceListenFile = "device_listen"

// normalizeDeviceListenMode 归一化模式；非法值返回空串（调用方判 400）。
func normalizeDeviceListenMode(v string) string {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case deviceListenLAN, "":
		return deviceListenLAN
	case deviceListenAll:
		return deviceListenAll
	case deviceListenOff:
		return deviceListenOff
	}
	return ""
}

// readDeviceListenMode 读取持久化模式。
// 旧版本没有该文件 → 默认 lan（审核整改要求：默认不监听公网 IPv6）。
// DEVICE_LISTEN 环境变量只在文件不存在时作为初值（独立 Docker 部署可用）；
// 用户在界面改过之后一律以文件为准。
func readDeviceListenMode(dir string) string {
	if b, err := os.ReadFile(filepath.Join(dir, deviceListenFile)); err == nil {
		if m := normalizeDeviceListenMode(string(b)); m != "" {
			return m
		}
	}
	if m := normalizeDeviceListenMode(os.Getenv("DEVICE_LISTEN")); m != "" {
		return m
	}
	return deviceListenLAN
}

func writeDeviceListenMode(dir, mode string) error {
	return os.WriteFile(filepath.Join(dir, deviceListenFile), []byte(mode+"\n"), 0o644)
}

// deviceListenAddrs 返回该模式下要绑定的主机地址列表。
//
//	lan: "127.0.0.1" + 所有网卡上的私网 IPv4（不含 IPv6、不含通配）
//	all: 单个空串，拼成 ":port"（IPv6 通配，IPv4-mapped 一并可达）
//	off: nil
func deviceListenAddrs(mode string) []string {
	switch mode {
	case deviceListenAll:
		return []string{""}
	case deviceListenLAN:
		addrs := []string{"127.0.0.1"}
		ifaces, err := net.Interfaces()
		if err != nil {
			return addrs
		}
		for _, ifi := range ifaces {
			if ifi.Flags&net.FlagUp == 0 || ifi.Flags&net.FlagLoopback != 0 {
				continue
			}
			list, err := ifi.Addrs()
			if err != nil {
				continue
			}
			for _, a := range list {
				var ip net.IP
				switch v := a.(type) {
				case *net.IPNet:
					ip = v.IP
				case *net.IPAddr:
					ip = v.IP
				}
				ip4 := ip.To4()
				if ip4 == nil {
					continue // 只认 IPv4：IPv6（含 link-local / 公网）一律不绑
				}
				if ip4.IsPrivate() {
					addrs = append(addrs, ip4.String())
				}
			}
		}
		return dedupeStrings(addrs)
	}
	return nil
}

// bindDeviceAddrs 在给定端口上按模式绑定全部地址。
// 任一地址绑定失败即整体回滚（关闭已绑的），避免留下半套监听。
func bindDeviceAddrs(mode, port string) ([]net.Listener, error) {
	hosts := deviceListenAddrs(mode)
	if len(hosts) == 0 {
		return nil, fmt.Errorf("监听模式 %q 没有可绑定地址", mode)
	}
	lns := make([]net.Listener, 0, len(hosts))
	for _, host := range hosts {
		ln, err := net.Listen("tcp", net.JoinHostPort(host, port))
		if err != nil {
			for _, l := range lns {
				_ = l.Close()
			}
			return nil, err
		}
		lns = append(lns, ln)
	}
	return lns, nil
}

// 设备直连监听的实际状态（受 deviceListenState.mu 保护）。
var deviceListenState struct {
	mu        sync.Mutex
	server    *http.Server
	listeners []net.Listener
	mode      string
	port      string
}

// devicePortForcedOff 部署配置（DEVICE_PORT 空 / "0"）是否强制关闭设备直连端口。
func devicePortForcedOff(cfg config) bool {
	p := strings.TrimSpace(cfg.DevicePort)
	return p == "" || p == "0"
}

// applyDeviceListen 按模式（重新）建立设备直连监听，返回实际端口（关闭时为空）。
// 先关旧监听再绑新的：换端口/换地址前必须先让出端口。
func applyDeviceListen(cfg config, store *Store, mode string) (string, error) {
	mode = normalizeDeviceListenMode(mode)
	if mode == "" {
		mode = deviceListenLAN
	}

	deviceListenState.mu.Lock()
	defer deviceListenState.mu.Unlock()

	// 释放旧监听（serve 已把 net.ErrClosed 视为正常退出，不会 Fatalf）
	for _, ln := range deviceListenState.listeners {
		_ = ln.Close()
	}
	deviceListenState.listeners = nil
	deviceListenState.server = nil
	deviceListenState.port = ""
	deviceListenState.mode = mode
	setDevicePort("")

	if devicePortForcedOff(cfg) {
		log.Printf("device direct port disabled (DEVICE_PORT=%q)", cfg.DevicePort)
		return "", nil
	}
	if mode == deviceListenOff {
		log.Printf("device direct disabled by setting (device_listen=off); gateway only")
		return "", nil
	}

	// 候选顺序：① 上次实际绑定的端口（跨重启稳定）② 注入端口 ③ 兜底列表
	candidates := dedupeStrings(append(
		[]string{readDevicePortFile(cfg.DataDir), strings.TrimSpace(cfg.DevicePort)},
		devicePortFallbacks...))

	var lastErr error
	for _, cand := range candidates {
		if cand == "" || cand == "0" {
			continue
		}
		lns, err := bindDeviceAddrs(mode, cand)
		if err != nil {
			lastErr = err
			log.Printf("WARN device direct port %s (mode=%s) unavailable (%v), trying next", cand, mode, err)
			continue
		}
		srv := &http.Server{Handler: buildDeviceEngine(cfg, store)}
		deviceListenState.server = srv
		deviceListenState.listeners = lns
		deviceListenState.port = cand
		setDevicePort(cand)
		if err := writeDevicePortFile(cfg.DataDir, cand); err != nil {
			log.Printf("WARN persist device port: %v", err)
		}
		for _, ln := range lns {
			go serve(srv, ln)
		}
		log.Printf("device direct listening on tcp %s (mode=%s addrs=%v bearer only)",
			cand, mode, deviceListenAddrs(mode))
		return cand, nil
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("没有可用的候选端口")
	}
	log.Printf("WARN no device direct port available (tried %v): %v; gateway still serving", candidates, lastErr)
	return "", lastErr
}

// deviceListenServer 当前设备直连 http.Server（未启用返回 nil），供优雅退出使用。
func deviceListenServer() *http.Server {
	deviceListenState.mu.Lock()
	defer deviceListenState.mu.Unlock()
	return deviceListenState.server
}

// currentDeviceListenMode 当前生效的监听模式（/api/health 对外广播）。
func currentDeviceListenMode() string {
	deviceListenState.mu.Lock()
	defer deviceListenState.mu.Unlock()
	return deviceListenState.mode
}

// deviceListenStatus 当前监听状态（设置页展示用；不含任何凭证）。
func deviceListenStatus(cfg config) gin.H {
	deviceListenState.mu.Lock()
	defer deviceListenState.mu.Unlock()
	addrs := make([]string, 0, len(deviceListenState.listeners))
	for _, ln := range deviceListenState.listeners {
		addrs = append(addrs, ln.Addr().String())
	}
	return gin.H{
		"mode":       deviceListenState.mode,
		"port":       deviceListenState.port,
		"addrs":      addrs,
		"requested":  cfg.DevicePort,
		"forced_off": devicePortForcedOff(cfg),
	}
}

// handleDeviceListenGet 读取当前监听范围。
func handleDeviceListenGet(cfg config) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.JSON(http.StatusOK, deviceListenStatus(cfg))
	}
}

// handleDeviceListenSet 切换监听范围并即时生效（仅网关引擎 + 需鉴权）。
func handleDeviceListenSet(cfg config, store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		var body struct {
			Mode string `json:"mode"`
		}
		if err := c.ShouldBindJSON(&body); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "mode required"})
			return
		}
		mode := normalizeDeviceListenMode(body.Mode)
		if mode == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "mode 只能是 lan / all / off"})
			return
		}
		if devicePortForcedOff(cfg) {
			c.JSON(http.StatusConflict, gin.H{
				"error": "设备直连端口已在部署配置中关闭（DEVICE_PORT=0），请修改 compose 后重启应用",
			})
			return
		}
		if _, err := applyDeviceListen(cfg, store, mode); err != nil {
			// 失败时如实回报：不能让用户以为已经切换成功
			c.JSON(http.StatusConflict, gin.H{"error": "切换失败：" + err.Error()})
			return
		}
		if err := writeDeviceListenMode(cfg.DataDir, mode); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "已生效但持久化失败：" + err.Error()})
			return
		}
		log.Printf("device listen mode changed to %s (addrs=%v)", mode, deviceListenAddrs(mode))
		c.JSON(http.StatusOK, deviceListenStatus(cfg))
	}
}
