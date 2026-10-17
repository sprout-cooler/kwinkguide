package main

// 变更历史定时清理（P2 收尾）：把"手动点清理"升级为可选的每日自动清理。
//
// ⚠️ 默认**关闭**：自动删历史是不可逆操作，必须由用户在设置里显式打开
//    （settings: oplog.autoPrune=1）。清理策略本身仍受三重保险约束：
//    保留期下限 7 天 + 只删 seq ≤ 活跃设备最小游标 + 只处理当前有活跃设备的 owner。
//
// 每 30 分钟检查一次「是否到达配置时刻」，避免长时间运行的进程错过整点；
// 已清理过的当天不会重复清理（进程内按 天+owner 去重）。

import (
	"log"
	"sync"
	"time"
)

var (
	pruneTimerOnce sync.Once
	pruneDone      = map[string]bool{} // "日期|owner" → 当天是否已清理
	pruneMu        sync.Mutex
)

func startPruneTimer(store *Store) {
	pruneTimerOnce.Do(func() {
		go func() {
			t := time.NewTicker(30 * time.Minute)
			defer t.Stop()
			// 启动后 2 分钟做首次检查
			time.Sleep(2 * time.Minute)
			for range t.C {
				runScheduledPrune(store)
			}
		}()
	})
}

// runScheduledPrune 检查是否需要自动清理；任何异常都只记日志、不影响服务。
func runScheduledPrune(store *Store) {
	owners := store.ownersWithAutoPrune()
	now := time.Now()
	today := now.Format("2006-01-02")
	for _, o := range owners {
		hour := intSetting(store, o.owner, "oplog.pruneHour", 4)
		if now.Hour() != hour {
			continue
		}
		key := today + "|" + o.owner
		pruneMu.Lock()
		if pruneDone[key] {
			pruneMu.Unlock()
			continue
		}
		pruneMu.Unlock()
		days := retainDaysSetting(store, o.owner, 90)
		n, err := store.PruneChanges(o.owner, days)
		pruneMu.Lock()
		pruneDone[key] = true
		pruneMu.Unlock()
		if err != nil {
			log.Printf("[prune:auto] owner=%s ERROR %v", o.owner, err)
			continue
		}
		if n > 0 {
			log.Printf("[prune:auto] owner=%s deleted %d rows (retain=%dd)", o.owner, n, days)
		}
	}
}

// retainDaysSetting 读取保留天数（与 HTTP 入口共用同一套下限规则）。
func retainDaysSetting(store *Store, owner string, def int) int {
	d := intSetting(store, owner, "oplog.retainDays", def)
	if d < 7 {
		d = 7
	}
	return d
}
