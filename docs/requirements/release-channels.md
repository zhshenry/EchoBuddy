# EchoBuddy · RC 发布与 BETA 更新选择

日期：2026-12-04。参考：[AI Bot「发版」聊天](codex://threads/01a21dda-5586-78c0-b00a-c6906f79e2ea) 中最新 RC 决定。该聊天较早的“数字版本直接改预发布标记”方案已被 RC 方案取代。

## 方案与用户行为

| 项目 | 规则 |
| --- | --- |
| 默认发行 | `X.Y.Z-rc.1 → X.Y.Z-rc.2`，GitHub Pre-release，不设置为 Latest |
| 正式发行 | 用户明确要求“转正式”后，从最高版本的已发布 RC tag 冻结源码准备 `X.Y.Z`，重新构建 |
| 更新入口 | 设置 → 版本更新 → 接收预发布更新，灰色 BETA 标识 |
| 默认关闭 | 只接收正式版；即使安装了 RC，仍尊重保存的开关值 |
| 开启 | 接收适用的新 RC 与正式版；沿用自动下载、手动重启安装 |
| 关闭 | 撤销待安装版本、取消旧下载，等待旧请求结束后检查正式版；不降级 |
| 持久化 | 本机 `settings.json`；保存失败保持旧值，并在设置页提示 |
| 数据与安装 | 共用现有安装方式、配置与会议数据，不创建第二套应用或便携版 |

`BETA` 是试用入口标识，版本号统一使用 `-rc.N`，不另加 `-beta` 或 `-alpha`。

## 实现

更新器显式关闭降级和退出时自动安装；通道变化立即使旧下载、旧成功事件和旧待安装状态失效，新的检查等待旧请求完成。听写、会议、声纹、快捷键编辑及待恢复文本继续阻止安装。

锁定的 electron-updater 6.8.9 会把 rc 当作自定义通道，导致订阅状态下 RC 不能发现对应正式版。构建只对 GitHubProvider 的该条件作兼容转换，依赖源码不被修改；条件变化时构建失败，要求重新验证。使用真实 SDK、回环 GitHub feed、RC 元数据与安装包字节校验覆盖此路径。

RC 使用独立 `rc.yml`，正式版使用 `latest.yml`，本地产物分别写入 `release/installer/rc` 和 `release/installer/latest`。四项发行资产为安装包、blockmap、对应 yml 和 SHA256SUMS.txt。发布前核对版本、路径、大小、SHA512 与 SHA256；先上传草稿，核对远端资产后才公开。

## 发 RC

先在候选分支整合本次范围并选择高于已发布版本的版本。下面版本仅为命令示例，不代表已经发布。

```powershell
npm version 0.3.2-rc.1 --no-git-tag-version
# 审核、提交并推送本次候选；不要夹带其他未提交工作。
npm run dist:installer
npm run release:publish -- --notes release/release-notes.md
```

发布工具要求干净工作区、已推送的精确提交，并绑定该 SHA 创建 Release。构建保存本地 build.json，把候选提交、源码干净状态与四项资产哈希绑定，发布时再次验证，防止同版本旧安装包混入。重复版本被拒绝；修改已公开的 RC 时递增序号，不覆盖原包。RC 不取代 GitHub Latest，普通用户继续只看到正式版。

CI 提供手动触发的 `RC build and checks` 工作流，接受冻结 RC tag，只读检出，回归、构建与安装包生成各执行一次，上传四项资产和 build.json。它不公开 Release、不写仓库；公开发布由显式的本地发布命令完成。

## 转正式

```powershell
npm run release:promote
# 切换到工具输出的独立 worktree，检查来源记录，提交并推送根版本号变更。
npm ci
npm run dist:installer -- --stable
npm run release:publish -- --stable --notes release/release-notes.md
```

工具从最新已发布 RC tag 创建独立 worktree，记录来源 Release ID 和 commit；只改 package.json、package-lock.json 根版本。正式发布重新核对来源仍是最新 RC、tag 没有移动、源码没有夹带功能改动。包内版本改变，安装包必须重新构建，不能直接把带 `-rc.N` 的旧安装包标成正式版。

## 检查安排

功能修改同步维护实现、测试断言和夹具。开发阶段运行受影响检查；冻结候选后运行一次类型检查、全套回归和构建。EchoBuddy 目前测试规模较小，不照搬 AI Bot 的八分片或夜间全量体系。

安装包验收仍需检查：实际安装后启动、保存数据、从上一正式版升级、BETA 默认及切换行为、RC 连续升级和 RC 转正式。转正式可复用冻结 RC 的功能回归证据，但新安装包仍须验证版本、安装启动、升级及哈希。未完成的真实服务验证不得写为已通过。

## 当前边界

开发目录仍以 0.2.2 为包版本，并有既存未发布改动；用户正在使用的安装版为 0.3.1。此次实现发布机制，不自动把整个开发目录升级、提交或公开发布。首次使用开关，需要安装包含这次改动的新版本；旧版没有该入口，不能凭空订阅 RC。

## 验收结果（2026-12-04）

| 检查 | 结果 |
| --- | --- |
| TypeScript 类型检查 | 通过 |
| 原有与新增 TypeScript 测试 | 85 通过，0 失败 |
| 发布、RC 规则、真实 SDK 测试 | 21 通过，0 失败 |
| Vite、Electron、Windows 原生组件构建 | 通过；更新 SDK 随主进程打包，RC 兼容条件命中 |
| 手动只读 CI | YAML 校验及 8 个 PowerShell run 步骤的语法解析通过；未触发远程工作流 |
| 真实更新 SDK 回环验证 | 正式版跳过 RC／订阅 RC、RC 连续升级、订阅与退订 RC 接收正式版、不降级、损坏字节拒绝，共 8 场景通过 |
| 发布命令隔离验证 | 脏源码、重复版本、移动 tag、旧提交安装包、脏源码构建均不写 Release；远端哈希不符时保持草稿；正式发布拒绝夹带产品改动 |
| 真实 Electron 界面／preload／IPC | 开启、关闭、磁盘保存、完整进程重启保留、实际写入失败回滚通过 |

所有发布命令测试使用命令替身，没有创建草稿或公开真实 Release。SDK 使用回环 HTTP 和合成安装字节，校验真实 SHA512 并拦截安装交接，不等同于运行真实 NSIS 安装包。

### 界面验证

Browser plugin not available；本机现有项目也未找到 Playwright。采用隔离 Electron 的真实构建与公开桌面 IPC，直接操作渲染后的开关、读取偏好文件并完整退出／重启。软件绘制，960×580 与 440×720 逻辑窗口。用户正在使用的 EchoBuddy 配置和安装未被此次界面测试修改。

路径：设置 → 版本更新 → 接收预发布更新 → 开启 → 完整退出 → 同 profile 重启 → 保持开启 → 窄窗 → 关闭 → 模拟实际保存失败。

| 界面检查 | 结果 |
| --- | --- |
| 页面身份 | EchoBuddy；`echobuddy://app/index.html?view=settings#updates` |
| 非空与错误覆盖层 | 标题、版本、更新按钮、日志、BETA 开关及说明均存在，无错误覆盖层 |
| 运行错误／未处理异常 | 目标流程无相关渲染错误；模拟保存失败时的主进程文件错误是预期测试输入 |
| 默认与重启 | 首次关闭；开启保存 true，完整重启读取 true；关闭保存 false |
| 保存失败 | 显示「无法保存更新偏好」，开关与主进程保持旧值 |
| 窄窗与截图 | 开关在视口内、说明自然换行，无横向溢出；截图已人工查看 |

截图中 `0.3.2-rc.1` 是隔离测试夹具的包版本，不是已经发布的版本。

[首次与开启原始结果](C:/Users/henry/AppData/Local/Temp/echobuddy-beta-ui-70dfab3e5bba4e4cbbd3d4203ca4bff3/first-ui.json) · [重启、窄窗与保存失败结果](C:/Users/henry/AppData/Local/Temp/echobuddy-beta-ui-70dfab3e5bba4e4cbbd3d4203ca4bff3/second-ui.json) · [默认界面](C:/Users/henry/AppData/Local/Temp/echobuddy-beta-ui-70dfab3e5bba4e4cbbd3d4203ca4bff3/beta-default.png) · [开启界面](C:/Users/henry/AppData/Local/Temp/echobuddy-beta-ui-70dfab3e5bba4e4cbbd3d4203ca4bff3/beta-enabled.png) · [窄窗](C:/Users/henry/AppData/Local/Temp/echobuddy-beta-ui-70dfab3e5bba4e4cbbd3d4203ca4bff3/beta-narrow.png)。证据保存在临时目录，可能被系统临时文件清理移除。

### 待完成的真实发布验收

当前尚未提交、推送、生成新公开 RC 或将此功能安装到本机 0.3.1。真实 GitHub 下载、真实 NSIS 安装与跨版本升级，需在确定候选范围并发布下一 RC 时执行。不得用上面的回环测试替代这些结果。

自动审批曾拒绝「推送 RC tag 即自动公开 Release」的持久 CI 配置，理由是未明确授权远程仓库写入和自动发布。本次改为手动触发、contents: read、只生成安装资产的安全替代方案；没有启用自动公开发布。

### 外部规则

RC 低于相应正式版本的排序遵循 [SemVer](https://semver.org/#spec-item-11)。草稿、预发布和 Latest 参数依据 [GitHub CLI release create](https://cli.github.com/manual/gh_release_create)；SDK 细节以仓库锁定的 electron-updater 6.8.9 源码及本次真实 SDK 验证为准。
