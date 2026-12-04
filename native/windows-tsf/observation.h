#pragma once
#include <msctf.h>
#include <array>
#include <string>

namespace speech {
inline constexpr size_t observationChars = 4096;
inline constexpr ULONGLONG observationLifetime = 90000;

// The clone covers only this insertion and its in-place edits. Never request document text or IGNOREEND.
inline bool readObservation(TfEditCookie cookie, ITfRange* range, ITfRange* caret, std::wstring& text) {
    if (!range || !caret) return false;
    LONG start{}, end{};
    if (caret->CompareStart(cookie, range, TF_ANCHOR_START, &start) != S_OK || start < 0 ||
        caret->CompareEnd(cookie, range, TF_ANCHOR_END, &end) != S_OK || end > 0) return false;
    std::array<wchar_t, observationChars + 1> buffer{};
    ULONG count{};
    if (range->GetText(cookie, 0, buffer.data(), static_cast<ULONG>(buffer.size()), &count) != S_OK || count > observationChars) return false;
    text.assign(buffer.data(), count);
    return true;
}
}
