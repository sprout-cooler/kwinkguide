#!/usr/bin/env node
/**
 * publish-docker.mjs —— 构建并推送多架构镜像（linux/amd64 + linux/arm64）
 *
 * 接入发版链路：scripts/release.mjs 每次发版自动调用（`--no-docker` 可关）。
 * 也可单独跑：
 *   node scripts/publish-docker.mjs                 # 用 app/server/version.txt 的版本
 *   node scripts/publish-docker.mjs --tag 0.5.60
 *   node scripts/publish-docker.mjs --dry-run       # 只打印计划，不碰 docker/网络
 *
 * 退出码：0=成功（含"远端已有同 tag"的幂等跳过）  1=失败  2=跳过（缺令牌 / 缺 docker）
 *   —— 2 与 1 必须分开：缺令牌是"没做"，失败是"做了没成"，不能混为一句"已发布"。
 *
 * 令牌（绝不写进仓库 / 文档 / 日志）：
 *   环境变量：DOCKERHUB_USER + DOCKERHUB_TOKEN（不含冒号的纯令牌）
 *            或 DOCKERHUB_TOKEN = "用户名:令牌"（令牌文件同格式）
 *   令牌文件：node scripts/release.mjs --set-token dockerhub kwink:dckr_pat_xxx
 *   登录用 `docker login --password-stdin`，令牌不进命令行参数；输出统一做脱敏。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getToken, TOKEN_FILE_PATH } from "./release-tokens.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, "..");

const log = (...a) => console.log(...a);
const warn = (...a) => console.warn("⚠️ ", ...a);
const err = (...a) => console.error("❌ ", ...a);

const HELP = `
publish-docker.mjs —— 构建并推送多架构镜像（amd64 + arm64）

  --tag <ver>        版本标签（默认取 app/server/version.txt）
  --image <repo>     镜像仓库地址（默认 kwink/kwinkguide）
  --force            远端已存在同 tag 时仍然覆盖（默认不覆盖，幂等跳过）
  --dry-run          只打印计划，不执行 docker 与网络操作
  --verify-only      只校验远端 manifest 的架构（不构建、不推送）
  --help / -h        显示本帮助

令牌：
  env  DOCKERHUB_USER + DOCKERHUB_TOKEN（纯令牌），或 DOCKERHUB_TOKEN="用户名:令牌"
  文件 ${TOKEN_FILE_PATH}
       写入：node scripts/release.mjs --set-token dockerhub 用户名:令牌

退出码：0=成功/幂等跳过  1=失败  2=跳过（缺令牌 / 缺 docker / 缺 bash）
`;

function parseArgs(argv) {
  const a = { tag: "", image: "kwink/kwinkguide", force: false, dryRun: false, verifyOnly: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`参数 ${k} 缺少取值`);
      return v;
    };
    switch (k) {
      case "--tag": a.tag = next(); break;
      case "--image": a.image = next(); break;
      case "--force": a.force = true; break;
      case "--dry-run": a.dryRun = true; break;
      case "--verify-only": a.verifyOnly = true; break;
      case "--help": case "-h": a.help = true; break;
      default: throw new Error(`未知参数：${k}`);
    }
  }
  return a;
}

function readVersion() {
  const f = path.join(ROOT, "app", "server", "version.txt");
  if (!fs.existsSync(f)) throw new Error(`缺少版本文件：${f}`);
  return fs.readFileSync(f, "utf8").replace(/\s+/g, "");
}

/** 拆 "用户名:令牌"；纯令牌则用户名留空（由 env DOCKERHUB_USER 补） */
function splitCred(raw) {
  const i = raw.indexOf(":");
  if (i <= 0) return { user: "", token: raw };
  return { user: raw.slice(0, i).trim(), token: raw.slice(i + 1).trim() };
}

/** 复用本机已登录凭据（与 kwinkvault / KwinkOffice 同一约定：口令只存在 Docker 凭据助手）。
 *  这里只读用户名（`docker-credential-desktop list`），**不读、不传、不落盘令牌**。
 *  KG_DOCKER_CRED_HELPER=off 可禁用（测试用）。 */
function helperUser() {
  const override = (process.env.KG_DOCKER_CRED_HELPER || "").trim();
  if (override === "off" || override === "none") return "";
  const candidates = [
    override,
    "docker-credential-desktop.exe",
    "docker-credential-desktop",
    path.join(process.env.LOCALAPPDATA || "", "Programs", "DockerDesktop", "resources", "bin", "docker-credential-desktop.exe"),
  ].filter(Boolean);
  for (const exe of candidates) {
    const r = spawnSync(exe, ["list"], { encoding: "utf8", windowsHide: true, shell: false });
    if (r.status !== 0 || !r.stdout) continue;
    try {
      const m = JSON.parse(r.stdout);
      const u = m["https://index.docker.io/v1/"];
      if (u) return String(u);
    } catch { /* 继续试下一个 */ }
  }
  return "";
}

/** 令牌来源：环境变量 > 用户级令牌文件 > 本机已登录的凭据助手；返回 { user, token, source, reuse } */
function resolveCred() {
  const envTok = (process.env.DOCKERHUB_TOKEN || process.env.DOCKER_TOKEN || "").trim();
  const envUser = (process.env.DOCKERHUB_USER || "").trim();
  if (envTok) {
    const c = splitCred(envTok);
    return { user: c.user || envUser, token: c.token, source: "env:DOCKERHUB_TOKEN", reuse: false };
  }
  let fromFile = null;
  try {
    fromFile = getToken("dockerhub");
  } catch {
    fromFile = null;
  }
  if (fromFile && fromFile.value) {
    const c = splitCred(fromFile.value.trim());
    return { user: c.user, token: c.token, source: fromFile.source || "token-file", reuse: false };
  }
  // 兜底：本机已 docker login（项目群约定：口令在 Docker 凭据助手里，脚本不接触）
  const hu = helperUser();
  if (hu) return { user: hu, token: "", source: "docker-credential-desktop（已登录）", reuse: true };
  return { user: "", token: "", source: "", reuse: false };
}

/** 输出脱敏：任何位置出现令牌都换成 *** */
function redact(text, token) {
  if (!text) return "";
  let s = String(text);
  if (token) s = s.split(token).join("***");
  return s;
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: ROOT, encoding: "utf8", shell: false, windowsHide: true, ...opts,
  });
  const out = redact((r.stdout || "") + (r.stderr || ""), opts.redactToken);
  return { status: r.status, out };
}

/** 找 bash：KG_BASH > PortableGit（本项目群便携版）> PATH 里的 bash */
function resolveBash() {
  const envBash = process.env.KG_BASH;
  if (envBash && fs.existsSync(envBash)) return envBash;
  const portableRoot = path.join(process.env.USERPROFILE || process.env.HOME || "", ".workbuddy", "binaries", "PortableGit", "versions");
  try {
    for (const v of fs.readdirSync(portableRoot)) {
      const p = path.join(portableRoot, v, "bin", "bash.exe");
      if (fs.existsSync(p)) return p;
    }
  } catch { /* 没有就不是问题，继续找 PATH */ }
  const which = process.platform === "win32" ? "where" : "which";
  const r = spawnSync(which, ["bash"], { encoding: "utf8", windowsHide: true });
  const line = (r.stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
  if (r.status === 0 && line) return line;
  return "";
}

function manifestArchs(rawJson) {
  try {
    const j = JSON.parse(rawJson);
    const list = Array.isArray(j.manifests) ? j.manifests : [];
    return list
      .filter((m) => m.platform && m.platform.architecture && m.platform.os !== "unknown")
      .map((m) => `${m.platform.os}/${m.platform.architecture}`);
  } catch { return []; }
}

/** 读远端 manifest 的平台列表。
 *  ⚠️ 不能用 `docker manifest inspect --raw`：Docker 29.x 已移除该参数（实测 unknown flag: --raw），
 *  用它做校验会把「推送成功」误判成「读不回 manifest」。优先 buildx imagetools，其次旧版 manifest inspect。 */
function remoteArchs(ref, redactToken) {
  const it = run("docker", ["buildx", "imagetools", "inspect", ref], { redactToken });
  if (it.status === 0) {
    const list = [...it.out.matchAll(/Platform:\s+([a-z0-9]+\/[a-z0-9]+)/g)]
      .map((m) => m[1]).filter((p) => !p.startsWith("unknown/"));
    if (list.length) return list;
  }
  const mk = run("docker", ["manifest", "inspect", ref], { redactToken });
  if (mk.status === 0) return manifestArchs(mk.out);
  return null;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { log(HELP); return 0; }

  const tag = (args.tag || readVersion()).replace(/^v/, "");
  const image = args.image;
  const ref = `${image}:${tag}`;

  log(`━━ 镜像推送 ━━ ${ref}（linux/amd64,linux/arm64）`);
  log(`   构建脚本：scripts/build_docker.sh（复用，不复制构建逻辑）`);

  const cred = resolveCred();
  if (args.verifyOnly) {
    const archs = remoteArchs(ref);
    if (!archs) {
      err(`读不回远端 manifest（${ref}）—— 不能确认双架构`);
      return 1;
    }
    const want = ["linux/amd64", "linux/arm64"];
    const missing = want.filter((w) => !archs.includes(w));
    if (missing.length) {
      err(`远端 ${ref} 缺少架构：${missing.join(", ")}（实际：${archs.join(", ")}）`);
      return 1;
    }
    log(`   ✔ 远端 ${ref} 架构齐全：${archs.join(", ")}`);
    return 0;
  }
  if (args.dryRun) {
    log(`   [dry-run] 令牌：${cred.token ? `已找到（来源 ${cred.source}，用户 ${cred.user || "未指定"}）` : cred.reuse ? `复用本机已登录凭据（${cred.source}，用户 ${cred.user}）` : "未找到"}`);
    log(`   [dry-run] 将执行：${cred.reuse ? "跳过 docker login（用已有登录）" : "docker login（stdin 传令牌）"} → build_docker.sh --push → manifest 校验双架构`);
    log(`   [dry-run] 远端已有 ${tag} 时默认幂等跳过${args.force ? "（--force 已指定，将覆盖）" : ""}`);
    return 0;
  }

  // ① 凭据：既没有令牌、也没有本机已登录 → 跳过（不阻断 fpk/发行版，但要说清楚是"没做"）
  if (!cred.token && !cred.reuse) {
    warn("没有 Docker Hub 令牌，本机也没有 docker login —— 跳过镜像推送（fpk 与发行版不受影响）");
    log(`   配置方式（三选一）：`);
    log(`     · 本机先 docker login（口令留给 Docker 凭据助手，脚本不接触）`);
    log(`     · node scripts/release.mjs --set-token dockerhub 用户名:令牌`);
    log(`     · 环境变量 DOCKERHUB_USER=用户名 DOCKERHUB_TOKEN=dckr_pat_xxx`);
    return 2;
  }
  if (!cred.reuse && !cred.user) {
    warn("只有令牌、没有用户名 —— Docker Hub 登录必须带用户名，跳过镜像推送");
    log(`   补用户名：环境变量 DOCKERHUB_USER=用户名，或写进令牌值：用户名:令牌`);
    return 2;
  }

  // ② docker 可用性（CLI + 引擎）
  const cli = run("docker", ["version", "--format", "{{.Server.Version}}"]);
  if (cli.status !== 0) {
    err("docker 引擎不可用 —— 镜像没有推送");
    log(redact(cli.out.trim().split(/\r?\n/).slice(0, 6).join("\n"), cred.token));
    log("   处置：启动 Docker Desktop（Windows）或确认 docker 守护进程在跑；确认后重跑：");
    log(`     node scripts/publish-docker.mjs --tag ${tag}`);
    return 1;
  }
  log(`   docker 引擎：${(cli.out || "").trim()}`);

  const bash = resolveBash();
  if (!bash) {
    err("找不到 bash —— scripts/build_docker.sh 无法执行，镜像没有推送");
    log("   处置：设置环境变量 KG_BASH 指向 bash.exe，或安装 Git for Windows");
    return 1;
  }

  // ③ 幂等：远端已有同 tag 直接跳过（覆盖是事故，必须显式 --force）
  const inspect = run("docker", ["manifest", "inspect", ref], { redactToken: cred.token });
  if (inspect.status === 0 && !args.force) {
    log(`   ✔ 远端已存在 ${ref}，跳过（要覆盖请显式加 --force）`);
    return 0;
  }

  // ④ 登录：有令牌才登录（令牌走 stdin，不进命令行参数、不进日志）；
  //    走「本机已登录」时直接复用凭据助手里的凭据，脚本不接触口令。
  if (cred.reuse) {
    log(`   复用本机已登录凭据：${cred.user}（${cred.source}，脚本不接触口令）`);
  } else {
    const login = run("docker", ["login", "-u", cred.user, "--password-stdin"], {
      input: cred.token, redactToken: cred.token,
    });
    if (login.status !== 0) {
      err("docker login 失败 —— 镜像没有推送");
      log(login.out.trim());
      log("   常见原因：令牌无 write 权限 / 用户名与令牌不匹配 / 到 registry-1.docker.io 的网络不通");
      log("   网络排查与替代仓库（阿里云 CCR / ghcr / quay）见 docs/docker-hub-publish.md");
      return 1;
    }
    log(`   登录成功：${cred.user}（令牌来源 ${cred.source}）`);
  }

  // ⑤ 构建 + 推送（全部构建逻辑在 build_docker.sh 里，这里只接线）
  const buildArgs = [path.join(ROOT, "scripts", "build_docker.sh"), "--push", "--tag", tag, "--image", image];
  if (args.force) buildArgs.push("--force");
  const build = run(bash, buildArgs, { redactToken: cred.token });
  if (build.out.trim()) process.stdout.write(build.out);
  if (build.status !== 0) {
    err(`build_docker.sh 失败（退出码 ${build.status}）—— 镜像没有推送`);
    return 1;
  }

  // ⑥ 校验：远端确实是双架构 manifest list
  const archs = remoteArchs(ref, cred.token);
  if (!archs) {
    err(`镜像已推送但读不回 manifest（${ref}）—— 不能确认双架构，请人工核对`);
    return 1;
  }
  const want = ["linux/amd64", "linux/arm64"];
  const missing = want.filter((w) => !archs.includes(w));
  if (missing.length) {
    err(`远端 ${ref} 缺少架构：${missing.join(", ")}（实际：${archs.join(", ") || "无"}）`);
    return 1;
  }
  log(`\n✅ 镜像已推送：${ref}（${archs.join(", ")}）`);
  log(`   拉取：docker pull ${image}:${tag}`);
  return 0;
}

try {
  process.exit(main());
} catch (e) {
  err(e.message || String(e));
  process.exit(1);
}
