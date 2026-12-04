#pragma once

#include <windows.h>
#include <msctf.h>
#include <wrl/client.h>
#include <string>

using Microsoft::WRL::ComPtr;

inline constexpr CLSID serviceId{0x3bd4a540, 0x8095, 0x42e4, {0xa6, 0x07, 0x84, 0x63, 0x97, 0x1a, 0x41, 0xb2}};
inline constexpr GUID profileId{0x69a01fe0, 0xb09c, 0x467b, {0xaa, 0x53, 0x51, 0x33, 0x3e, 0xe6, 0xab, 0xb1}};
inline constexpr wchar_t sample[] = L"【EchoBuddy TSF 测试】";
inline constexpr UINT trialMessage = WM_APP + 29;

inline std::wstring guidText(REFGUID id) {
    wchar_t buffer[40]{};
    StringFromGUID2(id, buffer, ARRAYSIZE(buffer));
    return buffer;
}

// Bind each one-shot trial to the keyboard focus and its top-level window.
inline std::wstring targetKey(HWND focus) {
    DWORD pid = 0;
    DWORD tid = GetWindowThreadProcessId(focus, &pid);
    HWND root = GetAncestor(focus, GA_ROOT);
    if (!tid || !root) return {};
    return std::to_wstring(pid) + L"." + std::to_wstring(tid) + L"."
        + std::to_wstring(reinterpret_cast<UINT_PTR>(root)) + L"."
        + std::to_wstring(reinterpret_cast<UINT_PTR>(focus)) + L".";
}

inline std::wstring receiverClass(DWORD thread) {
    return L"EchoBuddy.TsfProbe.Receiver." + std::to_wstring(thread);
}

inline std::wstring requestId(HWND focus, DWORD first, DWORD second) {
    return targetKey(focus) + std::to_wstring(first) + L"." + std::to_wstring(second);
}

struct Result {
    LONG armed, seen, editEntered, keyboardUnchanged;
    HRESULT requestHr, sessionHr, insertHr;
};

// One short-lived receipt per explicit command. It contains no user text.
struct Receipt {
    HANDLE mapping{};
    Result* data{};
    ~Receipt() {
        if (data) UnmapViewOfFile(data);
        if (mapping) CloseHandle(mapping);
    }
    bool attach(const std::wstring& id, bool create) {
        auto name = L"Local\\EchoBuddy.TsfProbe." + id;
        if (create) {
            mapping = CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE, 0, sizeof(Result), name.c_str());
            if (!mapping || GetLastError() == ERROR_ALREADY_EXISTS) return false;
        } else mapping = OpenFileMappingW(FILE_MAP_WRITE, FALSE, name.c_str());
        if (!mapping) return false;
        data = static_cast<Result*>(MapViewOfFile(mapping, FILE_MAP_WRITE, 0, 0, sizeof(Result)));
        if (data && create) *data = {1, 0, 0, 0, E_PENDING, E_PENDING, E_PENDING};
        return data != nullptr;
    }
};
