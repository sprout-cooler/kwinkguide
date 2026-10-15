# releases/ —— 版本化 .fpk 归档（只增不覆盖、版本号不复用）

> 打包纪律（用户 2026-10-15 要求，`scripts/build.sh` 强制执行）：
> **每次打包自动递增 manifest 版本号（patch +1），禁止覆盖或复用已有安装包；旧包永久保留，sha256 可追溯。**

## 命名规范

```
kwinkguide_<version>_x86_<YYYYMMDD>[_n].fpk
```

- `<version>`：构建时自动递增后的 manifest 版本（如 `0.3.1`）；
- `x86`：目标架构（本项目仅 amd64，2026-10-15 起）；
- `_n`：同版本同日重复归档的序号（正常不会出现——版本号每包必递增；此为防御性兜底）。

## 自动归档流程（build.sh 每次执行）

1. 读取 `manifest` 的 `version`，patch 位 +1；
2. 校验新版本号未出现在本目录任何历史包名中（出现过则继续递增）；
3. 构建完成后产物从根目录移入本目录并按上述规则命名；
4. 向 `CHECKSUMS.txt` **追加**一行：`sha256  文件名  version=… date=… git=<构建时 HEAD>`。

## 追溯说明

- `CHECKSUMS.txt` 随 Git 提交（`.fpk` 二进制本身不入库，避免仓库膨胀）；
- `git=` 字段 = 构建时工作区所处的提交（构建产物在提交前生成，故指向源码内容等同的前一个提交）；
- 回填条目（标注 `backfill`）= 自动归档流程上线前的手工归档；
- fnpack 打包时会把 manifest 规范化为 `key = value` 对齐格式写入包内，包内版本可用
  `tar -xOf <包> manifest | grep version` 核对。

## 由谁产出

`bash scripts/build.sh`（唯一入口）。禁止手工把旧版本号写回 `manifest` 或手工覆盖本目录文件。
