package main

// 应用版本：由 build.sh 每次构建写入 version.txt（值 = manifest.version），
// 经 //go:embed 编进二进制，/api/health 返回给前端与插件显示。

import (
	_ "embed"
	"strings"
)

//go:embed version.txt
var versionTxt string

func appVersion() string {
	return strings.TrimSpace(versionTxt)
}
