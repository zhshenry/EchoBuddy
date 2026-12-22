#include <Windows.h>
#include <UIAutomation.h>
#include <ole2.h>
#include <oleacc.h>
#include <wrl/client.h>

#include <algorithm>
#include <cstdlib>
#include <cstring>
#include <cwchar>
#include <iostream>
#include <optional>
#include <sstream>
#include <string>
#include <utility>
#include <vector>

#include "chat-target-watch.h"
#include "previous-install.h"
#include "shortcut-capture.h"
#include "../windows-tsf/registration.h"

using Microsoft::WRL::ComPtr;

enum class PasteMode { none, editable, chat, guarded, unverified };
enum class CaptureMode { automatic, manual, guarded };

struct Target {
    HWND foreground = nullptr;
    HWND focus = nullptr;
    HWND caret = nullptr;
    RECT caretRect{};
    DWORD process = 0;
    bool nativeEdit = false;
    PasteMode paste = PasteMode::none;
    bool excelCell = false;
    DWORD selectionStart = 0;
    DWORD selectionEnd = 0;
    ComPtr<IUIAutomationElement> element;
    ComPtr<IUIAutomationElement> focusedChild;
    ComPtr<IUIAutomationTextRange> selection;

    bool hasCaret() const { return nativeEdit || selection || caret; }
    bool usesClipboard() const { return paste != PasteMode::none; }
};

static CaptureMode writeCaptureMode(const Target* saved) {
    if (!saved) return CaptureMode::manual;
    return saved->paste == PasteMode::guarded ? CaptureMode::guarded : CaptureMode::automatic;
}

static GUITHREADINFO guiThread(DWORD thread) {
    GUITHREADINFO info{sizeof(info)};
    return GetGUIThreadInfo(thread, &info) ? info : GUITHREADINFO{};
}

static DWORD permittedTarget = 0; // Optional restriction for a cooperating test application.

static Target foregroundTarget(DWORD appPid, GUITHREADINFO& info) {
    Target target;
    target.foreground = GetForegroundWindow();
    const DWORD thread = GetWindowThreadProcessId(target.foreground, &target.process);
    if (!thread || !target.process || target.process == appPid || (permittedTarget && target.process != permittedTarget)) return {};
    info = guiThread(thread);
    target.focus = info.hwndFocus;
    if (target.focus && !IsWindowEnabled(target.focus)) return {};
    return target;
}

static bool isNativeEdit(HWND focus) {
    wchar_t name[64]{};
    return GetClassNameW(focus, name, ARRAYSIZE(name)) &&
        (_wcsicmp(name, L"Edit") == 0 || _wcsnicmp(name, L"RichEdit", 8) == 0);
}

static bool windowClassIs(HWND window, const wchar_t* expected) {
    wchar_t name[64]{};
    return GetClassNameW(window, name, ARRAYSIZE(name)) && _wcsicmp(name, expected) == 0;
}

static const char* overlayInputState(HWND window, DWORD appPid) {
    DWORD owner = 0;
    GetWindowThreadProcessId(window, &owner);
    if (owner != appPid || !IsWindowVisible(window) || !IsWindowEnabled(window) ||
        GetAncestor(window, GA_ROOT) != window || !windowClassIs(window, L"Chrome_WidgetWin_1")) return "unavailable";
    const HWND child = FindWindowExW(window, nullptr, L"Chrome_RenderWidgetHostHWND", nullptr);
    return child ? (IsWindowVisible(child) ? "ready" : "hidden") : "unavailable";
}

static bool captureNativeEdit(Target& target) {
    DWORD_PTR result = 0;
    if (!SendMessageTimeoutW(target.focus, EM_GETSEL,
        reinterpret_cast<WPARAM>(&target.selectionStart), reinterpret_cast<LPARAM>(&target.selectionEnd),
        SMTO_ABORTIFHUNG | SMTO_BLOCK, 250, &result)) return false;
    target.nativeEdit = true;
    return true;
}

enum class InputApplication { standard, chat, excel };

static InputApplication classifyApplication(DWORD pid) {
    const HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!process) return InputApplication::standard;
    wchar_t path[MAX_PATH]{};
    DWORD size = ARRAYSIZE(path);
    const bool found = QueryFullProcessImageNameW(process, 0, path, &size) != FALSE;
    CloseHandle(process);
    if (!found) return InputApplication::standard;
    const wchar_t* name = wcsrchr(path, L'\\');
    name = name ? name + 1 : path;
    if (_wcsicmp(name, L"EXCEL.EXE") == 0) return InputApplication::excel;
    if (_wcsicmp(name, L"Weixin.exe") == 0 || _wcsicmp(name, L"WeChat.exe") == 0 || _wcsicmp(name, L"QQ.exe") == 0)
        return InputApplication::chat;
    return InputApplication::standard;
}

static ComPtr<IUIAutomationTextRange> selectionOf(IUIAutomationElement* element, bool requireActive = false) {
    ComPtr<IUIAutomationTextPattern> text;
    ComPtr<IUIAutomationTextRangeArray> selections;
    ComPtr<IUIAutomationTextRange> range;
    int count = 0;
    if (SUCCEEDED(element->GetCurrentPatternAs(UIA_TextPatternId, IID_PPV_ARGS(&text))) && text &&
        SUCCEEDED(text->GetSelection(&selections)) && selections &&
        SUCCEEDED(selections->get_Length(&count))) {
        if (count > 1) return nullptr;
        if (count == 1 && SUCCEEDED(selections->GetElement(0, &range))) {
            BOOL focused = FALSE;
            if (!requireActive || (SUCCEEDED(element->get_CurrentHasKeyboardFocus(&focused)) && focused)) return range;
        }
    }
    ComPtr<IUIAutomationTextPattern2> extended;
    ComPtr<IUIAutomationTextRange> caret;
    BOOL active = FALSE;
    if (SUCCEEDED(element->GetCurrentPatternAs(UIA_TextPattern2Id, IID_PPV_ARGS(&extended))) && extended &&
        SUCCEEDED(extended->GetCaretRange(&active, &caret)) && active && caret) return range ? range : caret;
    return nullptr;
}

enum class Editability { unknown, readOnly, writable };

static Editability textRangeEditability(IUIAutomationTextRange* range) {
    if (!range) return Editability::unknown;
    VARIANT readOnly;
    VariantInit(&readOnly);
    const bool known = SUCCEEDED(range->GetAttributeValue(UIA_IsReadOnlyAttributeId, &readOnly)) && readOnly.vt == VT_BOOL;
    const bool writable = known && readOnly.boolVal == VARIANT_FALSE;
    VariantClear(&readOnly);
    if (!known) return Editability::unknown;
    return writable ? Editability::writable : Editability::readOnly;
}

static Editability editability(IUIAutomationElement* element, IUIAutomationTextRange* range, bool chat, bool manual = false) {
    const auto rangeEditability = textRangeEditability(range);
    if (rangeEditability != Editability::unknown) return rangeEditability;
    ComPtr<IUIAutomationValuePattern> value;
    BOOL readOnly = TRUE;
    CONTROLTYPEID kind = 0;
    // Rich text editors can expose the active input as a Document control.
    if (SUCCEEDED(element->get_CurrentControlType(&kind)) &&
        (kind == UIA_EditControlTypeId || kind == UIA_DocumentControlTypeId) &&
        SUCCEEDED(element->GetCurrentPatternAs(UIA_ValuePatternId, IID_PPV_ARGS(&value))) && value &&
        SUCCEEDED(value->get_CurrentIsReadOnly(&readOnly))) {
        if (readOnly) return Editability::readOnly;
        BOOL focused = FALSE;
        if (kind == UIA_EditControlTypeId || (range && SUCCEEDED(element->get_CurrentHasKeyboardFocus(&focused)) && focused))
            return Editability::writable;
    }
    if (chat || manual) {
        ComPtr<IUIAutomationLegacyIAccessiblePattern> legacy;
        DWORD state = 0, role = 0;
        if (SUCCEEDED(element->GetCurrentPatternAs(UIA_LegacyIAccessiblePatternId, IID_PPV_ARGS(&legacy))) && legacy &&
            SUCCEEDED(legacy->get_CurrentState(&state))) {
            if (state & (STATE_SYSTEM_READONLY | STATE_SYSTEM_PROTECTED)) return Editability::readOnly;
            if (chat && (state & STATE_SYSTEM_FOCUSED) && (state & STATE_SYSTEM_FOCUSABLE) &&
                SUCCEEDED(legacy->get_CurrentRole(&role)) && role == ROLE_SYSTEM_TEXT) return Editability::writable;
        }
    }
    return Editability::unknown;
}

static bool enabledTextTarget(IUIAutomationElement* element) {
    BOOL enabled = FALSE, password = TRUE;
    return SUCCEEDED(element->get_CurrentIsEnabled(&enabled)) && enabled &&
        SUCCEEDED(element->get_CurrentIsPassword(&password)) && !password;
}

static bool belongsToWindow(IUIAutomationElement* element, const Target& target) {
    UIA_HWND window = nullptr;
    if (FAILED(element->get_CurrentNativeWindowHandle(&window))) return false;
    if (window) return GetAncestor(static_cast<HWND>(window), GA_ROOT) == target.foreground;
    int process = 0;
    return SUCCEEDED(element->get_CurrentProcessId(&process)) && static_cast<DWORD>(process) == target.process;
}

static Editability findParentEditor(IUIAutomation* automation, Target& target) {
    ComPtr<IUIAutomationTreeWalker> tree;
    if (!belongsToWindow(target.element.Get(), target) || FAILED(automation->get_RawViewWalker(&tree)) || !tree)
        return Editability::unknown;
    auto child = target.element;
    const ULONGLONG deadline = GetTickCount64() + 150;
    for (int depth = 0; depth < 4 && GetTickCount64() < deadline; ++depth) {
        ComPtr<IUIAutomationElement> parent;
        if (FAILED(tree->GetParentElement(child.Get(), &parent)) || !parent || !belongsToWindow(parent.Get(), target)) break;
        if (!enabledTextTarget(parent.Get())) return Editability::readOnly;
        auto selection = selectionOf(parent.Get(), true);
        const auto editable = editability(parent.Get(), selection.Get(), false);
        if (editable == Editability::readOnly) return editable;
        if (selection && editable == Editability::writable) {
            target.focusedChild = std::move(target.element);
            target.element = std::move(parent);
            target.selection = std::move(selection);
            return editable;
        }
        child = std::move(parent);
    }
    return Editability::unknown;
}

static bool captureWindowCaret(Target& target, const GUITHREADINFO& info) {
    if (!info.hwndCaret || (info.hwndCaret != target.focus && !IsChild(target.focus, info.hwndCaret)) ||
        info.rcCaret.bottom <= info.rcCaret.top) return false;
    target.caret = info.hwndCaret;
    target.caretRect = info.rcCaret;
    return true;
}

static bool captureGuardedEditor(IUIAutomation* automation, Target& target, const GUITHREADINFO& info) {
    auto* element = target.element.Get();
    if (!element) return captureWindowCaret(target, info);

    BOOL focused = FALSE;
    CONTROLTYPEID kind = 0;
    if (!belongsToWindow(element, target) || FAILED(element->get_CurrentHasKeyboardFocus(&focused)) || !focused ||
        FAILED(element->get_CurrentControlType(&kind))) return false;
    const bool custom = kind == UIA_CustomControlTypeId || kind == UIA_PaneControlTypeId || kind == UIA_GroupControlTypeId;
    if (!custom && kind != UIA_EditControlTypeId && kind != UIA_DocumentControlTypeId) return false;
    if (editability(element, nullptr, false, true) == Editability::readOnly) return false;

    ComPtr<IUIAutomationValuePattern> value;
    BOOL readOnly = TRUE;
    const bool hasValue = SUCCEEDED(element->GetCurrentPatternAs(UIA_ValuePatternId, IID_PPV_ARGS(&value))) && value &&
        SUCCEEDED(value->get_CurrentIsReadOnly(&readOnly));
    if (hasValue && readOnly) return false;
    if (captureWindowCaret(target, info) || kind == UIA_EditControlTypeId || hasValue) return true;

    // Some editors expose document editability without exposing a caret or selection.
    if (kind == UIA_DocumentControlTypeId) {
        ComPtr<IUIAutomationTextPattern> text;
        ComPtr<IUIAutomationTextRange> document;
        return SUCCEEDED(element->GetCurrentPatternAs(UIA_TextPatternId, IID_PPV_ARGS(&text))) && text &&
            SUCCEEDED(text->get_DocumentRange(&document)) && textRangeEditability(document.Get()) == Editability::writable;
    }

    // A custom keyboard target must be distinguishable from the hosting window.
    BOOL focusable = FALSE, same = TRUE;
    ComPtr<IUIAutomationElement> host;
    return custom && SUCCEEDED(element->get_CurrentIsKeyboardFocusable(&focusable)) && focusable &&
        SUCCEEDED(automation->ElementFromHandle(target.focus, &host)) && host &&
        SUCCEEDED(automation->CompareElements(element, host.Get(), &same)) && !same;
}

static bool isSelectedExcelCell(IUIAutomationElement* element) {
    CONTROLTYPEID kind = 0;
    BOOL selected = FALSE;
    ComPtr<IUIAutomationSelectionItemPattern> item;
    return SUCCEEDED(element->get_CurrentControlType(&kind)) && kind == UIA_DataItemControlTypeId &&
        SUCCEEDED(element->GetCurrentPatternAs(UIA_SelectionItemPatternId, IID_PPV_ARGS(&item))) && item &&
        SUCCEEDED(item->get_CurrentIsSelected(&selected)) && selected;
}

static bool sameFocus(const Target& first, const Target& second) {
    return first.foreground && first.foreground == second.foreground &&
        first.process == second.process && first.focus == second.focus;
}

static Target capture(IUIAutomation* automation, DWORD appPid, CaptureMode mode = CaptureMode::automatic,
    ChatTargetWatch* watch = nullptr, DictationShortcut shortcut = {}) {
    GUITHREADINFO info{};
    Target target = foregroundTarget(appPid, info);
    if (!target.foreground) return {};
    const auto application = classifyApplication(target.process);
    const bool chat = application == InputApplication::chat;
    const bool excel = application == InputApplication::excel && windowClassIs(target.foreground, L"XLMAIN");
    if (chat && !target.focus) return {};
    if (chat) target.paste = PasteMode::chat;
    if (watch) watch->start(target.foreground, appPid, shortcut);
    if (target.focus && isNativeEdit(target.focus)) {
        if (GetWindowLongPtrW(target.focus, GWL_STYLE) & (ES_READONLY | ES_PASSWORD)) return {};
        if (captureNativeEdit(target)) return target;
    }
    if (excel && windowClassIs(target.focus, L"EXCEL6") && captureWindowCaret(target, info)) return target;
    DWORD focusProcess = 0;
    const bool ownsFocus = mode != CaptureMode::automatic && target.focus &&
        GetWindowThreadProcessId(target.focus, &focusProcess) && focusProcess == target.process &&
        GetAncestor(target.focus, GA_ROOT) == target.foreground;
    const bool allowUnverified = mode == CaptureMode::manual && ownsFocus;
    const bool allowGuarded = mode == CaptureMode::guarded && ownsFocus && !target.usesClipboard();
    if (!automation || FAILED(automation->GetFocusedElement(&target.element)) || !target.element) {
        target.element.Reset();
        if (allowUnverified) target.paste = PasteMode::unverified;
        else if (allowGuarded && captureGuardedEditor(automation, target, info)) target.paste = PasteMode::guarded;
        return target.usesClipboard() ? target : Target{};
    }
    if (!enabledTextTarget(target.element.Get())) return {};
    // Chromium may expose only an unfocused hosting pane on the first UIA query.
    // Resolve the initial focus once more, keeping the input watch and original HWNDs.
    if (watch && ownsFocus && windowClassIs(target.foreground, L"Chrome_WidgetWin_1")) {
        CONTROLTYPEID kind = 0;
        BOOL focused = TRUE;
        if (SUCCEEDED(target.element->get_CurrentControlType(&kind)) && kind == UIA_PaneControlTypeId &&
            SUCCEEDED(target.element->get_CurrentHasKeyboardFocus(&focused)) && !focused &&
            belongsToWindow(target.element.Get(), target)) {
            Sleep(80);
            if (!watch->unchanged() || !sameFocus(target, foregroundTarget(appPid, info)) ||
                FAILED(automation->GetFocusedElement(&target.element)) || !target.element ||
                !enabledTextTarget(target.element.Get()) || !belongsToWindow(target.element.Get(), target) ||
                FAILED(target.element->get_CurrentHasKeyboardFocus(&focused)) || !focused ||
                !sameFocus(target, foregroundTarget(appPid, info)) || !watch->unchanged()) return {};
        }
    }
    if (excel && windowClassIs(target.focus, L"EXCEL7") && isSelectedExcelCell(target.element.Get()) &&
        captureWindowCaret(target, info)) {
        target.excelCell = true;
        return target;
    }
    target.selection = selectionOf(target.element.Get());
    auto editable = editability(target.element.Get(), target.selection.Get(), chat, allowUnverified);
    if (editable == Editability::unknown && application == InputApplication::standard)
        editable = findParentEditor(automation, target);
    if (editable == Editability::readOnly) return {};
    if (editable == Editability::unknown) {
        target.selection.Reset();
        if (allowUnverified) target.paste = PasteMode::unverified;
        else if (allowGuarded && captureGuardedEditor(automation, target, info))
            target.paste = PasteMode::guarded;
        if (!target.usesClipboard()) return {};
    }
    if (application == InputApplication::standard && target.focus && editable == Editability::writable)
        target.paste = PasteMode::editable;
    if (target.usesClipboard() && editable == Editability::writable && !target.selection) captureWindowCaret(target, info);
    return target;
}

static bool sameElement(IUIAutomation* automation, IUIAutomationElement* first, IUIAutomationElement* second) {
    if (!first || !second) return first == second;
    BOOL same = FALSE;
    return automation && SUCCEEDED(automation->CompareElements(first, second, &same)) && same;
}

static bool sameEditor(IUIAutomation* automation, const Target& saved, const Target& current) {
    return sameFocus(saved, current) && sameElement(automation, saved.element.Get(), current.element.Get()) &&
        sameElement(automation, saved.focusedChild.Get(), current.focusedChild.Get());
}

static bool sameTarget(IUIAutomation* automation, const Target& saved, const Target& current, const ChatTargetWatch& watch) {
    if (saved.nativeEdit)
        return sameFocus(saved, current) && current.nativeEdit &&
            saved.selectionStart == current.selectionStart && saved.selectionEnd == current.selectionEnd;
    if (saved.paste == PasteMode::guarded) {
        if (!watch.editorUnchanged() || !current.usesClipboard() ||
            !(saved.element ? sameEditor(automation, saved, current) : sameFocus(saved, current))) return false;
        if (!saved.caret) return true;
        const auto info = guiThread(GetWindowThreadProcessId(current.foreground, nullptr));
        return saved.caret == info.hwndCaret && EqualRect(&saved.caretRect, &info.rcCaret);
    }
    if (!sameEditor(automation, saved, current)) return false;
    if (saved.caret) return saved.caret == current.caret && EqualRect(&saved.caretRect, &current.caretRect);
    if (!saved.selection) return saved.usesClipboard() && current.usesClipboard() && watch.unchanged();
    if (!current.selection) return false;
    int starts = 0, ends = 0;
    return SUCCEEDED(saved.selection->CompareEndpoints(TextPatternRangeEndpoint_Start, current.selection.Get(), TextPatternRangeEndpoint_Start, &starts)) &&
        SUCCEEDED(saved.selection->CompareEndpoints(TextPatternRangeEndpoint_End, current.selection.Get(), TextPatternRangeEndpoint_End, &ends)) &&
        starts == 0 && ends == 0;
}

static bool modifiersDown() {
    for (int key : {VK_CONTROL, VK_MENU, VK_SHIFT, VK_LWIN, VK_RWIN}) {
        if (GetAsyncKeyState(key) & 0x8000) return true;
    }
    return false;
}

static bool stillFocused(const Target& target) {
    DWORD pid = 0;
    const DWORD thread = GetWindowThreadProcessId(target.foreground, &pid);
    if (GetForegroundWindow() != target.foreground || !thread || pid != target.process || modifiersDown()) return false;
    const auto info = guiThread(thread);
    return info.hwndFocus == target.focus &&
        !(info.flags & (GUI_INMENUMODE | GUI_INMOVESIZE | GUI_POPUPMENUMODE | GUI_SYSTEMMENUMODE)) &&
        (!target.caret || (info.hwndCaret == target.caret && EqualRect(&target.caretRect, &info.rcCaret)));
}

static bool beginExcelCellEdit(Target& target) {
    if (!stillFocused(target)) return false;
    INPUT edit[2]{};
    edit[0].type = edit[1].type = INPUT_KEYBOARD;
    edit[0].ki.wVk = edit[1].ki.wVk = VK_F2;
    edit[1].ki.dwFlags = KEYEVENTF_KEYUP;
    edit[0].ki.dwExtraInfo = edit[1].ki.dwExtraInfo = dictationInputTag;
    if (SendInput(ARRAYSIZE(edit), edit, sizeof(INPUT)) != ARRAYSIZE(edit)) return false;

    // Excel decides whether the selected cell can enter edit mode.
    const DWORD thread = GetWindowThreadProcessId(target.foreground, nullptr);
    const ULONGLONG deadline = GetTickCount64() + 400;
    do {
        if (GetForegroundWindow() != target.foreground) return false;
        const auto info = guiThread(thread);
        if (windowClassIs(info.hwndFocus, L"EXCEL6")) {
            if (info.hwndCaret && info.rcCaret.bottom > info.rcCaret.top) {
                if (!isSelectedExcelCell(target.element.Get())) return false;
                target.focus = info.hwndFocus;
                target.element.Reset();
                return captureWindowCaret(target, info);
            }
        } else if (info.hwndFocus != target.focus || (info.hwndCaret &&
            (info.hwndCaret != target.caret || !EqualRect(&info.rcCaret, &target.caretRect)))) {
            return false;
        }
        Sleep(10);
    } while (GetTickCount64() < deadline);
    return false;
}

static HGLOBAL clipboardMemory(const void* bytes, size_t size) {
    HGLOBAL memory = GlobalAlloc(GMEM_MOVEABLE, size);
    if (!memory) return nullptr;
    void* destination = GlobalLock(memory);
    if (!destination) { GlobalFree(memory); return nullptr; }
    std::memcpy(destination, bytes, size);
    GlobalUnlock(memory);
    return memory;
}

static UINT clipboardHandleType(UINT format) {
    switch (format) {
        case CF_DSPBITMAP: return CF_BITMAP;
        case CF_DSPMETAFILEPICT: return CF_METAFILEPICT;
        case CF_DSPENHMETAFILE: return CF_ENHMETAFILE;
        default: return format;
    }
}

static void freeClipboardData(UINT format, HANDLE data) {
    if (!data) return;
    switch (clipboardHandleType(format)) {
        case CF_ENHMETAFILE: DeleteEnhMetaFile(static_cast<HENHMETAFILE>(data)); return;
        case CF_BITMAP:
        case CF_PALETTE: DeleteObject(data); return;
        case CF_METAFILEPICT:
            if (const auto picture = static_cast<const METAFILEPICT*>(GlobalLock(data))) {
                DeleteMetaFile(picture->hMF);
                GlobalUnlock(data);
            }
            break;
    }
    GlobalFree(data);
}

class ClipboardPaste {
public:
    explicit ClipboardPaste(const std::wstring& text) {
        text_ = clipboardMemory(text.c_str(), (text.size() + 1) * sizeof(wchar_t));
        const DWORD marker = 1;
        exclude_ = clipboardMemory(&marker, sizeof(marker));
        owner_ = CreateWindowExW(0, L"STATIC", L"", 0, 0, 0, 0, 0,
            HWND_MESSAGE, nullptr, GetModuleHandleW(nullptr), nullptr);
    }
    ClipboardPaste(const ClipboardPaste&) = delete;
    ClipboardPaste& operator=(const ClipboardPaste&) = delete;

    ~ClipboardPaste() {
        if (restore_ && open()) {
            // A copy made while the paste was in flight belongs to the user.
            if (ownsClipboard() && EmptyClipboard()) {
                for (auto& [format, data] : previous_)
                    if (SetClipboardData(format, data)) data = nullptr;
            }
            CloseClipboard();
        }
        for (auto [format, data] : previous_) freeClipboardData(format, data);
        if (owner_) DestroyWindow(owner_);
        if (text_) GlobalFree(text_);
        if (exclude_) GlobalFree(exclude_);
    }

    bool snapshot() {
        if (!owner_ || !text_ || !exclude_ || !open()) return false;
        const bool saved = copyFormats();
        sequence_ = GetClipboardSequenceNumber();
        CloseClipboard();
        return saved;
    }

    bool publish() {
        const UINT excludeFormat = RegisterClipboardFormatW(L"ExcludeClipboardContentFromMonitorProcessing");
        if (!excludeFormat || !open()) return false;
        bool ready = false;
        if (sequence_ == GetClipboardSequenceNumber() && EmptyClipboard()) {
            restore_ = true;
            if (SetClipboardData(excludeFormat, exclude_)) {
                exclude_ = nullptr;
                ready = SetClipboardData(CF_UNICODETEXT, text_) != nullptr;
                if (ready) text_ = nullptr;
            }
        }
        CloseClipboard();
        return ready;
    }

    bool ownsClipboard() const { return GetClipboardOwner() == owner_; }
    void keepTranscript() { restore_ = false; }

private:
    bool open() const {
        for (int attempt = 0; attempt < 20; ++attempt) {
            if (OpenClipboard(owner_)) return true;
            Sleep(10);
        }
        return false;
    }

    bool copyFormats() {
        UINT format = 0;
        for (;;) {
            SetLastError(ERROR_SUCCESS);
            format = EnumClipboardFormats(format);
            if (!format) return GetLastError() == ERROR_SUCCESS;
            if (format == CF_OWNERDISPLAY || (format >= CF_PRIVATEFIRST && format <= CF_GDIOBJLAST)) return false;
            const HANDLE data = GetClipboardData(format);
            if (!data) return false;
            const UINT kind = clipboardHandleType(format);
            const HANDLE copy = kind == CF_ENHMETAFILE ? CopyEnhMetaFileW(static_cast<HENHMETAFILE>(data), nullptr) :
                OleDuplicateData(data, static_cast<CLIPFORMAT>(kind), GMEM_MOVEABLE);
            if (!copy) return false;
            previous_.emplace_back(format, copy);
        }
    }

    HWND owner_ = nullptr;
    HGLOBAL text_ = nullptr;
    HGLOBAL exclude_ = nullptr;
    DWORD sequence_ = 0;
    bool restore_ = false;
    std::vector<std::pair<UINT, HANDLE>> previous_;
};

static int hexDigit(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    return -1;
}

static std::wstring decodeText(const std::string& hex) {
    if (hex.empty() || hex.size() % 4 || hex.size() > 480000) return {};
    std::wstring value;
    value.reserve(hex.size() / 4);
    for (size_t at = 0; at < hex.size(); at += 4) {
        int low1 = hexDigit(hex[at]), low2 = hexDigit(hex[at + 1]);
        int high1 = hexDigit(hex[at + 2]), high2 = hexDigit(hex[at + 3]);
        if (low1 < 0 || low2 < 0 || high1 < 0 || high2 < 0) return {};
        wchar_t character = static_cast<wchar_t>((high1 << 12) | (high2 << 8) | (low1 << 4) | low2);
        value.push_back(character < L' ' ? L' ' : character);
    }
    return value;
}

struct PasteCheck {
    ComPtr<IUIAutomationTextRange> start;
    std::optional<std::wstring> expected;
    std::optional<std::wstring> previousValue;
};

static std::optional<std::wstring> editorValue(IUIAutomationElement* element) {
    ComPtr<IUIAutomationValuePattern> pattern;
    if (!element || FAILED(element->GetCurrentPatternAs(UIA_ValuePatternId, IID_PPV_ARGS(&pattern))) || !pattern)
        return std::nullopt;
    BSTR value = nullptr;
    std::optional<std::wstring> result;
    if (SUCCEEDED(pattern->get_CurrentValue(&value))) result.emplace(value ? value : L"", SysStringLen(value));
    SysFreeString(value);
    return result;
}

static PasteCheck preparePasteCheck(const Target& target, const std::wstring& text) {
    PasteCheck check;
    check.previousValue = editorValue(target.element.Get());
    auto* selection = target.selection.Get();
    ComPtr<IUIAutomationTextRange> start;
    int moved = 0;
    // Some providers advance a saved range during a paste. Anchor it before the affected text.
    if (!selection || FAILED(selection->Clone(&start)) || !start ||
        FAILED(start->MoveEndpointByRange(TextPatternRangeEndpoint_End, start.Get(), TextPatternRangeEndpoint_Start)) ||
        FAILED(start->MoveEndpointByUnit(TextPatternRangeEndpoint_Start, TextUnit_Character, -1, &moved))) return check;
    if (!moved) {
        check.expected = text;
        return check;
    }
    BSTR prefix = nullptr;
    const bool readable = SUCCEEDED(start->GetText(-1, &prefix)) && prefix;
    if (readable) {
        check.start = std::move(start);
        check.expected = std::wstring(prefix, SysStringLen(prefix)) + text;
    }
    SysFreeString(prefix);
    return check;
}

static bool valueReflectsPaste(const std::wstring& before, const std::wstring& after, const std::wstring& text) {
    if (before == after || after.size() < text.size() || after.size() - text.size() > before.size()) return false;
    // A paste can replace a selection. Check that the text around the pasted span is unchanged.
    const size_t prefix = std::mismatch(before.begin(), before.end(), after.begin(), after.end()).first - before.begin();
    const size_t suffix = std::mismatch(before.rbegin(), before.rend(), after.rbegin(), after.rend()).first - before.rbegin();
    const size_t outsidePaste = after.size() - text.size();
    const size_t first = outsidePaste > suffix ? outsidePaste - suffix : 0;
    return after.find(text, first) <= prefix;
}

static bool caretAfterText(const Target& before, const Target& after, const std::wstring& text, const PasteCheck* paste) {
    int selection = 0;
    if (!after.selection || FAILED(after.selection->CompareEndpoints(TextPatternRangeEndpoint_Start,
        after.selection.Get(), TextPatternRangeEndpoint_End, &selection)) || selection) return false;

    ComPtr<IUIAutomationTextRange> inserted;
    auto* start = paste ? paste->start.Get() : before.selection.Get();
    if (start) {
        if (FAILED(start->Clone(&inserted))) return false;
    } else {
        ComPtr<IUIAutomationTextPattern> pattern;
        if (FAILED(after.element->GetCurrentPatternAs(UIA_TextPatternId, IID_PPV_ARGS(&pattern))) || !pattern ||
            FAILED(pattern->get_DocumentRange(&inserted))) return false;
    }
    if (!inserted || FAILED(inserted->MoveEndpointByRange(TextPatternRangeEndpoint_End,
        after.selection.Get(), TextPatternRangeEndpoint_Start))) return false;

    const auto& expected = paste ? *paste->expected : text;
    BSTR value = nullptr;
    const bool complete = SUCCEEDED(inserted->GetText(static_cast<int>(expected.size() + 1), &value)) && value &&
        SysStringLen(value) == expected.size() && std::wmemcmp(value, expected.data(), expected.size()) == 0;
    SysFreeString(value);
    return complete;
}

static Target advanceTarget(IUIAutomation* automation, DWORD appPid, const Target& before,
    const std::wstring& text, const ChatTargetWatch* watch, const PasteCheck* paste = nullptr,
    CaptureMode mode = CaptureMode::automatic) {
    if (!before.hasCaret() && !paste) return {};
    const ULONGLONG deadline = GetTickCount64() + (paste ? 850 : 250);
    do {
        if (watch && !watch->unchanged()) return {};
        const Target after = capture(automation, appPid, mode);
        if ((watch && !watch->unchanged()) || !sameEditor(automation, before, after)) return {};
        if (before.nativeEdit) {
            const size_t expected = before.selectionStart + text.size();
            if (after.nativeEdit && after.selectionStart == expected && after.selectionEnd == expected) return after;
        } else if (paste ? paste->expected.has_value() : before.selection.Get() != nullptr) {
            // UI Automation can report the caret after only the first keystrokes of a batch.
            if (caretAfterText(before, after, text, paste)) return after;
        } else if (!paste && before.caret && after.caret == before.caret &&
            !EqualRect(&before.caretRect, &after.caretRect)) return after;
        if (paste && paste->previousValue) {
            const auto value = editorValue(after.element.Get());
            if (value && valueReflectsPaste(*paste->previousValue, *value, text)) return after;
        }
        Sleep(10);
    } while (GetTickCount64() < deadline);
    return {};
}

static const char* pasteText(IUIAutomation* automation, DWORD appPid, const Target* saved, const Target& current,
    const std::wstring& text, ULONGLONG deadline, const ChatTargetWatch& watch, Target* next) {
    const bool guarded = saved && saved->paste == PasteMode::guarded;
    const ChatTargetWatch* guard = saved && (guarded || next || !saved->hasCaret()) ? &watch : nullptr;
    ChatTargetWatch manualWatch;
    if (current.paste == PasteMode::unverified) {
        manualWatch.start(current.foreground, appPid, {});
        if (!manualWatch.watching() || !manualWatch.unchanged()) return "moved";
        guard = &manualWatch;
    }
    const auto targetUnchanged = [&] { return guarded ? watch.editorUnchanged() : !guard || guard->unchanged(); };
    const auto check = preparePasteCheck(current, text);
    ClipboardPaste clipboard(text);
    if (!clipboard.snapshot()) return "unavailable";
    const auto mode = writeCaptureMode(saved);
    const Target confirmed = capture(automation, appPid, mode);
    if (!confirmed.usesClipboard() || !sameEditor(automation, current, confirmed) ||
        (saved && !sameTarget(automation, *saved, confirmed, watch)) ||
        (!saved && current.hasCaret() && !sameTarget(automation, current, confirmed, watch)) ||
        !targetUnchanged() || !stillFocused(confirmed)) return "moved";
    // Leave time for confirming the edit and restoring the clipboard before the helper can time out.
    if (GetTickCount64() > deadline || !clipboard.publish()) return "unavailable";
    const Target& position = guarded && saved->caret ? *saved : confirmed;
    if (!stillFocused(position) || !targetUnchanged()) return "moved";
    if (!clipboard.ownsClipboard()) return "unavailable";
    INPUT keys[4]{};
    for (auto& key : keys) {
        key.type = INPUT_KEYBOARD;
        key.ki.dwExtraInfo = dictationInputTag;
    }
    keys[0].ki.wVk = keys[3].ki.wVk = VK_CONTROL;
    keys[1].ki.wVk = keys[2].ki.wVk = 'V';
    keys[2].ki.dwFlags = keys[3].ki.dwFlags = KEYEVENTF_KEYUP;
    const UINT sent = SendInput(ARRAYSIZE(keys), keys, sizeof(INPUT));
    if (sent && sent < ARRAYSIZE(keys)) {
        const UINT release = sent == 2 ? 2 : 3;
        SendInput(ARRAYSIZE(keys) - release, keys + release, sizeof(INPUT));
    }
    if (sent < 2) return "unavailable";
    if (sent == ARRAYSIZE(keys) && (current.nativeEdit || check.expected || check.previousValue)) {
        auto after = advanceTarget(automation, appPid, current, text, guard, &check, mode);
        if (after.foreground) {
            if (next) *next = std::move(after);
            return "written";
        }
    }
    // A paste can read the clipboard more than once or well after SendInput returns.
    // Keep the actual transcript available when the edit cannot be verified.
    if (!clipboard.ownsClipboard()) return "partial";
    clipboard.keepTranscript();
    return "paste-unconfirmed";
}

static const char* insertText(IUIAutomation* automation, DWORD appPid, const Target* saved, const std::wstring& text,
    const ChatTargetWatch& watch, Target* next = nullptr) {
    if (text.empty()) return "unavailable";
    const bool guarded = saved && saved->paste == PasteMode::guarded;
    if ((next && !watch.unchanged()) || (guarded && !watch.editorUnchanged())) return "moved";
    const ULONGLONG started = GetTickCount64();
    const ULONGLONG pasteDeadline = started + 2900;
    GUITHREADINFO originalInfo{};
    const Target manualTarget = saved ? Target{} : foregroundTarget(appPid, originalInfo);
    const HWND originalWindow = saved ? saved->foreground : manualTarget.foreground;
    if (!originalWindow) return "moved";
    // The stop shortcut fires on keydown, and a ready transcript can arrive before keyup.
    const ULONGLONG releaseDeadline = started + 1500;
    while (modifiersDown()) {
        if (GetForegroundWindow() != originalWindow) return "moved";
        if (GetTickCount64() >= releaseDeadline) return "unavailable";
        Sleep(10);
    }

    Target current = capture(automation, appPid, writeCaptureMode(saved));
    if ((saved ? !sameTarget(automation, *saved, current, watch) : !sameFocus(manualTarget, current)) ||
        (next && !watch.unchanged())) return "moved";
    if (current.usesClipboard()) {
        const char* result = pasteText(automation, appPid, saved, current, text, pasteDeadline, watch, next);
        // A failed clipboard preparation can fall back to typing at a verified selection.
        // Once Ctrl+V was sent, a late paste could otherwise duplicate the text.
        if (guarded || current.paste != PasteMode::editable || !current.selection || std::strcmp(result, "unavailable") != 0)
            return result;
        Target confirmed = capture(automation, appPid);
        if (!sameTarget(automation, current, confirmed, watch)) return "moved";
        current = std::move(confirmed);
    }
    if (current.nativeEdit) {
        // Insert the batch in one edit so a caret move cannot split it across positions.
        Target confirmed = current;
        if (!captureNativeEdit(confirmed) || !sameTarget(automation, current, confirmed, watch) ||
            !stillFocused(confirmed) || (next && !watch.unchanged())) return "moved";
        DWORD_PTR result = 0;
        if (!SendMessageTimeoutW(confirmed.focus, EM_REPLACESEL, TRUE, reinterpret_cast<LPARAM>(text.c_str()),
            SMTO_ABORTIFHUNG | SMTO_BLOCK, 250, &result)) return "partial";
        if (!next) return "written";
        *next = advanceTarget(automation, appPid, confirmed, text, &watch);
        return next->foreground ? "written" : "partial";
    }
    if (current.excelCell && !beginExcelCellEdit(current)) return "unavailable";
    std::vector<INPUT> input;
    input.reserve(text.size() * 2);
    for (const wchar_t character : text) {
        INPUT item{};
        item.type = INPUT_KEYBOARD;
        item.ki.wScan = character;
        item.ki.dwFlags = KEYEVENTF_UNICODE;
        item.ki.dwExtraInfo = dictationInputTag;
        input.push_back(item);
        item.ki.dwFlags |= KEYEVENTF_KEYUP;
        input.push_back(item);
    }
    if (!stillFocused(current) || (next && !watch.unchanged())) return "moved";
    const UINT sent = SendInput(static_cast<UINT>(input.size()), input.data(), sizeof(INPUT));
    if (sent != input.size()) return sent ? "partial" : "unavailable";
    if (!next) return "written";
    *next = advanceTarget(automation, appPid, current, text, &watch);
    return next->foreground ? "written" : "partial";
}

// A recording can acquire a TSF range even in an editor that exposes no UIA text range.
static Target speechTarget(IUIAutomation* automation, DWORD appPid) {
    GUITHREADINFO info{};
    Target target = foregroundTarget(appPid, info);
    if (!target.focus || GetAncestor(target.focus, GA_ROOT) != target.foreground ||
        (info.flags & (GUI_INMENUMODE | GUI_INMOVESIZE | GUI_POPUPMENUMODE | GUI_SYSTEMMENUMODE))) return {};
    if (isNativeEdit(target.focus)) {
        if ((GetWindowLongPtrW(target.focus, GWL_STYLE) & (ES_READONLY | ES_PASSWORD)) || !captureNativeEdit(target)) return {};
        return target;
    }
    if (automation && SUCCEEDED(automation->GetFocusedElement(&target.element)) && target.element) {
        if (!enabledTextTarget(target.element.Get())) return {};
        if (!belongsToWindow(target.element.Get(), target)) target.element.Reset();
    }
    return target;
}

struct SpeechCapture {
    Target target;
    GUID ticket{};
    bool begin(IUIAutomation* automation, DWORD appPid, const Target& initial, const ChatTargetWatch& watch) {
        target = speechTarget(automation, appPid);
        if (!sameFocus(initial, target) || !watch.editorUnchanged() || FAILED(CoCreateGuid(&ticket))) return false;
        const auto receipt = speech::ask(target.foreground, target.focus, ticket, speech::Operation::capture);
        if (receipt == speech::Reply::captured && watch.editorUnchanged()) return true;
        ticket = GUID_NULL;
        return false;
    }
    speech::Reply write(IUIAutomation* automation, DWORD appPid, const ChatTargetWatch& watch,
        const std::wstring& text, const char*& reason) {
        reason = "moved-focus";
        const auto until = GetTickCount64() + 1500;
        while (modifiersDown()) {
            if (GetForegroundWindow() != target.foreground) return speech::Reply::moved;
            if (GetTickCount64() >= until) { reason = "moved-modifiers"; return speech::Reply::moved; }
            Sleep(10);
        }
        auto current = speechTarget(automation, appPid);
        // Retry a missing UIA element once, before sending anything. Never replace the saved TSF range.
        if (target.element && !current.element && sameFocus(target, current) && watch.editorUnchanged()) {
            Sleep(40);
            current = speechTarget(automation, appPid);
        }
        if (!sameFocus(target, current)) return speech::Reply::moved;
        if (!watch.editorUnchanged()) { reason = "moved-watch"; return speech::Reply::moved; }
        if (!sameEditor(automation, target, current)) { reason = "moved-editor"; return speech::Reply::moved; }
        if (!watch.editorUnchanged()) { reason = "moved-watch"; return speech::Reply::moved; }
        reason = "moved-range";
        if (target.nativeEdit && (!current.nativeEdit || target.selectionStart != current.selectionStart ||
            target.selectionEnd != current.selectionEnd)) return speech::Reply::moved;
        return speech::ask(target.foreground,target.focus,ticket,speech::Operation::write,text);
    }
};

static std::string observationHex(const std::wstring& text) {
    constexpr char digits[] = "0123456789abcdef";
    std::string hex; hex.reserve(text.size() * 4);
    for (wchar_t character : text) for (unsigned shift : {4, 0, 12, 8}) hex += digits[(character >> shift) & 15];
    return hex;
}

int main(int argc, char** argv) {
    if (argc == 4 && std::strcmp(argv[2], "--capture-shortcut") == 0) {
        const auto appPid = std::strtoul(argv[1], nullptr, 10);
        return shortcut_capture::run(appPid, argv[3]);
    }
    if (argc == 4 && std::strcmp(argv[2], "--only-target") == 0) {
        permittedTarget = std::strtoul(argv[3], nullptr, 10);
        if (!permittedTarget) return 2;
    } else if (argc != 2) return 2;
    if (argc == 2 && std::strcmp(argv[1], "--migration-needed") == 0) {
        std::cout << (previousUserUninstaller().empty() ? "no" : "yes") << std::endl;
        return 0;
    }
    if (argc == 2 && std::strcmp(argv[1], "--migrate-user") == 0) { retireUserInstall(); return 0; }
    const auto appPid = std::strtoul(argv[1], nullptr, 10);
    if (!appPid || FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) return 2;
    {
        ComPtr<IUIAutomation> automation;
        CoCreateInstance(CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&automation));
        ComPtr<IUIAutomation2> settings;
        if (automation && SUCCEEDED(automation.As(&settings))) {
            settings->put_ConnectionTimeout(500);
            settings->put_TransactionTimeout(700);
        }
        Target saved;
        SpeechCapture speechCapture;
        SpeechCapture observation;
        SpeechCapture selection;
        ChatTargetWatch watch;
        bool streaming = false;
        std::string command;
        while (std::getline(std::cin, command)) {
            const char* response = "unavailable";
            std::string detail;
            const bool beginStreaming = command == "capture-stream" || command.rfind("capture-stream ", 0) == 0;
            if (command.rfind("overlay-input ", 0) == 0) {
                const auto token = command.substr(14);
                char* end = nullptr;
                const auto handle = std::strtoull(token.c_str(), &end, 16);
                if (handle && end && !*end) response = overlayInputState(reinterpret_cast<HWND>(static_cast<UINT_PTR>(handle)), appPid);
            } else if (command == "select" || command.rfind("select ", 0) == 0) {
                observation = {}; selection = {}; speechCapture = {}; saved = {}; watch.stop();
                GUITHREADINFO initialInfo{};
                const auto initial = foregroundTarget(appPid, initialInfo);
                if (initial.focus) speech::enableForKeyboard(initial.focus);
                const auto until = GetTickCount64() + 1500;
                while (modifiersDown() && GetForegroundWindow() == initial.foreground && GetTickCount64() < until) Sleep(10);
                selection.target = speechTarget(automation.Get(), appPid);
                auto& target = selection.target;
                bool allowed = target.foreground && target.focus && target.foreground == initial.foreground && !modifiersDown() &&
                    (target.nativeEdit || target.element);
                if (allowed && target.element) {
                    BOOL focused = FALSE, readonly = TRUE;
                    ComPtr<IUIAutomationValuePattern> value;
                    allowed = SUCCEEDED(target.element->get_CurrentHasKeyboardFocus(&focused)) && focused;
                    if (SUCCEEDED(target.element->GetCurrentPatternAs(UIA_ValuePatternId, IID_PPV_ARGS(&value))) && value &&
                        SUCCEEDED(value->get_CurrentIsReadOnly(&readonly)) && readonly) allowed = false;
                }
                if (allowed && SUCCEEDED(CoCreateGuid(&selection.ticket))) {
                    std::wstring text;
                    const auto outcome = speech::ask(target.foreground, target.focus, selection.ticket, speech::Operation::selection, {}, &text);
                    if (outcome == speech::Reply::selected && !text.empty() && text.size() <= 8192) { detail = "selected " + observationHex(text); response = detail.c_str(); }
                }
                // UIA may read a user-selected range, but never performs an unguarded replacement.
                if (allowed && response == std::string("unavailable")) {
                    if (!target.element && target.nativeEdit && automation) automation->GetFocusedElement(&target.element);
                    BOOL focused = FALSE;
                    ComPtr<IUIAutomationTextPattern> pattern;
                    ComPtr<IUIAutomationTextRangeArray> ranges;
                    ComPtr<IUIAutomationTextRange> range;
                    int count{}, length{};
                    if (target.element && enabledTextTarget(target.element.Get()) && belongsToWindow(target.element.Get(), target) &&
                        SUCCEEDED(target.element->get_CurrentHasKeyboardFocus(&focused)) && focused &&
                        SUCCEEDED(target.element->GetCurrentPatternAs(UIA_TextPatternId, IID_PPV_ARGS(&pattern))) && pattern &&
                        SUCCEEDED(pattern->GetSelection(&ranges)) && ranges && SUCCEEDED(ranges->get_Length(&count)) && count == 1 &&
                        SUCCEEDED(ranges->GetElement(0, &range)) && range &&
                        SUCCEEDED(range->CompareEndpoints(TextPatternRangeEndpoint_Start, range.Get(), TextPatternRangeEndpoint_End, &length)) && length != 0 &&
                        textRangeEditability(range.Get()) == Editability::writable) {
                        BSTR value{};
                        const HRESULT read = range->GetText(8193, &value);
                        std::wstring text = value ? std::wstring(value, SysStringLen(value)) : std::wstring();
                        SysFreeString(value);
                        const auto current = speechTarget(automation.Get(), appPid);
                        ComPtr<IUIAutomationTextRangeArray> confirmedRanges;
                        ComPtr<IUIAutomationTextRange> confirmedRange;
                        BOOL sameRange = FALSE;
                        const bool unchangedSelection = SUCCEEDED(pattern->GetSelection(&confirmedRanges)) && confirmedRanges &&
                            SUCCEEDED(confirmedRanges->get_Length(&count)) && count == 1 && SUCCEEDED(confirmedRanges->GetElement(0, &confirmedRange)) &&
                            confirmedRange && SUCCEEDED(range->Compare(confirmedRange.Get(), &sameRange)) && sameRange;
                        const bool sameField = target.nativeEdit ? sameFocus(target, current) && current.nativeEdit &&
                            target.selectionStart == current.selectionStart && target.selectionEnd == current.selectionEnd : sameEditor(automation.Get(), target, current);
                        if (SUCCEEDED(read) && !text.empty() && text.size() <= 8192 && text.find(L'\0') == std::wstring::npos &&
                            text.find(L'\ufffc') == std::wstring::npos && unchangedSelection && sameField && !modifiersDown()) {
                            detail = "copy-selected " + observationHex(text); response = detail.c_str();
                        }
                    }
                }
                if (detail.empty() || detail.rfind("copy-selected ", 0) == 0) selection = {};
            } else if (command.rfind("replace ", 0) == 0) {
                GUITHREADINFO info{};
                const auto current = foregroundTarget(appPid, info);
                const auto text = decodeText(command.substr(8));
                response = "moved";
                if (selection.ticket != GUID_NULL && !text.empty() && text.size() <= 16384 &&
                    current.foreground == selection.target.foreground && current.focus == selection.target.focus && current.process == selection.target.process) {
                    const auto outcome = speech::ask(current.foreground, current.focus, selection.ticket, speech::Operation::replace, text);
                    response = outcome == speech::Reply::written ? "written-edit" : outcome == speech::Reply::moved || outcome == speech::Reply::unsupported ? "moved" : "partial";
                }
                selection = {};
            } else if (command == "end-edit") {
                selection = {}; response = "ok";
            } else if (beginStreaming || command == "capture" || command.rfind("capture ", 0) == 0) {
                selection = {};
                observation = {};
                watch.stop();
                speechCapture = {};
                streaming = beginStreaming;
                std::istringstream arguments(command);
                std::string verb;
                DictationShortcut shortcut;
                arguments >> verb >> shortcut.key >> shortcut.modifiers;
                GUITHREADINFO initialInfo{};
                const auto initial = foregroundTarget(appPid, initialInfo);
                if (!streaming) speech::enableForKeyboard(initial.focus);
                saved = capture(automation.Get(), appPid, CaptureMode::guarded, &watch, shortcut);
                if (streaming && saved.usesClipboard() && !saved.nativeEdit && !saved.selection &&
                    saved.paste != PasteMode::guarded && !editorValue(saved.element.Get())) saved.paste = PasteMode::guarded;
                const bool guarded = saved.paste == PasteMode::guarded;
                const bool captured = saved.foreground && (saved.hasCaret() || saved.usesClipboard()) &&
                    (guarded ? watch.editorUnchanged() :
                        ((!streaming && saved.hasCaret()) || (watch.watching() && watch.unchanged())));
                if (captured) response = guarded ? "paste-on-stop" : "captured";
                else saved = {};
                const bool speechReady = !streaming && !saved.excelCell &&
                    speechCapture.begin(automation.Get(), appPid, initial, watch);
                if (speechReady) response = "captured-tsf";
                else if (!captured || (!guarded && !streaming && saved.hasCaret())) watch.stop();
            } else if (command == "observe") {
                GUITHREADINFO info{};
                const auto current = foregroundTarget(appPid, info);
                response = "stopped";
                if (observation.ticket != GUID_NULL && current.foreground == observation.target.foreground && current.focus == observation.target.focus) {
                    std::wstring text;
                    const auto result = speech::ask(current.foreground, current.focus, observation.ticket, speech::Operation::observe, {}, &text);
                    if (result == speech::Reply::observed && text.size() <= 4096) { detail = "observed " + observationHex(text); response = detail.c_str(); }
                    else if (result == speech::Reply::waiting) response = "watching";
                    else observation = {};
                } else observation = {};
            } else if (command == "unobserve") {
                observation = {}; response = "ok";
            } else if (command == "clear") {
                watch.stop();
                speechCapture = {};
                saved = {};
                response = "ok";
            } else if (command.rfind("insert ", 0) == 0) {
                Target next;
                const auto text = decodeText(command.substr(7));
                const char* reason = "moved";
                const auto outcome = speechCapture.ticket == GUID_NULL || text.empty() ? speech::Reply::unsupported :
                    speechCapture.write(automation.Get(), appPid, watch, text, reason);
                observation = outcome == speech::Reply::written ? speechCapture : SpeechCapture{};
                speechCapture = {};
                if (outcome == speech::Reply::written) response = "written-tsf";
                else if (outcome == speech::Reply::uncertain) response = "partial";
                else if (outcome == speech::Reply::moved) response = reason;
                else response = insertText(automation.Get(), appPid, &saved, text, watch,
                    streaming && saved.paste != PasteMode::guarded ? &next : nullptr);
                saved = std::move(next);
                if (!saved.foreground) watch.stop();
            } else if (command.rfind("current ", 0) == 0) {
                observation = {};
                watch.stop();
                speechCapture = {};
                response = insertText(automation.Get(), appPid, nullptr, decodeText(command.substr(8)), watch);
                saved = {};
            }
            std::cout << response << std::endl;
        }
    }
    CoUninitialize();
}
