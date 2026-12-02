<h1 align="center"><img src="./assets/echobuddy-logo.png" alt="EchoBuddy" width="236"></h1>

<p align="center">Offline voice typing for Windows</p>

<p align="center">
  <a href="./README.md">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <a href="https://github.com/zhshenry/EchoBuddy/releases"><strong>Download the Windows x64 installer from GitHub Releases</strong></a>
</p>

## Features

- **Type at your cursor.** Choose to insert text in batches while you speak or all at once when you stop. If you move the cursor or switch input fields, the remaining text stays in the transcript bubble for you to insert or copy.
- **Dictate offline.** EchoBuddy transcribes microphone audio on your device, so dictation works without an internet connection.
- **See words as you speak.** In dictation mode, click the speech bubble to show the live transcript.
- **Record meetings.** Switch to Meeting Recording in the floating bar settings to capture the microphone, computer audio, or both. WAV files stay on your device. Open More Settings → Meeting Records to read the offline transcript with speaker labels and click a timestamp to jump to the audio.
- **Make the floating bar yours.** Drag the avatar or waveform to move the bar. It can collapse at the left, right, or top edge of the screen, where you can still start or stop recording. Adjust edge docking, the avatar, colors, or the shortcut in Settings.
- **Update from the app.** EchoBuddy checks for updates in the background. You can also check in Settings and choose when to restart and install a downloaded update.

## Install and get started

1. Open the release page above. Under **Assets**, download `EchoBuddy-Setup-<version>-x64.exe` and run the installer. Starting with v0.3.0, approve the Windows administrator prompt during installation or upgrade to register the Windows text service. Daily dictation runs with ordinary user permissions.
2. Open EchoBuddy and place the cursor where you want the text. Click the microphone on the floating bar or press the default shortcut, `Ctrl+Alt+M`.
3. Click the button or press the same shortcut again to stop dictating.

In whole-sentence mode, EchoBuddy first tries the Windows Text Services Framework (TSF) to insert the transcript at the caret captured when recording began. You can keep using your usual input method. If the editor cannot use TSF, EchoBuddy tries its existing insertion methods. If the caret moved or delivery could not be confirmed, you can review the transcript in the bubble.
