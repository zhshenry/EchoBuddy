#pragma once
#include <windows.h>
#include <shlobj.h>
#include <string>

// Migrate a v0.1/v0.2 per-user installation only in its user's unelevated process.
// The machine installer must never execute an uninstaller selected by HKCU.
inline bool ordinaryUserToken() {
    HANDLE token{};
    TOKEN_ELEVATION elevation{}; DWORD bytes{};
    if (!OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&token)) return false;
    BOOL known = GetTokenInformation(token,TokenElevation,&elevation,sizeof(elevation),&bytes);
    CloseHandle(token);
    return known && !elevation.TokenIsElevated;
}

inline std::wstring previousUserUninstaller() {
    if (!ordinaryUserToken()) return {};
    constexpr wchar_t key[] = L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\d35cd355-d5df-5c36-8df5-a7f09a0c61f5";
    wchar_t version[80]{}, registered[32768]{};
    DWORD bytes = sizeof(version);
    if (RegGetValueW(HKEY_CURRENT_USER,key,L"DisplayVersion",RRF_RT_REG_SZ,nullptr,version,&bytes) != ERROR_SUCCESS ||
        (wcsncmp(version,L"0.1.",4) && wcsncmp(version,L"0.2.",4))) return {};
    bytes = sizeof(registered);
    if (RegGetValueW(HKEY_CURRENT_USER,key,L"UninstallString",RRF_RT_REG_SZ,nullptr,registered,&bytes) != ERROR_SUCCESS || registered[0] != L'"') return {};
    auto end = wcschr(registered+1,L'"');
    if (!end) return {};
    std::wstring path(registered+1,static_cast<size_t>(end-registered-1));
    auto split = path.find_last_of(L'\\');
    if (split == std::wstring::npos || _wcsicmp(path.c_str()+split+1,L"Uninstall EchoBuddy.exe") != 0) return {};
    // An old per-user registry key can point at the directory just upgraded in place.
    const auto newMarker = path.substr(0, split) + L"\\resources\\speech-service.id";
    if (GetFileAttributesW(newMarker.c_str()) != INVALID_FILE_ATTRIBUTES) return {};
    return GetFileAttributesW(path.c_str()) == INVALID_FILE_ATTRIBUTES ? std::wstring() : path;
}

inline void retireUserInstall() {
    if (!ordinaryUserToken()) return;
    PWSTR programFiles{};
    if (FAILED(SHGetKnownFolderPath(FOLDERID_ProgramFilesX64, 0, nullptr, &programFiles))) return;
    const std::wstring app = std::wstring(programFiles) + L"\\EchoBuddy\\EchoBuddy.exe";
    CoTaskMemFree(programFiles);
    if (GetFileAttributesW(app.c_str()) == INVALID_FILE_ATTRIBUTES) return;
    STARTUPINFOW startup{sizeof(startup)}; PROCESS_INFORMATION process{};
    const auto previous = previousUserUninstaller();
    if (!previous.empty()) {
        auto folder = previous.substr(0, previous.find_last_of(L'\\'));
        std::wstring cmd = L"\"" + previous + L"\" /S /KEEP_APP_DATA /currentuser --updated _?=" + folder;
        if (CreateProcessW(previous.c_str(),cmd.data(),nullptr,nullptr,FALSE,0,nullptr,nullptr,&startup,&process)) {
            CloseHandle(process.hThread);
            WaitForSingleObject(process.hProcess, INFINITE);
            CloseHandle(process.hProcess);
        }
    }
    std::wstring restart = L"\"" + app + L"\" --after-user-migration";
    if (CreateProcessW(app.c_str(),restart.data(),nullptr,nullptr,FALSE,0,nullptr,nullptr,&startup,&process)) {
        CloseHandle(process.hThread);
        CloseHandle(process.hProcess);
    }
}
