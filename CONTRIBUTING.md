# 参与 EchoBuddy 开发

欢迎反馈问题和提交改动。开始前建议先读 [README](README.md)、[UI 规范](DESIGN.md) 和 [docs/requirements/](docs/requirements/) 中与改动相关的功能方案。

## 开发环境

需要 Windows x64 和 Node.js 24 或更高版本。

```powershell
git clone https://github.com/zhshenry/EchoBuddy.git
cd EchoBuddy
npm ci
npm run dev
```

`npm run dev` 会先准备本机语音识别资源（`npm run prepare:speech`），再构建并启动 Electron。

## 目录

| 目录 | 内容 |
| --- | --- |
| `src/` | 浮窗与设置界面（React） |
| `electron/` | 主进程：听写、写入、更新、反馈、偏好设置等 |
| `shared/` | 主进程与界面共用的类型和契约 |
| `native/` | Windows 原生组件：输入、会议录音、TSF 文本服务 |
| `tooling/` | 构建、安装包和发布脚本及其测试 |
| `tests/` | 业务回归测试 |
| `docs/requirements/` | 功能方案、分支与发布约定、各版本发布说明 |
| `design/` | 设计稿与原型 |

## 修改与验证

- 改动保持聚焦，说明要解决的问题、改动后的行为和做过的检查。
- 保护用户数据，不要顺手改动无关内容。
- 界面改动遵循 [DESIGN.md](DESIGN.md)，并检查失败、空状态和窄窗口下的表现。
- 功能行为有变化时，同步更新 `docs/requirements/` 中对应的方案。

提交前运行：

```powershell
npm run typecheck
npm test
npm run build
```

开发时可以先运行与改动相关的单个测试，提交前再跑完整检查。未能验证的部分，例如真实模型服务、真实管理员安装或特定应用的写入兼容，请在说明中明确写出，编译通过不代表这些行为已验证。

验证听写、设置和更新时，请使用独立的配置和测试数据，不要用你正在使用的 EchoBuddy 数据做会修改数据的验证。

## 分支约定

日常开发在 `dev`，`main` 是生产发布分支，不直接向 `main` 提交日常改动。详见[分支与工作树约定](docs/requirements/branch-layout.md)。

## 发布

- 版本发布由维护者决定，打 tag、改版本号和发布前请先确认。
- 默认先发布 `X.Y.Z-rc.N` 预发布版；正式版从最新已发布 RC 的冻结源码准备。详见 [RC 发布与 BETA 更新选择方案](docs/requirements/release-channels.md)。
- Windows 只发布安装版，不提供便携版；发布资产为安装包、blockmap、更新元数据和 `SHA256SUMS.txt`。
- 每个版本的发布说明写入 `docs/requirements/release-v<版本>.md`。

## 反馈问题

在 [Issues](https://github.com/zhshenry/EchoBuddy/issues) 提交，或使用应用内「更多设置 → 问题反馈」。请不要在公开 Issue 中贴 API 密钥、录音或聊天内容。
