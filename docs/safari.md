# Safari 适配材料（P2-4）

> ⚠️ **环境限制声明**：Safari Web Extension 的构建与签名需要 **macOS + Xcode +
> Apple Developer Program 账号（$99/年）**，当前开发环境（Windows）无法产出可安装的
> Safari 扩展。本文给出完整适配方案与材料，供有 Mac 时执行。

## 技术路径

Safari 14+ 支持 Web Extension（与 Chrome MV3 高度兼容），最小改动路径：

1. **复用现有产物**：Safari 接受 MV2/MV3 manifest；我们的 `dist-chrome` 基本可用，
   需以下调整：
   - manifest 去掉 `chrome_url_overrides`（Safari 不支持新标签页接管，
     替代方案：`options_page` 常驻 + 主页书签，或接受"打开弹出面板"形态）
   - `background.service_worker` → `background.scripts`（Safari 用 persistent background page）
   - `optional_host_permissions` 保留（Safari 支持）
   - `identity.launchWebAuthFlow`：Safari 的 `browser.identity.launchWebAuthFlow`
     行为与 Chromium 一致（redirect_uri 用 `browser.identity.getRedirectURL()`），
     mint 白名单需追加 Safari 的回调宿主（`https://<id>.safari-web-extension/` 形态，
     以 Xcode 转换后实际值为准）
2. **Xcode 转换**（在 Mac 上执行）：
   ```bash
   xcrun safari-web-extension-converter /path/to/extension/dist-chrome \
     --project-location ~/SafariProjects/KwinkGuide \
     --app-name "KwinkGuide" --bundle-id com.kwinkguide.ext
   ```
   生成的 Xcode 项目：macOS 宿主 App 内嵌扩展；构建 archive 后分发/上架
    Mac App Store（或 Developer ID 签名 + 公证后官网分发）。
3. **mint 白名单追加**：`app/server/auth_grant.go` 的 `isAllowedGrantRedirect`
   增加 Safari 回调宿主后缀（转换后确认实际 host，形如
   `*.safari-web-extension` 或团队域名回调），改完需重新打包 fpk。

## 材料清单（当前仓库已备）

- 图标：`extension/dist-chrome/icons/`（16/48/128，Safari 直接用）
- 授权页：`www/grant.html`（网关形态，Safari 同样经网关）
- 设置页/新标签页源码：`extension/src/`（Vue 构建产物跨浏览器复用）

## 工作量估计（有 Mac 后）

| 步骤 | 估计 |
|---|---|
| manifest 调整 + 本地跑通 | 0.5 天 |
| Xcode 转换 + 真机验证（授权/同步） | 1 天 |
| mint 白名单 + fpk 重打包 | 0.5 天 |
| 签名/公证/分发 | 1–2 天（依赖账号审核） |
