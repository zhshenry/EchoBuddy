# EchoBuddy TSF 整句写入验证

这个 64 位 Windows 原型只写固定短句 `【EchoBuddy TSF 测试】`。测试记录 Windows 返回的编辑结果，以及写入前后的键盘输入法和剪贴板序号。正式听写的开录、停录与补写流程仍由现有版本负责。

本机 Windows 11 实测中，系统自动加载了语音组件。记事本、Google Chrome 的普通输入框和富文本框都从“左右”变成了“左【EchoBuddy TSF 测试】右”，各写入一次。三次均保持微软拼音，剪贴板序号未变。内网 WeLink 需要在装有客户端的电脑上单独验证。

## 先验证编辑器

解压后在普通 PowerShell 运行。测试程序会短暂打开自己的富文本框并自动关闭。运行前选中你平时用的微软拼音等中文输入法。

```powershell
.\tsf-probe.exe fixture-direct
```

当输出 `insert_at_caret=1`、`once_after_replay=1`、`moved_field_preserved=1`、`readonly_preserved=1` 和 `clipboard_unchanged=1`，且 `keyboard_profile_unchanged=1` 时，本次对照通过。这个测试由自建窗口主动加载组件。

## 在真实 WeLink、记事本或浏览器里验证

使用允许临时注册原生组件的 64 位 Windows 测试机。本原型注册简体中文语音服务。请使用 64 位目标应用，先切到平常使用的中文输入法，再开始测试。

1. 在管理员 PowerShell 进入解压目录，运行 `.\desktop-trial.ps1 -Action Install`。它将两个测试文件放入 `Program Files\EchoBuddy TSF Probe`，注册专用 COM 类和初始禁用的语音服务。
2. 回到日常账号的**普通 PowerShell**，在解压目录运行 `.\tsf-probe.exe enable`。只有 Windows 明确报告这个组件属于语音服务时，原型才申请在当前桌面会话启用。看到 `enable_probe_for_session 0x00000000` 后继续。
3. 打开测试应用，用空白草稿输入“左右”，把光标放在两个字中间。验证 Chrome 时可以打开包内的 `browser-test.html`，两个框都已填好“左右”。在任务管理器的“详细信息”页找到拥有目标窗口的进程 ID，Chrome 请选浏览器主进程。
4. 在普通 PowerShell 运行 `.\tsf-probe.exe send 12345`，把示例数字换成进程 ID。在五秒内点回刚才的光标。工具只向指定应用的前台输入位置发起一次请求。
5. 检查草稿是否变成“左【EchoBuddy TSF 测试】右”，并核对 `edit_callbacks=1`、`insert=0x00000000`、`keyboard_profile_unchanged=1`、`clipboard_sequence_unchanged=1`。请保留这一行和你实际看到的结果。测试过程中无需发送草稿。
6. 普通 PowerShell 运行 `.\tsf-probe.exe disable`，关闭测试用的应用，再在管理员 PowerShell 运行 `.\desktop-trial.ps1 -Action Remove`。如果服务已注销、只剩被占用的 DLL，可以在同一管理员终端运行 `.\desktop-trial.ps1 -Action RemoveAtRestart`，让 Windows 在下次正常重启时移除它和空目录。这个命令只登记清理任务。

| 输出 | 该次结果 |
|---|---|
| `selected_app_is_not_focused` | 当前输入位置与指定进程不匹配，请检查进程 ID 和草稿焦点。 |
| `registered_speech_profile_not_confirmed` | Windows 没有确认该语音配置，工具停止启用。 |
| `speech_service_receiver_absent` | 在目标输入线程找不到原型组件。这个结果可以用来定位系统加载问题。 |
| `service_received=1`，`insert` 不是 `0x00000000` | 组件收到了请求。记录 `request`、`session` 和 `insert` 供区分编辑权限与实际写入结果。 |

## 从仓库复测

在仓库根目录运行。可选的 Chromium 测试需要项目版本对应的 Electron C++ 头文件，位置为 `%USERPROFILE%\.electron-gyp\<Electron 版本>`。

```powershell
.\native\windows-tsf-probe\build.cmd chromium
.\dist-native\tsf-probe\tsf-probe.exe fixture-direct
node native/windows-tsf-probe/chromium-fixture.cjs --direct
```

Chromium 测试在专用本地页面分别验证普通输入框和富文本框，通过回读最终文字判断写入次数。省略 `--direct` 后，测试只接受 Windows 自行加载的组件。两种结果要分别记录。仅构建原生原型时可运行 `.\native\windows-tsf-probe\build.cmd`。
