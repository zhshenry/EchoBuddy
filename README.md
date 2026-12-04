<h1 align="center"><img src="./assets/echobuddy-logo.png" alt="EchoBuddy" width="236"></h1>

<p align="center">Windows 桌面离线听写</p>

<p align="center">
  <strong>简体中文</strong> · <a href="./README.en.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/zhshenry/EchoBuddy/releases"><strong>从 GitHub Releases 下载 Windows x64 安装包</strong></a>
</p>

## 功能

- **写入光标处**。可选「流式输入」或「整句写入」，边说边分批写入，或停录后一次写入。中途换了输入位置，剩余转写会留在气泡里，供你重新写入或复制。
- **离线转写**。麦克风录音在本机识别，断网也能听写。
- **边说边看**。短听写时点击浮窗上的气泡，可以查看正在生成的文字。
- **会议录音**。在浮窗设置切换到「会议录音」，可录麦克风、电脑声音或双轨，录音以 WAV 格式保存在本机。打开「更多设置 → 会议记录」可看离线转写和说话人标注，点时间跳到对应录音位置。
- **自定义浮窗**。拖动头像或声波可移动浮窗。拖到左侧、右侧或屏幕顶部后，浮窗可以自动收起，收起后仍可录音和停录。可在设置里调整贴边行为、头像、配色和听写快捷键。
- **应用内更新**。EchoBuddy 会在后台检查新版，也可以在设置里手动检查。下载完成后，由你确认重启安装。「版本更新」页可开启带 BETA 标识的「接收预发布更新」，试用 RC；默认只接收正式版，关闭不会降级。

## 安装与使用

1. 打开上方的发布页，在所需版本的 **Assets** 中下载 `EchoBuddy-Setup-<版本>-x64.exe`。从 v0.3.0 起，安装或升级时请在 Windows 提示中允许管理员权限，以注册系统文本服务。日常听写使用普通权限即可。
2. 打开 EchoBuddy，把光标放在要输入的地方。点浮窗右侧的麦克风，或按默认快捷键 `Ctrl+Alt+M` 开始听写。
3. 说完后，再点一次按钮或按同一个快捷键结束听写。

选择「整句写入」后，EchoBuddy 会优先通过 Windows 文本服务（TSF）把转写写入开录时的光标位置。你可以继续使用自己的输入法。编辑器无法使用 TSF 时，EchoBuddy 会尝试原有写入方式。录音中换了输入位置，或无法确认写入结果时，可在气泡里查看转写。

## 开发与发布

默认先发布 `X.Y.Z-rc.N` 预发布版；明确转正式后，从最新已发布 RC 的冻结源码准备正式版。详见 [RC 发布与 BETA 更新选择方案](docs/requirements/release-channels.md)。
