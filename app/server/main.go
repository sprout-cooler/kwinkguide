package main

// KwinkGuide 服务端（M1）
// 权威副本：NAS 本地 SQLite；浏览器插件为可离线副本（同步引擎 M4 接入）。
//
// 运行形态：监听 Unix Socket（统一网关 app.sock），路由同时兼容
// 「网关剥离开关」两种行为——中间件统一剥掉 GATEWAY_PREFIX 后再进路由，
// 无论 fnOS 网关是否转发前缀，/api/* 与静态页都能命中。

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"
)

type config struct {
	SocketPath    string // 统一网关 socket（TRIM_APPDEST/app.sock）
	DataDir       string // TRIM_PKGVAR，SQLite 与日志落点
	GatewayPrefix string // /app/kwinkguide
	StaticDir     string // 前端构建产物目录
	DockerSock    string // /var/run/docker.sock
	DevPort       string // 本地开发端口（SOCKET_PATH 为空时启用）
	DBPath        string // SQLite 文件路径
}

func loadConfig() config {
	cfg := config{
		SocketPath:    os.Getenv("SOCKET_PATH"),
		DataDir:       os.Getenv("DATA_DIR"),
		GatewayPrefix: os.Getenv("GATEWAY_PREFIX"),
		StaticDir:     os.Getenv("STATIC_DIR"),
		DockerSock:    os.Getenv("DOCKER_SOCK"),
		DevPort:       os.Getenv("DEV_PORT"),
	}
	if cfg.GatewayPrefix == "" {
		cfg.GatewayPrefix = "/app/kwinkguide"
	}
	if cfg.DockerSock == "" {
		cfg.DockerSock = "/var/run/docker.sock"
	}
	if cfg.StaticDir == "" {
		cfg.StaticDir = "www"
	}
	if cfg.DataDir == "" {
		cfg.DataDir = "."
	}
	cfg.DBPath = filepath.Join(cfg.DataDir, "kwinkguide.db")
	return cfg
}

func main() {
	cfg := loadConfig()
	log.SetFlags(log.LstdFlags | log.Lmsgprefix)
	log.SetPrefix("kwinkguide ")

	db, err := openDB(cfg.DBPath)
	if err != nil {
		log.Fatalf("open db: %v", err)
	}
	defer db.Close()
	store := newStore(db)

	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	r.Use(gin.Recovery())

	api := r.Group("/api")
	{
		api.GET("/health", func(c *gin.Context) {
			c.JSON(http.StatusOK, gin.H{"status": "ok", "service": "kwinkguide"})
		})
		// 公开：配对流程不需要令牌
		api.POST("/pair/start", handlePairStart(store))
		api.POST("/pair", handlePairRedeem(store))
		// 需鉴权：令牌绑定设备 + 归属用户
		auth := api.Group("")
		auth.Use(authMiddleware(store))
		{
			auth.GET("/changes", handleChangesGet(store))
			auth.POST("/changes", handleChangesPost(store))
			auth.GET("/items", handleListItems(store))
			auth.GET("/settings", handleSettingsGet(store))
			auth.PUT("/settings", handleSettingsPut(store))
			auth.GET("/containers", listContainersHandler(cfg.DockerSock, store))
			auth.POST("/containers/:id/adopt", handleContainerAdopt(store, cfg.DockerSock))
		}
	}

	// 静态资源（Vue 构建产物）
	r.NoRoute(func(c *gin.Context) {
		path := c.Request.URL.Path
		if strings.Contains(path, "..") { // 路径不可信：拒绝目录穿越
			c.String(http.StatusBadRequest, "bad path")
			return
		}
		if path == "/" || !strings.Contains(filepath.Base(path), ".") {
			c.File(filepath.Join(cfg.StaticDir, "index.html"))
			return
		}
		c.File(filepath.Join(cfg.StaticDir, filepath.Clean(path)))
	})

	// ⚠️ 关键（0.3.2 真机 bug 根因）：gin 用「原始 URL.Path」匹配路由，发生在中间件
	// 之前——中间件里改 URL.Path 不会重新路由。因此网关转发 /app/kwinkguide/api/*
	// 时全部落 NoRoute 返回 index.html，前端把 HTML 当 JSON 解析报
	// "Unexpected token '<'"。前缀剥离必须用 http.Handler 包装层在 gin 之前完成。
	var handler http.Handler = r
	if cfg.GatewayPrefix != "" {
		prefix := cfg.GatewayPrefix
		handler = http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			if strings.HasPrefix(req.URL.Path, prefix) {
				// 入口路径恰好等于前缀且无尾斜杠：302 补斜杠，
				// 保证浏览器以正确基准解析相对资源（vite base:'./'）
				if req.URL.Path == prefix {
					http.Redirect(w, req, prefix+"/", http.StatusFound)
					return
				}
				req.URL.Path = strings.TrimPrefix(req.URL.Path, prefix)
				if req.URL.Path == "" {
					req.URL.Path = "/"
				}
			}
			r.ServeHTTP(w, req)
		})
	}
	server := &http.Server{Handler: handler}

	if cfg.SocketPath != "" {
		// 统一网关模式：Unix Socket
		if err := os.MkdirAll(filepath.Dir(cfg.SocketPath), 0o755); err != nil {
			log.Fatalf("mkdir socket dir: %v", err)
		}
		_ = os.Remove(cfg.SocketPath)
		ln, err := net.Listen("unix", cfg.SocketPath)
		if err != nil {
			log.Fatalf("listen unix %s: %v", cfg.SocketPath, err)
		}
		_ = os.Chmod(cfg.SocketPath, 0o660)
		log.Printf("listening on unix socket %s (prefix %s)", cfg.SocketPath, cfg.GatewayPrefix)
		go serve(server, ln)
	} else {
		// 本地开发模式：TCP
		addr := ":" + cfg.DevPort
		if cfg.DevPort == "" {
			addr = ":8080"
		}
		ln, err := net.Listen("tcp", addr)
		if err != nil {
			log.Fatalf("listen tcp %s: %v", addr, err)
		}
		log.Printf("dev mode listening on %s", addr)
		go serve(server, ln)
	}

	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGTERM, syscall.SIGINT)
	<-quit
	log.Printf("shutting down...")

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := server.Shutdown(ctx); err != nil {
		log.Printf("shutdown: %v", err)
	}
}

func serve(server *http.Server, ln net.Listener) {
	if err := server.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("serve: %v", err)
	}
}
