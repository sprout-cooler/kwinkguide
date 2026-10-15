# releases/ —— 版本化 .fpk 归档（只增不覆盖）

命名规范：`kwinkguide_<version>_<x86|arm>_<YYYYMMDD>[_n].fpk`

由 `scripts/build.sh` / `scripts/build.ps1` 自动归档。
本目录内容不进 Git 主流通（*.fpk 已被 .gitignore 排除），
版本回溯以 Git tag + 本目录实体文件双保险。
