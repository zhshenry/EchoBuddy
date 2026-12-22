#pragma once

#include <Windows.h>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <string>
#include <thread>

inline constexpr ULONG_PTR shortcutCaptureTag = 0x45425343;

namespace shortcut_capture {

inline std::string keyName(DWORD vk) {
    if (vk >= 'A' && vk <= 'Z') return std::string(1, static_cast<char>(vk));
    if (vk >= '0' && vk <= '9') return std::string(1, static_cast<char>(vk));
    if (vk >= VK_F1 && vk <= VK_F12) return "F" + std::to_string(vk - VK_F1 + 1);
    if (vk == VK_SPACE) return "Space";
    return {};
}

inline void suppressMenuActivation() {
    INPUT inputs[2]{};
    inputs[0].type = INPUT_KEYBOARD;
    inputs[0].ki.wVk = 0xFF;
    inputs[0].ki.dwExtraInfo = shortcutCaptureTag;
    inputs[1].type = INPUT_KEYBOARD;
    inputs[1].ki.wVk = 0xFF;
    inputs[1].ki.dwFlags = KEYEVENTF_KEYUP;
    inputs[1].ki.dwExtraInfo = shortcutCaptureTag;
    SendInput(2, inputs, sizeof(INPUT));
}

class Session {
public:
    int run(DWORD appPid, HWND target) {
        if (!appPid || !target || !IsWindow(target)) {
            std::cout << "unavailable" << std::endl;
            return 0;
        }
        DWORD ownerPid = 0;
        GetWindowThreadProcessId(target, &ownerPid);
        if (ownerPid != appPid) {
            std::cout << "unavailable" << std::endl;
            return 0;
        }

        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        MSG message{};
        PeekMessageW(&message, nullptr, 0, 0, PM_NOREMOVE);

        target_ = target;
        threadId_ = GetCurrentThreadId();
        active_ = this;

        const HINSTANCE module = GetModuleHandleW(nullptr);
        const HHOOK keyboard = SetWindowsHookExW(WH_KEYBOARD_LL, keyboardEvent, module, 0);
        if (!keyboard) {
            active_ = nullptr;
            std::cout << "unavailable" << std::endl;
            return 0;
        }
        for (auto& modifier : modifiers_) {
            modifier.down = (GetAsyncKeyState(modifier.key) & 0x8000) != 0;
        }
        const HWINEVENTHOOK foreground = SetWinEventHook(
            EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, nullptr,
            foregroundEvent, 0, 0, WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS);

        if (GetForegroundWindow() != target_) {
            if (foreground) UnhookWinEvent(foreground);
            UnhookWindowsHookEx(keyboard);
            active_ = nullptr;
            std::cout << "cancelled" << std::endl;
            return 0;
        }

        const UINT_PTR timeoutTimer = SetTimer(nullptr, 0, 60000, nullptr);
        const DWORD hookThread = threadId_;
        std::thread([hookThread]() {
            std::string line;
            while (std::getline(std::cin, line)) {
                if (line == "stop") break;
            }
            PostThreadMessageW(hookThread, WM_QUIT, 0, 0);
        }).detach();

        std::cout << "ready" << std::endl;
        while (GetMessageW(&message, nullptr, 0, 0) > 0) {
            if (message.message == WM_TIMER) {
                PostQuitMessage(0);
                break;
            }
            DispatchMessageW(&message);
        }

        if (timeoutTimer) KillTimer(nullptr, timeoutTimer);
        if (foreground) UnhookWinEvent(foreground);
        UnhookWindowsHookEx(keyboard);
        active_ = nullptr;

        std::cout << (result_.empty() ? "cancelled" : result_) << std::endl;
        std::fflush(stdout);
        std::_Exit(0);
    }

private:
    bool handleKeyDown(DWORD vk) {
        if (GetForegroundWindow() != target_) {
            result_ = "cancelled";
            PostThreadMessageW(threadId_, WM_QUIT, 0, 0);
            return false;
        }

        bool ctrl = false, alt = false, shift = false, win = false;
        for (const auto& modifier : modifiers_) {
            if (!modifier.down) continue;
            if (modifier.mask == MOD_CONTROL) ctrl = true;
            else if (modifier.mask == MOD_ALT) alt = true;
            else if (modifier.mask == MOD_SHIFT) shift = true;
            else if (modifier.mask == MOD_WIN) win = true;
        }

        if (vk == VK_ESCAPE) {
            if (!ctrl && !alt && !shift && !win) {
                captured_ = true;
                capturedVk_ = vk;
                result_ = "key Escape";
                PostThreadMessageW(threadId_, WM_QUIT, 0, 0);
                return true;
            }
            if (ctrl && shift && !alt && !win) {
                captured_ = true;
                capturedVk_ = vk;
                result_ = "key Ctrl+Shift+Esc";
                PostThreadMessageW(threadId_, WM_QUIT, 0, 0);
                return true;
            }
            return false;
        }

        const std::string key = keyName(vk);
        if (key.empty()) return false;
        const bool isFunctionKey = vk >= VK_F1 && vk <= VK_F12;
        if (!ctrl && !alt && !shift && !win && !isFunctionKey) return false;

        std::string combo;
        if (ctrl) combo += "Ctrl+";
        if (alt) combo += "Alt+";
        if (shift) combo += "Shift+";
        if (win) combo += "Win+";
        combo += key;

        if (win || alt) suppressMenuActivation();
        captured_ = true;
        capturedVk_ = vk;
        result_ = "key " + combo;
        PostThreadMessageW(threadId_, WM_QUIT, 0, 0);
        return true;
    }

    static LRESULT CALLBACK keyboardEvent(int code, WPARAM event, LPARAM data) {
        Session* self = active_;
        if (code == HC_ACTION && self) {
            const auto* info = reinterpret_cast<const KBDLLHOOKSTRUCT*>(data);
            if ((info->flags & LLKHF_INJECTED) && info->dwExtraInfo == shortcutCaptureTag) {
                return CallNextHookEx(nullptr, code, event, data);
            }
            const bool down = event == WM_KEYDOWN || event == WM_SYSKEYDOWN;
            const bool up = event == WM_KEYUP || event == WM_SYSKEYUP;
            if (down || up) {
                DWORD vk = info->vkCode;
                if (vk == VK_CONTROL) vk = VK_LCONTROL;
                else if (vk == VK_MENU) vk = VK_LMENU;
                else if (vk == VK_SHIFT) vk = VK_LSHIFT;

                for (auto& modifier : self->modifiers_) {
                    if (modifier.key == vk) {
                        modifier.down = down;
                        return CallNextHookEx(nullptr, code, event, data);
                    }
                }

                if (self->captured_) {
                    if (down && vk == self->capturedVk_) return 1;
                    return CallNextHookEx(nullptr, code, event, data);
                }

                if (down && self->handleKeyDown(vk)) return 1;
            }
        }
        return CallNextHookEx(nullptr, code, event, data);
    }

    static void CALLBACK foregroundEvent(HWINEVENTHOOK, DWORD, HWND window, LONG, LONG, DWORD, DWORD) {
        Session* self = active_;
        if (self && !self->captured_ && window != self->target_) {
            self->result_ = "cancelled";
            PostThreadMessageW(self->threadId_, WM_QUIT, 0, 0);
        }
    }

    struct Modifier { DWORD key; UINT mask; bool down; };
    Modifier modifiers_[8] = {
        {VK_LCONTROL, MOD_CONTROL, false}, {VK_RCONTROL, MOD_CONTROL, false},
        {VK_LMENU, MOD_ALT, false}, {VK_RMENU, MOD_ALT, false},
        {VK_LSHIFT, MOD_SHIFT, false}, {VK_RSHIFT, MOD_SHIFT, false},
        {VK_LWIN, MOD_WIN, false}, {VK_RWIN, MOD_WIN, false},
    };
    inline static thread_local Session* active_ = nullptr;
    HWND target_ = nullptr;
    DWORD threadId_ = 0;
    bool captured_ = false;
    DWORD capturedVk_ = 0;
    std::string result_;
};

inline int run(DWORD appPid, const char* hwndHex) {
    if (!hwndHex || !*hwndHex) {
        std::cout << "unavailable" << std::endl;
        return 0;
    }
    char* end = nullptr;
    const auto handle = std::strtoull(hwndHex, &end, 16);
    if (!handle || !end || *end) {
        std::cout << "unavailable" << std::endl;
        return 0;
    }
    Session session;
    return session.run(appPid, reinterpret_cast<HWND>(static_cast<UINT_PTR>(handle)));
}

} // namespace shortcut_capture
