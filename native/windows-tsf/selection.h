#pragma once
#include <msctf.h>
#include <array>
#include <string>

namespace speech {
inline constexpr size_t selectionChars = 8192;
inline constexpr ULONGLONG selectionLifetime = 600000;
inline bool selectionText(TfEditCookie cookie, ITfRange* range, std::wstring& text) {
    if (!range) return false;
    std::array<wchar_t, selectionChars + 1> buffer{};
    ULONG count{};
    if (range->GetText(cookie, 0, buffer.data(), static_cast<ULONG>(buffer.size()), &count) != S_OK || !count || count > selectionChars) return false;
    text.assign(buffer.data(), count);
    return text.find(L'\0') == std::wstring::npos && text.find(L'\ufffc') == std::wstring::npos;
}
inline bool originalSelection(TfEditCookie cookie, ITfRange* current, ITfRange* captured, const std::wstring& expected) {
    if (!current || !captured || expected.empty()) return false;
    LONG start{}, end{};
    if (current->CompareStart(cookie, captured, TF_ANCHOR_START, &start) != S_OK || start ||
        current->CompareEnd(cookie, captured, TF_ANCHOR_END, &end) != S_OK || end) return false;
    std::wstring text;
    return selectionText(cookie, captured, text) && text == expected;
}
}
