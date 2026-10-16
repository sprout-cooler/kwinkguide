# Firefox 发布材料（1.7）

KwinkGuide 插件 Firefox 版已随构建产出（`releases/kwinkguide-ext-<ver>-firefox.zip`），
本文说明上架 Mozilla AMO（addons.mozilla.org）的步骤与注意事项。

## 当前 Firefox 适配状态（已随 0.4.x 完成）

- manifest：MV3 + `browser_specific_settings.gecko`（id `kwinkguide@kwinkguide.app`，strict_min_version 109.0）
- 背景：MV3 event page（Firefox 不支持 SW 背景），esbuild 打包为单文件 IIFE
- API：`chrome.*` Promise 化形态（Firefox 106+）；identity 用 `browser.identity`（Promise 形态）
- host 权限：`host_permissions` 在 Firefox MV3 中即"可选"，配对/授权时 `permissions.request` 动态授予
- 一键收藏：无 `chrome.scripting` 时自动降级为打开设置页

## 上架步骤（需要用户操作）

1. **准备材料**
   - `releases/kwinkguide-ext-<ver>-firefox.zip`（当前版）
   - 图标 16/48/128（`extension/dist-firefox/icons/`，已含）
   - 截图：新标签页、设置页、授权弹窗（**真实截图，禁止占位图**）
   - 描述文本：中文（简体）
2. **注册 AMO 开发者账号**：https://addons.mozilla.org/developers/ （需邮箱验证）
3. **提交扩展**：Submit a New Add-on → 上传 zip → 选择平台（Firefox）→ 填写元数据
4. **审核注意**：
   - `host_permissions` 宽匹配（http/https 全量）会触发人工审核——需在描述中说明用途
     （"仅用于连接用户自己的飞牛 NAS 与收藏当前页面"）
   - 一次性授权/令牌说明：授权页 grant.html 流程建议在描述中附截图说明
   - 审核周期通常 1–3 个工作日
5. **自托管分发（免审核）**：Firefox 支持「临时加载」
   （about:debugging → 此 Firefox → 临时载入附加组件 → 选 zip 内 manifest.json 所在目录），
   或企业策略部署；亲属/自己多机可用此方式。

## 与 Chrome/Edge 的差异维护点

| 项目 | Chrome/Edge | Firefox |
|---|---|---|
| 背景形态 | MV3 service worker（ESM） | MV3 event page（esbuild 单文件） |
| identity 回调宿主 | `*.chromiumapp.org` | `*.extensions.allizom.org`（mint 白名单已含） |
| 权限模型 | optional_host_permissions | host_permissions（等同可选） |
| 一键收藏 | scripting.executeScript 注入浮层 | 降级打开设置页 |
