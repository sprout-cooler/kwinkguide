package main

// 配对兑换限流：防止 6 位配对码被暴力枚举。
//
// 背景（2026-12-07 飞牛审核打回）：设备直连端口监听 0.0.0.0，匿名可发起配对。
// 修复分两层：
//   ① 配对码「生成」(/api/pair/start) 只在网关引擎注册——网关已校验 NAS 登录态；
//      设备引擎对该路径返回 403（见 main.go registerAPI）。
//   ② 配对码「兑换」(/api/pair) 两个引擎都保留（插件方式二/独立 Docker 形态需要），
//      但按客户端 IP 限制失败次数，堵住「猜 6 位码」的爆破路径。
//
// 设计取舍：
//   - 6 位码 = 10^6 空间、10 分钟有效、一次性。无限制时高频请求可穷举。
//   - 单 IP 10 分钟内最多 pairRedeemMaxFailures 次失败兑换；成功即清零（不误伤正常用户）。
//   - 纯内存、进程级、并发安全；重启清零——对「提高爆破成本」足够，不需要持久化。
//   - 失败才计数：合法用户偶尔输错不会累积到阈值以上（远低于 10 次）。

import (
	"sync"
	"time"
)

const (
	pairRedeemWindow      = 10 * time.Minute // 与配对码有效期一致
	pairRedeemMaxFailures = 10               // 单 IP 窗口内允许的最大失败次数
	pairGuardMaxEntries   = 1024             // 防 map 无限增长的上限（超过即惰性清理）
)

type pairAttempt struct {
	failures  int
	windowAt  time.Time
}

// pairRedeemLimiter 按客户端 IP 统计失败兑换次数。
type pairRedeemLimiter struct {
	mu      sync.Mutex
	entries map[string]*pairAttempt
}

var redeemLimiter = &pairRedeemLimiter{entries: make(map[string]*pairAttempt)}

// cleanupLocked 清理过期条目（调用方须持锁）。仅在条目数超上限时惰性触发，
// 避免每个请求都全表扫描。
func (l *pairRedeemLimiter) cleanupLocked(now time.Time) {
	for ip, a := range l.entries {
		if now.Sub(a.windowAt) >= pairRedeemWindow {
			delete(l.entries, ip)
		}
	}
}

// blocked 报告该 IP 是否已被限流（失败次数达到阈值）。
func (l *pairRedeemLimiter) blocked(ip string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.entries) > pairGuardMaxEntries {
		l.cleanupLocked(now)
	}
	a := l.entries[ip]
	if a == nil {
		return false
	}
	if now.Sub(a.windowAt) >= pairRedeemWindow {
		delete(l.entries, ip) // 窗口过期，重置
		return false
	}
	return a.failures >= pairRedeemMaxFailures
}

// recordFail 记录一次失败兑换。
func (l *pairRedeemLimiter) recordFail(ip string, now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	a := l.entries[ip]
	if a == nil || now.Sub(a.windowAt) >= pairRedeemWindow {
		a = &pairAttempt{windowAt: now}
		l.entries[ip] = a
	}
	a.failures++
}

// reset 成功兑换后清零该 IP 的失败计数（不误伤已配对用户）。
func (l *pairRedeemLimiter) reset(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.entries, ip)
}
