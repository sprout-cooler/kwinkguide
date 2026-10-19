package main

// 系统监控采样（P2-4）：CPU / 内存 / 负载 / 容器数。
//
// 数据全部来自**本地**（/proc + 已有 Docker 探测），不产生任何外网流量。
// ⚠️ 两个关键约束：
//  1. **CPU 不能靠单次采样**：需两次 /proc/stat 相减，因此放到后台定时器里跑，
//     接口只读最近一次结果——绝不能为了"实时"在请求里 sleep 几百毫秒（会拖慢同步接口）。
//  2. **缓存**：30s 一次。导航页可能同时开多个端，30s 足够新鲜又不会把 /proc 读爆。

import (
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

type sysSample struct {
	CPUPercent float64 `json:"cpuPercent"`
	MemUsedMB  int64   `json:"memUsedMb"`
	MemTotalMB int64   `json:"memTotalMb"`
	MemPercent float64 `json:"memPercent"`
	Load1      float64 `json:"load1"`
	Load5      float64 `json:"load5"`
	UptimeSec  int64   `json:"uptimeSec"`
	Containers struct {
		Running int `json:"running"`
		Total   int `json:"total"`
	} `json:"containers"`
	// DockerAvailable=false 时前端应隐藏"容器"按钮与底部 Dock（而不是点了报空）
	DockerAvailable bool   `json:"dockerAvailable"`
	DockerReason    string `json:"dockerReason,omitempty"`
	SampledAt       string `json:"sampledAt"`
	OK              bool   `json:"ok"`
}

var (
	sysMu      sync.RWMutex
	sysLatest  sysSample
	sysPrevCPU struct {
		total uint64
		idle  uint64
		at    time.Time
	}
	sysTimerOnce sync.Once
)

// startSystemSampler 启动后台采样（进程内只起一次，30s 一轮）。
func startSystemSampler(sock string) {
	sysTimerOnce.Do(func() {
		collectSystem(sock) // 先采一轮，避免启动后 30s 内没数据
		go func() {
			t := time.NewTicker(30 * time.Second)
			defer t.Stop()
			for range t.C {
				collectSystem(sock)
			}
		}()
	})
}

func collectSystem(sock string) {
	s := sysSample{OK: true, SampledAt: time.Now().UTC().Format(time.RFC3339)}

	// CPU：两次采样相减（后台定时器保证间隔 ≥30s）
	if total, idle, ok := readCPUStat(); ok {
		sysMu.Lock()
		if !sysPrevCPU.at.IsZero() {
			dt := total - sysPrevCPU.total
			di := idle - sysPrevCPU.idle
			if dt > 0 {
				s.CPUPercent = clampPct(float64(dt-di) / float64(dt) * 100)
			}
		}
		sysPrevCPU.total, sysPrevCPU.idle, sysPrevCPU.at = total, idle, time.Now()
		sysMu.Unlock()
	}

	// 内存：/proc/meminfo（容器内看到的是宿主内存，符合"看 NAS 健康"的诉求）
	if totalKB, availKB, ok := readMemInfo(); ok {
		s.MemTotalMB = totalKB / 1024
		used := totalKB - availKB
		if used < 0 {
			used = 0
		}
		s.MemUsedMB = used / 1024
		if totalKB > 0 {
			s.MemPercent = clampPct(float64(used) / float64(totalKB) * 100)
		}
	}

	if l1, l5, ok := readLoadAvg(); ok {
		s.Load1, s.Load5 = l1, l5
	}
	if up, err := readUptime(); err == nil {
		s.UptimeSec = int64(up.Seconds())
	}

	// 容器数：复用既有 Docker 探测；不可用时明确标记，前端据此隐藏容器相关入口
	if sock != "" {
		cs, err := listContainers(sock)
		if err != nil {
			s.DockerAvailable = false
			s.DockerReason = err.Error()
		} else {
			s.DockerAvailable = true
			s.Containers.Total = len(cs)
			for _, c := range cs {
				if c.State == "running" {
					s.Containers.Running++
				}
			}
		}
	} else {
		s.DockerAvailable = false
		s.DockerReason = "未配置 Docker socket"
	}

	// 非 Linux（无 /proc）或全部指标读不到时显式标记失败：
	// 否则前端会拿到一屏 0（"CPU 0% / 内存 0MB"），把"没采到"伪装成"一切正常"。
	if s.MemTotalMB == 0 && s.UptimeSec == 0 && s.Load1 == 0 && s.Load5 == 0 {
		s.OK = false
	}
	sysMu.Lock()
	sysLatest = s
	sysMu.Unlock()
}

// SystemSnapshot 返回最近一次采样结果（不触发采样）。
func SystemSnapshot() sysSample {
	sysMu.RLock()
	defer sysMu.RUnlock()
	return sysLatest
}

func clampPct(v float64) float64 {
	if v < 0 {
		return 0
	}
	if v > 100 {
		return 100
	}
	// 收敛到 1 位小数：CPU 用两次 /proc/stat 相减会得到 22.78350515463997 这类长小数，
	// 直传给前端既无意义又会把卡片撑破（前端也做了同样收敛，双保险）。
	return math.Round(v*10) / 10
}

// readCPUStat 解析 /proc/stat 的 cpu 汇总行。
func readCPUStat() (total, idle uint64, ok bool) {
	b, err := os.ReadFile("/proc/stat")
	if err != nil {
		return 0, 0, false
	}
	for _, line := range strings.Split(string(b), "\n") {
		if !strings.HasPrefix(line, "cpu ") {
			continue
		}
		fields := strings.Fields(line)
		var sum uint64
		for i, f := range fields[1:] {
			v, err := strconv.ParseUint(f, 10, 64)
			if err != nil {
				continue
			}
			sum += v
			// user+nice=0,1 system=2 idle=3 iowait=4 → idle 含 iowait
			if i == 3 || i == 4 {
				idle += v
			}
		}
		return sum, idle, true
	}
	return 0, 0, false
}

// readMemInfo 返回 (总量KB, 可用KB)。
func readMemInfo() (totalKB, availKB int64, ok bool) {
	b, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return 0, 0, false
	}
	for _, line := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(line, "MemTotal:") {
			totalKB = parseKB(line)
		} else if strings.HasPrefix(line, "MemAvailable:") {
			availKB = parseKB(line)
		}
	}
	return totalKB, availKB, totalKB > 0
}

func parseKB(line string) int64 {
	f := strings.Fields(line)
	if len(f) < 2 {
		return 0
	}
	v, _ := strconv.ParseInt(f[1], 10, 64)
	return v
}

// readLoadAvg 解析 /proc/loadavg 的 1/5 分钟负载。
func readLoadAvg() (l1, l5 float64, ok bool) {
	b, err := os.ReadFile("/proc/loadavg")
	if err != nil {
		return 0, 0, false
	}
	f := strings.Fields(string(b))
	if len(f) < 3 {
		return 0, 0, false
	}
	l1, e1 := strconv.ParseFloat(f[0], 64)
	l5, e5 := strconv.ParseFloat(f[1], 64)
	if e1 != nil || e5 != nil {
		return 0, 0, false
	}
	return l1, l5, true
}

// readUptime 优先用 /proc/uptime（宿主开机时长）。
func readUptime() (time.Duration, error) {
	b, err := os.ReadFile("/proc/uptime")
	if err != nil {
		return 0, err
	}
	f := strings.Fields(string(b))
	if len(f) == 0 {
		return 0, os.ErrInvalid
	}
	secs, err := strconv.ParseFloat(f[0], 64)
	if err != nil {
		return 0, err
	}
	return time.Duration(secs * float64(time.Second)), nil
}

// handleSystem GET /api/system（需鉴权）——只读缓存，不触发采样。
func handleSystem() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.JSON(http.StatusOK, SystemSnapshot())
	}
}
