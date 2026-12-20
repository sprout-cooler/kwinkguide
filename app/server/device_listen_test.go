package main

// 设备直连监听范围守卫（飞牛应用中心 2026-12-20 审核整改）。
//
// 核心断言：默认模式必须是 lan，且 lan 模式下**不得出现通配地址 / IPv6 地址**——
// 审核打回的根因就是 net.Listen("tcp", ":"+port) 在 Linux 上绑了 [::]（IPv6 通配），
// 配合 network_mode: host 直接暴露到公网 IPv6。这些是代码级硬约束，构建通过不代表成立。

import (
	"net"
	"os"
	"testing"
)

func TestNormalizeDeviceListenMode(t *testing.T) {
	cases := map[string]string{
		"":        deviceListenLAN,
		" lan ":   deviceListenLAN,
		"LAN":     deviceListenLAN,
		"all":     deviceListenAll,
		" OFF\n":  deviceListenOff,
		"public":  "",
		"0.0.0.0": "",
	}
	for in, want := range cases {
		if got := normalizeDeviceListenMode(in); got != want {
			t.Errorf("normalizeDeviceListenMode(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestReadDeviceListenModeDefaultsToLAN(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("DEVICE_LISTEN", "")
	if got := readDeviceListenMode(dir); got != deviceListenLAN {
		t.Fatalf("旧版本无配置文件时默认应为 %q（不监听公网 IPv6），实际 %q", deviceListenLAN, got)
	}
	// 文件优先于环境变量（用户在界面改过之后以文件为准）
	if err := writeDeviceListenMode(dir, deviceListenOff); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEVICE_LISTEN", "all")
	if got := readDeviceListenMode(dir); got != deviceListenOff {
		t.Fatalf("持久化文件应优先于环境变量，实际 %q", got)
	}
	// 文件内容非法时回落环境变量，再回落默认
	if err := os.WriteFile(dir+string(os.PathSeparator)+deviceListenFile, []byte("bogus"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := readDeviceListenMode(dir); got != deviceListenAll {
		t.Fatalf("文件非法时应使用环境变量，实际 %q", got)
	}
	t.Setenv("DEVICE_LISTEN", "")
	if got := readDeviceListenMode(dir); got != deviceListenLAN {
		t.Fatalf("文件与环境变量都不可用时应回落 %q，实际 %q", deviceListenLAN, got)
	}
}

func TestDeviceListenAddrsLANNeverWildcardOrIPv6(t *testing.T) {
	addrs := deviceListenAddrs(deviceListenLAN)
	if len(addrs) == 0 {
		t.Fatal("lan 模式至少要绑 127.0.0.1")
	}
	seenLoopback := false
	for _, a := range addrs {
		if a == "" {
			t.Fatalf("lan 模式不得出现通配地址（空主机 = %q 即 [::] 双栈）", ":"+"port")
		}
		ip := net.ParseIP(a)
		if ip == nil {
			t.Fatalf("lan 模式地址不可解析: %q", a)
		}
		if ip.To4() == nil {
			t.Fatalf("lan 模式不得绑定 IPv6 地址: %q", a)
		}
		if ip.IsUnspecified() {
			t.Fatalf("lan 模式不得绑定通配地址: %q", a)
		}
		if !ip.IsLoopback() && !ip.IsPrivate() {
			t.Fatalf("lan 模式只允许回环或私网 IPv4，出现 %q", a)
		}
		if ip.IsLoopback() {
			seenLoopback = true
		}
	}
	if !seenLoopback {
		t.Fatal("lan 模式必须包含回环地址（本机插件/Web 自检依赖它）")
	}
}

func TestDeviceListenAddrsModes(t *testing.T) {
	if got := deviceListenAddrs(deviceListenOff); got != nil {
		t.Fatalf("off 模式不应绑定任何地址，实际 %v", got)
	}
	all := deviceListenAddrs(deviceListenAll)
	if len(all) != 1 || all[0] != "" {
		t.Fatalf("all 模式应为单个通配主机（拼成 :port），实际 %v", all)
	}
}

// TestBindDeviceAddrsLANBindsNoWildcard 真实 bind 一次，确认监听套接字本身
// 不是通配地址、且只落在 IPv4 上（审核关注的就是「监听地址族」）。
func TestBindDeviceAddrsLANBindsNoWildcard(t *testing.T) {
	lns, err := bindDeviceAddrs(deviceListenLAN, "0")
	if err != nil {
		t.Fatalf("lan 模式绑定失败: %v", err)
	}
	defer func() {
		for _, ln := range lns {
			_ = ln.Close()
		}
	}()
	for _, ln := range lns {
		ta, ok := ln.Addr().(*net.TCPAddr)
		if !ok {
			t.Fatalf("监听地址类型异常: %T", ln.Addr())
		}
		if ta.IP == nil || ta.IP.IsUnspecified() {
			t.Fatalf("lan 模式绑到了通配地址 %v（会被公网 IPv6 直通）", ta.IP)
		}
		if ta.IP.To4() == nil {
			t.Fatalf("lan 模式绑定了 IPv6 地址 %v", ta.IP)
		}
	}
}

func TestApplyDeviceListenForcedOff(t *testing.T) {
	if !devicePortForcedOff(config{DevicePort: "0"}) || !devicePortForcedOff(config{DevicePort: ""}) {
		t.Fatal("DEVICE_PORT 为 0/空时必须视为部署配置强制关闭")
	}
	if devicePortForcedOff(config{DevicePort: "39232"}) {
		t.Fatal("DEVICE_PORT=39232 不应被判定为强制关闭")
	}
	port, err := applyDeviceListen(config{DevicePort: "0"}, nil, deviceListenAll)
	if err != nil || port != "" {
		t.Fatalf("部署配置关闭时不应绑定端口，实际 port=%q err=%v", port, err)
	}
	if got := currentDeviceListenMode(); got != deviceListenAll {
		t.Fatalf("模式状态应记录为请求值 %q，实际 %q", deviceListenAll, got)
	}
}
