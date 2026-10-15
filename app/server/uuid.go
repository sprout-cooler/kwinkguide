package main

// 纯 Go 工具：UUIDv7 生成、随机令牌、SHA-256 哈希。
// ⚠️ 服务端是 NAS 上的 Go 进程，crypto/rand 始终可用（"非安全上下文"只影响浏览器端 JS，
// 不影响本服务端）；因此这里直接用 crypto/rand，无需降级。浏览器端另行实现 JS 兜底。

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"math/big"
	"time"
)

// uuidV7 生成时间有序的 UUIDv7（48-bit 毫秒时间戳 + 74-bit 随机），
// 单次冲突概率可忽略，且按时间排序有利于索引。
func uuidV7() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	ms := uint64(unixMilli())
	binary.BigEndian.PutUint32(b[0:4], uint32(ms>>16))
	binary.BigEndian.PutUint16(b[4:6], uint16(ms&0xffff))
	b[6] = (b[6] & 0x0f) | 0x70 // version 7
	b[8] = (b[8] & 0x3f) | 0x80 // RFC 4122 variant
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// randToken 生成 32 字节十六进制随机令牌（设备配对凭据）。
func randToken() string {
	var b [32]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

// sha256Hex 对令牌做一次性哈希后存储（明文令牌不落库）。
func sha256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// unixMilli 返回当前 Unix 毫秒。
func unixMilli() int64 {
	return time.Now().UnixMilli()
}

// randomSixDigit 生成一个 6 位随机数字串（配对码，纯展示用，不需要密码学强度）。
func randomSixDigit() string {
	n, _ := rand.Int(rand.Reader, big.NewInt(1000000))
	return fmt.Sprintf("%06d", n.Int64())
}
