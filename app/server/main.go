package main

// KwinkGuide 服务端（Docker 形态 + 双监听）
// 权威副本：NAS 本地 SQLite；浏览器插件为可离线副本（双向增量同步）。
//
// 双监听（借鉴 fnosvault 真机验证方案，规避统一网关登录态校验）：
//   1) 统一网关 Unix Socket（TRIM_APPDEST/app.sock）：Web UI + grant.html 授权页 +
//      /api/ext/grant/mint（fnOS 登录态保护，X-Trim-* 头只信此入口）
//   2) 设备直连 TCP 端口（TRIM_SERVICE_PORT，manifest service_port）：浏览器插件直连，
//      仅 /api/* + Bearer-only，与 NAS 网页登录态无关——网关对 /app/* 每个请求都校验
//      网页登录态，插件没有该会话，必须绕行。
// 前缀剥离：经 http.Handler 包装层在 gin 之前完成（gin 以原始路径路由，中间件改路径不重路由）。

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
	"sync/atomic"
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
	DevPort       string // 本地开发端口（SOCKET_PATH 为空时启用，服务网关引擎）
	DevicePort    string // 设备直连端口（TRIM_SERVICE_PORT 注入；"0"/空 = 关闭）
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
		DevicePort:    os.Getenv("DEVICE_PORT"),
	}
	if cfg.GatewayPrefix == "" {
		// 默认前缀仅用于 fnOS 统一网关（fnOS 把应用挂在 /app/<appname> 下）。
		// ⚠️ 纯 Docker 部署（无统一网关）**也能正常工作**，因为
		// withPrefixStrip 只在路径**以前缀开头**时才剥离：
		//   · 访问 /api/health → 不带前缀 → 直接命中 gin 路由 ✅
		//   · 访问 /app/kwinkguide/api/health → 带前缀 → 被剥离后同样命中 ✅
		// 前端 frontend/src/api.js 的 detectBase() 按 location.pathname 探测前缀，
		// 独立部署在根路径时 BASE 为空，API 走 /api/... → 同样通。
		// （实测：两种路径的 /api/health 均返回 200）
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

func sourceMiddleware(source string) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Set("source", source)
		c.Next()
	}
}

// registerAPI 注册全部 /api 路由（网关与设备引擎共用同一组处理函数）。
// 配对接口公开（新设备引导通道）；其余一律 Bearer 设备令牌。
//
// deviceMode=true（设备直连引擎，0.0.0.0 裸 TCP、匿名可达）：
//   - 「生成配对码」(/api/pair/start) 禁止——网关已校验 NAS 登录态，配对码只能从网关生成。
//     这是飞牛 2026-12-07 审核打回项：匿名可在设备端口取得配对码。
//   - 「兑换」(/api/pair) 保留（插件方式二/独立形态需要），已按 IP 限流防爆破。
func registerAPI(r *gin.Engine, cfg config, store *Store, deviceMode bool) {
	api := r.Group("/api")
	{
		api.GET("/health", func(c *gin.Context) {
			c.JSON(http.StatusOK, gin.H{
				"status":  "ok",
				"service": serviceName,
				"version": appVersion(),
				// 实际绑定的设备直连端口（换埠后为真实值）：插件据此自愈，
				// 不必假设固定端口，也不必全端口扫描。
				"device_port": actualDevicePort(),
				"device_base": deviceBase(c.Request.Host, actualDevicePort()),
			})
		})
		// 检查更新：服务端代理 Gitee 发行版（永远 200，取不到就是 ok:false）。
		// 无鉴权公开只读：与 /health 同组，前端只请求同源相对路径。
		api.GET("/update-check", handleUpdateCheck())
		// 「生成配对码」：仅网关引擎允许（网关已校验 NAS 登录态）。
		// 设备直连端口匿名可达，禁止在此生成——否则任何人都能拿到合法配对码换令牌。
		if deviceMode {
			api.POST("/pair/start", func(c *gin.Context) {
				c.JSON(http.StatusForbidden, gin.H{
					"error": "配对码只能在 Web 端生成", "code": "GATEWAY_ONLY",
				})
			})
		} else {
			api.POST("/pair/start", handlePairStart(store))
		}
		// 「兑换」两引擎都保留：插件方式二在设备端口兑换；网关侧 Web 自配对也用。
		// 已按客户端 IP 限制失败次数（pair_guard.go），防 6 位码爆破。
		api.POST("/pair", handlePairRedeem(store))
		// 公开只读（favicon）：<img> 标签无法带 Bearer 头；限制见 favicon.go 的安全边界
		api.GET("/favicon", handleFavicon(cfg))
		// 公开只读（分享数据）：令牌即凭证，只返回导航内容，不含任何身份信息
		api.GET("/share/:token", handleShareData(store))
		// 需鉴权：令牌绑定设备 + 归属用户
		auth := api.Group("")
		auth.Use(authMiddleware(store))
		{
			auth.GET("/changes", handleChangesGet(store))
			auth.POST("/changes", handleChangesPost(store))
			// 变更历史统计与清理（手工触发；服务端有"活跃设备游标 + 保留天数"双重保险）
			// 书签导入（Chrome/Edge 书签 HTML、WeTab 等 JSON）
			auth.POST("/import/bookmarks", handleImportBookmarks(store))
			auth.GET("/changes/stats", handleChangesStats(store))
			auth.POST("/changes/prune", handleChangesPrune(store))
			auth.GET("/items", handleListItems(store))
			// 冲突字段级合并：以服务端 rev+1 写入，天然满足同步协议
			auth.POST("/items/:id/merge", handleMergeItem(store))
			auth.GET("/settings", handleSettingsGet(store))
			auth.PUT("/settings", handleSettingsPut(store))
			auth.GET("/system", handleSystem())
			auth.GET("/hot", handleHot())
			// 访客只读分享：创建/列表/撤销需鉴权；数据读取公开（令牌即凭证）
			auth.GET("/shares", handleShareList(store))
			auth.POST("/shares", handleShareCreate(store))
			auth.DELETE("/shares/:token", handleShareRevoke(store))
			// 系统监控：只读后台采样缓存（30s 一轮）
			auth.GET("/containers", listContainersHandler(cfg.DockerSock, store))
			// adopt 与 start/stop/restart 共用 :action 参数段（gin 不支持同级静态+参数段）
			auth.POST("/containers/:id/:action", handleContainerAction(store, cfg.DockerSock))
			// 容器管理增强：批量启停 / 状态统计 / 取消收录
			// ⚠️ 必须用**独立命名空间** /docker/*：gin 的路由树不允许同层混用
			//    静态段与通配段（/containers/batch 与 /containers/:id/action 会在启动时 panic）。
			auth.POST("/docker/batch", handleContainerBatch(cfg.DockerSock))
			auth.GET("/docker/stats", handleContainerStats(cfg.DockerSock))
			auth.DELETE("/docker/adopt/:id", handleContainerUnadopt(store))
			auth.GET("/news", handleNews(store))
			// 设备管理 + 多用户归属总览
			// ⚠️ 必须挂在 auth 组：挂裸 r 上时没有鉴权中间件，ownerOf() 恒为 local，
			// 于是"经 fnOS 账号授权进来"的设备（owner=uid）永远查不到，
			// 表现为 NAS 设置页"已授权设备列表不显示"。
			auth.GET("/devices", handleDevicesList(store))
			auth.DELETE("/devices/:id", handleDeviceRevoke(store))
			auth.GET("/owners", handleListOwners(store))
			auth.GET("/weather", handleWeather(store))
		}
	}
}

// buildGatewayEngine 统一网关引擎：静态页（含 grant.html 授权页）+ 网关专属授权接口 + 全量 API。
func buildGatewayEngine(cfg config, store *Store) *gin.Engine {
	r := gin.New()
	r.Use(gin.Recovery())
	r.Use(sourceMiddleware("gateway"))
	registerAPI(r, cfg, store, false) // 网关：允许生成配对码（已校验 NAS 登录态）

	// 网关专属：「NAS 账号授权登录」
	// ⚠️ 端口必须按请求时求值传函数：换埠发生在端口绑定之后，此刻还没绑，
	// 传值会把注入的旧端口（被占用那个）签给插件（真机 2026-10-16 事故根因之一）。
	r.POST("/api/ext/grant/mint", handleGrantMint(store, actualDevicePort))
	r.GET("/api/auth/whoami", handleWhoami())
	// ⚠️ 设备管理与归属总览必须挂在 **auth 组**：此前挂在裸 r 上，既没有鉴权中间件，
	// ownerOf() 也拿不到归属（恒为 local），导致授权进来的设备在列表里查不到。
	// grant/mint、whoami 仍留在 r 上（授权流程本身需要免鉴权）。
	// WebSocket 实时通道（双引擎均注册）
	r.GET("/api/ws", handleWS(store))

	// 静态资源（Vue 构建产物 + grant.html 授权页）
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
	return r
}

// buildDeviceEngine 设备直连引擎：仅 /api/*（Bearer）；网关专属接口显式 403。
func buildDeviceEngine(cfg config, store *Store) *gin.Engine {
	r := gin.New()
	r.Use(gin.Recovery())
	r.Use(sourceMiddleware("device"))
	registerAPI(r, cfg, store, true) // 设备端口：禁止匿名生成配对码（审核打回项）
	forbidden := func(c *gin.Context) {
		c.JSON(http.StatusForbidden, gin.H{"error": "该操作只能在 Web 端执行", "code": "GATEWAY_ONLY"})
	}
	r.Any("/api/ext/*rest", forbidden)
	r.Any("/api/auth/*rest", forbidden)
	// WebSocket 实时通道（设备端口同样可用，token 走 query）
	r.GET("/api/ws", handleWS(store))
	return r
}

// withPrefixStrip 网关前缀剥离包装层（必须在 gin 路由匹配之前改写路径）。
func withPrefixStrip(h http.Handler, prefix string) http.Handler {
	if prefix == "" {
		return h
	}
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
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
		h.ServeHTTP(w, req)
	})
}

// devicePortFallbacks 设备直连端口候选（首候选之外的换埠顺序）：
// 注入端口被占用时依次尝试；与 cmd/main 的候选列表保持一致。
var devicePortFallbacks = []string{"39232", "39233", "39234", "39235", "39236", "39237", "39238", "39239", "39240"}

// serviceName /api/health 的服务指纹。
// ⚠️ 插件与任何探测都必须校验这个值：同机 fnosvault 占用了 39231 且也提供
// /api/health，只看 status=ok 会把插件引到别人家服务上（表现为"推送0/拉取0"）。
const serviceName = "kwinkguide"

// devicePortActual 当前实际绑定的设备直连端口（原子读写）。
// 必须为运行时值而非配置值：换埠发生在端口绑定之后，<｜hy_place▁holder▁no▁813｜>时配置里仍是注入的旧端口。
var devicePortActual atomic.Value

func setDevicePort(p string) { devicePortActual.Store(p) }

// actualDevicePort 返回实际绑定的设备直连端口（未启用返回空串）。
func actualDevicePort() string {
	if v, ok := devicePortActual.Load().(string); ok {
		return v
	}
	return ""
}

// devicePortFile 持久化的"上次成功端口"。
// 目的：换埠后的端口能跨重启稳定复用——否则每次重启都可能漂到下一个端口，
// 插件存的地址永远追不上（真机 2026-10-16 隐患）。
const devicePortFile = "device_port"

func readDevicePortFile(dir string) string {
	b, err := os.ReadFile(filepath.Join(dir, devicePortFile))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func writeDevicePortFile(dir, port string) error {
	return os.WriteFile(filepath.Join(dir, devicePortFile), []byte(port+"\n"), 0o644)
}

// dedupeStrings 保序去重（候选端口列表可能重复：持久化端口恰好等于注入端口）。
func dedupeStrings(in []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(in))
	for _, s := range in {
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}

// deviceBase 由请求 Host + 实际端口拼出设备直连基址（Host 可能带网关端口，需剥离）。
func deviceBase(host, port string) string {
	if host == "" || port == "" {
		return ""
	}
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	return "http://" + host + ":" + port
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

	// 启动配置快照：前缀/端口/目录一旦配错，从容器日志一眼可辨（真机排障常用）
	log.Printf("config: gateway_prefix=%q socket=%q device_port=%q data=%q static=%q docker_sock=%q",
		cfg.GatewayPrefix, cfg.SocketPath, cfg.DevicePort, cfg.DataDir, cfg.StaticDir, cfg.DockerSock)

	// 网关引擎（unix socket / dev TCP）：Web UI + 授权 + 全量 API
	gwEngine := buildGatewayEngine(cfg, store)
	gwServer := &http.Server{Handler: withPrefixStrip(gwEngine, cfg.GatewayPrefix)}

	// 系统监控后台采样（30s 一轮，接口只读缓存——绝不在请求路径里等采样）
	startSystemSampler(cfg.DockerSock)
	// 热榜聚合：30 分钟抓一次，禁止"每次访问都抓源"
	startHotFetcher()
	// 分享表（访客只读链接）
	store.initShares()
	// 变更历史定时清理（默认关闭，由 settings oplog.autoPrune 显式开启）
	startPruneTimer(store)

	// 设备直连引擎（TCP）：Bearer-only，插件通道
	servers := []*http.Server{gwServer}

	if cfg.SocketPath != "" {
		if err := os.MkdirAll(filepath.Dir(cfg.SocketPath), 0o755); err != nil {
			log.Fatalf("mkdir socket dir: %v", err)
		}
		_ = os.Remove(cfg.SocketPath)
		ln, err := net.Listen("unix", cfg.SocketPath)
		if err != nil {
			log.Fatalf("listen unix %s: %v", cfg.SocketPath, err)
		}
		_ = os.Chmod(cfg.SocketPath, 0o660)
		log.Printf("gateway listening on unix socket %s (prefix %s)", cfg.SocketPath, cfg.GatewayPrefix)
		go serve(gwServer, ln)
	} else {
		// 本地开发模式：TCP 承载网关引擎（含 Web UI）
		addr := ":" + cfg.DevPort
		if cfg.DevPort == "" {
			addr = ":8080"
		}
		ln, err := net.Listen("tcp", addr)
		if err != nil {
			log.Fatalf("listen tcp %s: %v", addr, err)
		}
		log.Printf("dev mode (gateway engine) listening on %s", addr)
		go serve(gwServer, ln)
	}

	// 设备直连端口（"0"/空 = 关闭）
	// ⚠️ 绑定失败只告警不退出：网关通道（Web UI/账号授权）不受影响，
	//    插件直连降级不可用——不能因端口冲突拖死整个应用。
	if dport := strings.TrimSpace(cfg.DevicePort); dport != "" && dport != "0" {
		// 候选顺序：① 上次实际绑定的端口（跨重启稳定，避免每次重启漂一个端口）
		// ② 注入/传入端口 ③ 兜底列表。
		candidates := dedupeStrings(append(
			[]string{readDevicePortFile(cfg.DataDir), dport}, devicePortFallbacks...))

		bound := ""
		for _, cand := range candidates {
			if cand == "" || cand == "0" {
				continue
			}
			ln, err := net.Listen("tcp", ":"+cand)
			if err != nil {
				log.Printf("WARN device direct port %s unavailable (%v), trying next", cand, err)
				continue
			}
			devServer := &http.Server{Handler: buildDeviceEngine(cfg, store)}
			servers = append(servers, devServer)
			setDevicePort(cand)
			if err := writeDevicePortFile(cfg.DataDir, cand); err != nil {
				log.Printf("WARN persist device port: %v", err)
			}
			log.Printf("device direct listening on tcp %s (bearer only)", cand)
			go serve(devServer, ln)
			bound = cand
			break
		}
		if bound != "" && bound != dport {
			log.Printf("device port switched: requested %s -> actual %s; mint/health advertise %s", dport, bound, bound)
		}
		if bound == "" {
			log.Printf("WARN no device direct port available (tried %v); gateway still serving", candidates)
		}
	} else {
		log.Printf("device direct port disabled (DEVICE_PORT=%q)", cfg.DevicePort)
		setDevicePort("")
	}

	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGTERM, syscall.SIGINT)
	<-quit
	log.Printf("shutting down...")

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for _, s := range servers {
		if err := s.Shutdown(ctx); err != nil {
			log.Printf("shutdown: %v", err)
		}
	}
}

func serve(server *http.Server, ln net.Listener) {
	if err := server.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("serve: %v", err)
	}
}
