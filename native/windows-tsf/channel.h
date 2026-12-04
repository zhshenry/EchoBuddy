#pragma once
#include <windows.h>
#include <objbase.h>
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

namespace speech {
inline constexpr CLSID serviceId{0xd49ea415,0xebd5,0x47ba,{0xae,0x3a,0xae,0x59,0xd7,0x3f,0xca,0x46}};
inline constexpr GUID profileId{0x88a640cb,0xf600,0x45dc,{0x86,0xb8,0x26,0xd9,0xb9,0x0f,0x27,0xcb}};
inline constexpr UINT wake = WM_APP + 173;
inline constexpr DWORD maxChars = 32768;
enum class Operation : DWORD { capture = 1, write, observe, selection, replace };
enum class Reply : DWORD { unsupported, captured, written, moved, uncertain, observed, waiting, selected };
struct Request {
    GUID ticket;
    ULONGLONG focus, root, deadline;
    Operation operation;
    DWORD chars;
};

inline std::wstring guid(REFGUID value) {
    wchar_t text[40]{};
    StringFromGUID2(value, text, ARRAYSIZE(text));
    return text;
}
inline std::wstring receiverClass(DWORD thread) {
    return L"EchoBuddy.Speech.v1." + std::to_wstring(thread);
}
inline std::wstring pipeName(WPARAM first, LPARAM second) {
    return L"\\\\.\\pipe\\EchoBuddy.Speech.v1." + std::to_wstring(first) + L"." + std::to_wstring(static_cast<UINT_PTR>(second));
}

struct Handle {
    HANDLE value;
    explicit Handle(HANDLE h) : value(h) {}
    Handle(const Handle&) = delete;
    ~Handle() { if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value); }
    bool valid() const { return value && value != INVALID_HANDLE_VALUE; }
};

inline bool finishIo(HANDLE file, OVERLAPPED& op, ULONGLONG deadline, DWORD& count) {
    ULONGLONG now = GetTickCount64();
    if (now < deadline && WaitForSingleObject(op.hEvent, static_cast<DWORD>(deadline - now)) == WAIT_OBJECT_0)
        return GetOverlappedResult(file, &op, &count, FALSE) != FALSE;
    CancelIoEx(file, &op);
    GetOverlappedResult(file, &op, &count, TRUE); // The OVERLAPPED and its buffer must outlive cancellation.
    return false;
}

inline bool transfer(HANDLE file, bool send, void* buffer, DWORD size, DWORD& count, ULONGLONG deadline) {
    Handle event(CreateEventW(nullptr, TRUE, FALSE, nullptr));
    if (!event.valid() || GetTickCount64() >= deadline) return false;
    OVERLAPPED op{};
    op.hEvent = event.value;
    BOOL done = send ? WriteFile(file, buffer, size, &count, &op) : ReadFile(file, buffer, size, &count, &op);
    return done || (GetLastError() == ERROR_IO_PENDING && finishIo(file, op, deadline, count));
}

// Only the thread that owns the original foreground focus may receive a transcript.
inline Reply ask(HWND root, HWND focus, REFGUID ticket, Operation operation, const std::wstring& text = {}, std::wstring* observation = nullptr) {
    DWORD pid{};
    DWORD thread = GetWindowThreadProcessId(focus, &pid);
    if (!thread || GetForegroundWindow() != root || GetAncestor(focus, GA_ROOT) != root) return Reply::moved;
    if (text.size() > maxChars) return Reply::unsupported;
    HWND receiver = FindWindowExW(HWND_MESSAGE, nullptr, receiverClass(thread).c_str(), nullptr);
    DWORD receiverPid{};
    if (!receiver || GetWindowThreadProcessId(receiver, &receiverPid) != thread || receiverPid != pid) return Reply::unsupported;
    GUID nonce{};
    if (FAILED(CoCreateGuid(&nonce))) return Reply::unsupported;
    static_assert(sizeof(WPARAM) == 8 && sizeof(LPARAM) == 8);
    WPARAM first; LPARAM second;
    memcpy(&first, &nonce, sizeof(first)); memcpy(&second, reinterpret_cast<const BYTE*>(&nonce)+8, sizeof(second));
    Handle pipe(CreateNamedPipeW(pipeName(first, second).c_str(),
        PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE | FILE_FLAG_OVERLAPPED,
        PIPE_TYPE_MESSAGE | PIPE_READMODE_MESSAGE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
        1, sizeof(Request) + maxChars * sizeof(wchar_t), sizeof(Reply) + maxChars * sizeof(wchar_t), 0, nullptr));
    Handle event(CreateEventW(nullptr, TRUE, FALSE, nullptr));
    if (!pipe.valid() || !event.valid()) return Reply::unsupported;
    ULONGLONG deadline = GetTickCount64() + 500;
    OVERLAPPED connect{}; connect.hEvent = event.value;
    BOOL connected = ConnectNamedPipe(pipe.value, &connect);
    DWORD err = connected ? ERROR_SUCCESS : GetLastError();
    if (err != ERROR_SUCCESS && err != ERROR_IO_PENDING && err != ERROR_PIPE_CONNECTED) return Reply::unsupported;
    BOOL notified = PostMessageW(receiver, wake, first, second);
    DWORD count{};
    if (err == ERROR_IO_PENDING && !finishIo(pipe.value, connect, notified ? deadline : 0, count)) return Reply::unsupported;
    ULONG peer{};
    if (!notified || !GetNamedPipeClientProcessId(pipe.value, &peer) || peer != pid) return Reply::unsupported;
    if (GetForegroundWindow() != root) return Reply::moved;
    Request request{ticket, reinterpret_cast<UINT_PTR>(focus), reinterpret_cast<UINT_PTR>(root), deadline, operation,
        static_cast<DWORD>(text.size())};
    std::vector<BYTE> frame(sizeof(request) + text.size() * sizeof(wchar_t));
    memcpy(frame.data(), &request, sizeof(request));
    if (!text.empty()) memcpy(frame.data()+sizeof(request), text.data(), text.size()*sizeof(wchar_t));
    const Reply unknown = operation == Operation::write || operation == Operation::replace ? Reply::uncertain : Reply::unsupported;
    if (!transfer(pipe.value, true, frame.data(), static_cast<DWORD>(frame.size()), count, deadline) || count != frame.size()) return unknown;
    std::vector<BYTE> answer(sizeof(Reply) + (observation ? maxChars * sizeof(wchar_t) : 0));
    if (!transfer(pipe.value, false, answer.data(), static_cast<DWORD>(answer.size()), count, deadline) || count < sizeof(Reply)) return unknown;
    Reply reply{}; memcpy(&reply, answer.data(), sizeof(reply));
    if (observation && ((operation == Operation::observe && reply == Reply::observed) ||
        (operation == Operation::selection && reply == Reply::selected)) && (count - sizeof(Reply)) % sizeof(wchar_t) == 0) {
        observation->assign(reinterpret_cast<const wchar_t*>(answer.data() + sizeof(Reply)), (count - sizeof(Reply)) / sizeof(wchar_t));
        return reply;
    }
    if (count != sizeof(Reply)) return unknown;
    if (reply == Reply::unsupported || reply == Reply::moved ||
        (operation == Operation::capture && reply == Reply::captured) ||
        ((operation == Operation::write || operation == Operation::replace) && (reply == Reply::written || reply == Reply::uncertain)) ||
        (operation == Operation::observe && reply == Reply::waiting)) return reply;
    return unknown;
}
}
