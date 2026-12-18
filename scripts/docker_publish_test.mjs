// Docker 镜像推送接线的守卫测试（无网络、无 docker 也能跑）
// 覆盖：缺令牌必须"跳过"（退出码 2）而不是失败或假装成功；令牌不得出现在输出里；
//       release.mjs 的帮助与参数解析里必须有 --no-docker。
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const NODE = process.execPath
let pass = 0
const ok = (m) => { console.log('✅ ' + m); pass++ }

// 隔离 HOME/USERPROFILE：确保读不到真实令牌文件
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-docker-test-'))
const baseEnv = { ...process.env, USERPROFILE: tmpHome, HOME: tmpHome }
delete baseEnv.DOCKERHUB_TOKEN
delete baseEnv.DOCKER_TOKEN
delete baseEnv.DOCKERHUB_USER
// 禁用「本机已登录凭据」兜底，保证"缺令牌"分支可测（否则本机登录了就会走复用分支）
baseEnv.KG_DOCKER_CRED_HELPER = 'off'

function runNode(args, env, input) {
  return spawnSync(NODE, args, { cwd: ROOT, encoding: 'utf8', env, input, shell: false })
}

// ① 缺令牌 → 退出码 2（跳过），且提示怎么配置
{
  const r = runNode(['scripts/publish-docker.mjs', '--tag', '0.0.0-test'], baseEnv)
  assert.strictEqual(r.status, 2, `缺令牌应退出 2，实际 ${r.status}\n${r.stdout}${r.stderr}`)
  assert.ok(/跳过镜像推送/.test(r.stdout + r.stderr), '缺令牌必须明确说"跳过"')
  assert.ok(/--set-token dockerhub/.test(r.stdout + r.stderr), '缺令牌时要给出配置方式')
  ok('缺令牌 → 退出码 2 且明确提示跳过（不假装成功）')
}

// ② dry-run 打印计划、退出 0、不泄露令牌
{
  const secret = 'dckr_pat_TEST_SECRET_abcdef'
  const env = { ...baseEnv, DOCKERHUB_USER: 'tester', DOCKERHUB_TOKEN: secret }
  const r = runNode(['scripts/publish-docker.mjs', '--tag', '0.0.0-test', '--dry-run'], env)
  assert.strictEqual(r.status, 0, `dry-run 应退出 0，实际 ${r.status}\n${r.stdout}${r.stderr}`)
  const out = r.stdout + r.stderr
  assert.ok(!out.includes(secret), '输出里不得出现令牌原文')
  assert.ok(/dry-run/.test(out) && /令牌：已找到/.test(out), 'dry-run 应说明令牌是否找到（不显示内容）')
  ok('dry-run 只打印计划、退出 0、输出不含令牌')
}

// ③ "用户名:令牌" 形式能被拆开（用 dry-run 观察来源与用户名）
{
  const r = runNode(['scripts/publish-docker.mjs', '--tag', '0.0.0-test', '--dry-run'], {
    ...baseEnv, DOCKERHUB_TOKEN: 'kwink:secret123',
  })
  assert.strictEqual(r.status, 0)
  assert.ok(/用户 kwink/.test(r.stdout), `应解析出用户名：\n${r.stdout}`)
  assert.ok(!r.stdout.includes('secret123'), '不得回显令牌')
  ok('DOCKERHUB_TOKEN="用户名:令牌" 可解析且不回显令牌')
}

// ④ --help 可读，且 exit 0
{
  const r = runNode(['scripts/publish-docker.mjs', '--help'], baseEnv)
  assert.strictEqual(r.status, 0)
  assert.ok(/--dry-run/.test(r.stdout) && /退出码/.test(r.stdout))
  ok('--help 正常（含退出码语义）')
}

// ⑤ release.mjs：帮助与参数解析必须有 --no-docker（接线可单独开关）
{
  const r = runNode(['scripts/release.mjs', '--help'], baseEnv)
  assert.strictEqual(r.status, 0)
  assert.ok(/--no-docker/.test(r.stdout), 'release.mjs 帮助里必须有 --no-docker')
  // 未接线的参数会被判为"未知参数"，退出 2 —— 说明解析器已认识它
  const r2 = runNode(['scripts/release.mjs', '--no-docker', '--dry-run', '--tag', 'v0.0.0-test'], baseEnv)
  assert.strictEqual(r2.status, 0, `--no-docker 应被接受，实际 ${r2.status}\n${r2.stdout}${r2.stderr}`)
  assert.ok(!/未知参数/.test(r2.stdout + r2.stderr), '--no-docker 不应被判为未知参数')
  ok('release.mjs 已接线 --no-docker（默认开启镜像推送）')
}

// ⑥ 源码级守卫：发版链路失败不得被吞成成功
{
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'release.mjs'), 'utf8')
  assert.ok(/publish-docker\.mjs/.test(src), 'release.mjs 必须调用 publish-docker.mjs')
  assert.ok(/r\.status === 2/.test(src), '必须把"跳过"（2）与"失败"分开处理')
  assert.ok(/return 1/.test(src), '镜像推送失败必须以非 0 结束')
  ok('发版链路：跳过与失败分开，失败以非 0 结束')
}

fs.rmSync(tmpHome, { recursive: true, force: true })
console.log(`\nDocker 推送接线测试：${pass} 项全部通过`)
