#include "channel.h"
#include "observation.h"
#include "selection.h"
#include <msctf.h>
#include <initguid.h>
#include <inputscope.h>
#include <wrl/implements.h>
#include <wrl/module.h>
#include <memory>

using namespace Microsoft::WRL;
using namespace speech;
using Classic = RuntimeClassFlags<ClassicCom>;
extern "C" IMAGE_DOS_HEADER __ImageBase;

static std::wstring modulePath() {
    wchar_t path[32768];
    DWORD n = GetModuleFileNameW(reinterpret_cast<HMODULE>(&__ImageBase), path, ARRAYSIZE(path));
    return n && n < ARRAYSIZE(path) ? std::wstring(path, n) : std::wstring();
}

static bool normalUserProcess() {
    HANDLE token{};
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return false;
    Handle guard(token);
    alignas(TOKEN_MANDATORY_LABEL) BYTE label[sizeof(TOKEN_MANDATORY_LABEL) + SECURITY_MAX_SID_SIZE]{};
    DWORD bytes{};
    if (!GetTokenInformation(token, TokenIntegrityLevel, label, sizeof(label), &bytes)) return false;
    auto sid = reinterpret_cast<TOKEN_MANDATORY_LABEL*>(label)->Label.Sid;
    DWORD level = *GetSidSubAuthority(sid, *GetSidSubAuthorityCount(sid) - 1);
    return level >= SECURITY_MANDATORY_MEDIUM_RID && level < SECURITY_MANDATORY_HIGH_RID;
}

// The installer puts the broker beside this DLL in an administrator-owned folder.
// Use the pipe's kernel-reported peer identity, never a PID supplied in a message.
static bool fromBroker(HANDLE pipe) {
    ULONG pid{};
    if (!GetNamedPipeServerProcessId(pipe, &pid)) return false;
    Handle process(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid));
    wchar_t actual[32768]; DWORD count = ARRAYSIZE(actual);
    if (!process.valid() || !QueryFullProcessImageNameW(process.value, 0, actual, &count)) return false;
    auto path = modulePath();
    auto slash = path.find_last_of(L'\\');
    if (slash == std::wstring::npos) return false;
    if (_wcsicmp(actual, (path.substr(0, slash + 1) + L"echo-input.exe").c_str())) return false;
    DWORD localSession{}, peerSession{};
    if (!ProcessIdToSessionId(GetCurrentProcessId(), &localSession) || !ProcessIdToSessionId(pid, &peerSession) ||
        localSession != peerSession) return false;
    HANDLE mine{}, theirs{};
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mine)) return false;
    Handle myToken(mine);
    if (!OpenProcessToken(process.value, TOKEN_QUERY, &theirs)) return false;
    Handle theirToken(theirs);
    alignas(TOKEN_USER) BYTE local[sizeof(TOKEN_USER)+SECURITY_MAX_SID_SIZE]{}, peer[sizeof(local)]{};
    DWORD bytes{};
    return GetTokenInformation(mine,TokenUser,local,sizeof(local),&bytes) &&
        GetTokenInformation(theirs,TokenUser,peer,sizeof(peer),&bytes) &&
        EqualSid(reinterpret_cast<TOKEN_USER*>(local)->User.Sid,reinterpret_cast<TOKEN_USER*>(peer)->User.Sid);
}

static bool privateRange(ITfContext* context, TfEditCookie cookie, ITfRange* range) {
    ComPtr<ITfReadOnlyProperty> property;
    VARIANT value{};
    if (context->GetAppProperty(GUID_PROP_INPUTSCOPE, &property) != S_OK || !property ||
        property->GetValue(cookie, range, &value) != S_OK) return false;
    ComPtr<ITfInputScope> scopes;
    if (value.vt == VT_UNKNOWN && value.punkVal) value.punkVal->QueryInterface(IID_PPV_ARGS(&scopes));
    VariantClear(&value);
    InputScope* items{}; UINT count{};
    if (!scopes || FAILED(scopes->GetInputScopes(&items, &count))) return false;
    bool blocked = false;
    for (UINT i = 0; i < count; ++i)
        if (items[i] == IS_PASSWORD || items[i] == IS_NUMERIC_PASSWORD || items[i] == IS_NUMERIC_PIN ||
            items[i] == IS_ALPHANUMERIC_PIN || items[i] == IS_ALPHANUMERIC_PIN_SET || items[i] == IS_PRIVATE) blocked = true;
    CoTaskMemFree(items);
    return blocked;
}

struct Anchor {
    GUID ticket{};
    ComPtr<ITfContext> context;
    ComPtr<ITfRange> range;
    LONG start{}, length{};
    bool hasOffsets{};
    ULONGLONG expires{};
    std::wstring original;
};

class DictationEdit final : public RuntimeClass<Classic, ITfEditSession> {
public:
    Request request{};
    ComPtr<ITfThreadMgr> manager;
    ComPtr<ITfContext> context;
    Anchor anchor;
    Anchor observation;
    std::wstring observedText;
    std::wstring text;
    Reply result = Reply::unsupported;

    STDMETHODIMP DoEditSession(TfEditCookie cookie) override {
        const bool capture = request.operation == Operation::capture || request.operation == Operation::selection;
        result = capture ? Reply::unsupported : Reply::moved;
        ComPtr<ITfDocumentMgr> document;
        ComPtr<ITfContext> active;
        TF_STATUS flags{};
        if (GetTickCount64() >= request.deadline || GetFocus() != reinterpret_cast<HWND>(request.focus) ||
            GetForegroundWindow() != reinterpret_cast<HWND>(request.root) ||
            manager->GetFocus(&document) != S_OK || !document || document->GetTop(&active) != S_OK ||
            active.Get() != context.Get() || FAILED(context->GetStatus(&flags)) || (flags.dwDynamicFlags & TS_SD_READONLY)) return S_OK;
        TF_SELECTION selection{}; ULONG fetched{};
        if (context->GetSelection(cookie, TF_DEFAULT_SELECTION, 1, &selection, &fetched) != S_OK || fetched != 1) return S_OK;
        ComPtr<ITfRange> caret; caret.Attach(selection.range);
        if (!caret || selection.style.fInterimChar || privateRange(context.Get(), cookie, caret.Get())) return S_OK;
        if (request.operation == Operation::observe) {
            if (anchor.context.Get() != context.Get() || !anchor.range || GetTickCount64() >= anchor.expires || privateRange(context.Get(), cookie, anchor.range.Get())) return S_OK;
            ComPtr<ITfContextComposition> composition;
            ComPtr<IEnumITfCompositionView> compositions;
            ComPtr<ITfCompositionView> activeComposition;
            ULONG count{};
            if (FAILED(context.As(&composition)) || composition->EnumCompositions(&compositions) != S_OK || !compositions) return S_OK;
            const HRESULT next = compositions->Next(1, &activeComposition, &count);
            if (FAILED(next)) return S_OK;
            if (next == S_OK && count) { result = Reply::waiting; return S_OK; }
            if (readObservation(cookie, anchor.range.Get(), caret.Get(), observedText)) result = Reply::observed;
            return S_OK;
        }
        ComPtr<ITfInsertAtSelection> insert;
        if (FAILED(context.As(&insert))) return S_OK;
        if (request.operation == Operation::selection || request.operation == Operation::replace) {
            ComPtr<ITfContextComposition> composition;
            ComPtr<IEnumITfCompositionView> compositions;
            ComPtr<ITfCompositionView> activeComposition;
            ULONG count{};
            if (FAILED(context.As(&composition)) || composition->EnumCompositions(&compositions) != S_OK || !compositions) return S_OK;
            const HRESULT next = compositions->Next(1, &activeComposition, &count);
            if (FAILED(next) || (next == S_OK && count)) return S_OK;
        }
        ComPtr<ITfRangeACP> acp;
        LONG position{}, span{};
        const bool hasOffsets = SUCCEEDED(caret.As(&acp)) && acp->GetExtent(&position, &span) == S_OK;
        if (capture) {
            // A read/write edit session and QUERYONLY let the editor decline before any text is sent.
            ComPtr<ITfRange> writable;
            if (insert->InsertTextAtSelection(cookie, TF_IAS_QUERYONLY, nullptr, 0, &writable) != S_OK || !writable ||
                FAILED(caret->Clone(&anchor.range))) return S_OK;
            anchor.context = context; anchor.ticket = request.ticket;
            anchor.hasOffsets = hasOffsets; anchor.start = position; anchor.length = span;
            if (request.operation == Operation::selection) {
                if (!selectionText(cookie, anchor.range.Get(), anchor.original) ||
                    anchor.range->SetGravity(cookie, TF_GRAVITY_FORWARD, TF_GRAVITY_BACKWARD) != S_OK) return S_OK;
                anchor.expires = GetTickCount64() + selectionLifetime;
                observedText = anchor.original; result = Reply::selected;
            } else result = Reply::captured;
            return S_OK;
        }
        LONG start{}, end{};
        if (anchor.context.Get() != context.Get() || !anchor.range ||
            (anchor.hasOffsets && (!hasOffsets || position != anchor.start || span != anchor.length)) ||
            caret->CompareStart(cookie, anchor.range.Get(), TF_ANCHOR_START, &start) != S_OK ||
            caret->CompareEnd(cookie, anchor.range.Get(), TF_ANCHOR_END, &end) != S_OK ||
            start || end || GetTickCount64() >= request.deadline) return S_OK;
        if (request.operation == Operation::replace && (GetTickCount64() >= anchor.expires ||
            !originalSelection(cookie, caret.Get(), anchor.range.Get(), anchor.original) || GetTickCount64() >= request.deadline ||
            GetFocus() != reinterpret_cast<HWND>(request.focus) || GetForegroundWindow() != reinterpret_cast<HWND>(request.root))) return S_OK;
        // Once the host sees the insertion, an ambiguous error must never trigger a second delivery.
        result = Reply::uncertain;
        ComPtr<ITfRange> written;
        if (insert->InsertTextAtSelection(cookie, 0, text.data(), static_cast<LONG>(text.size()), &written) == S_OK) {
            result = Reply::written;
            if (request.operation == Operation::write && written && text.size() <= observationChars && written->Clone(&observation.range) == S_OK &&
                observation.range->SetGravity(cookie, TF_GRAVITY_BACKWARD, TF_GRAVITY_FORWARD) == S_OK) {
                std::wstring verified;
                if (readObservation(cookie, observation.range.Get(), observation.range.Get(), verified) && verified == text) {
                    observation.context = context; observation.ticket = request.ticket;
                    observation.expires = GetTickCount64() + observationLifetime;
                } else observation = {};
            } else observation = {};
            if (written && SUCCEEDED(written->Collapse(cookie, TF_ANCHOR_END))) {
                TF_SELECTION after{written.Get(), {TF_AE_NONE, FALSE}};
                context->SetSelection(cookie, 1, &after);
            }
        }
        return S_OK;
    }
};

class __declspec(uuid("d49ea415-ebd5-47ba-ae3a-ae59d73fca46")) SpeechService final :
        public RuntimeClass<Classic, ITfTextInputProcessor> {
public:
    STDMETHODIMP Activate(ITfThreadMgr* manager, TfClientId client) override {
        if (!normalUserProcess()) return S_OK;
        if (manager_) return E_UNEXPECTED;
        name_ = receiverClass(GetCurrentThreadId());
        WNDCLASSW klass{};
        klass.hInstance = reinterpret_cast<HMODULE>(&__ImageBase);
        klass.lpfnWndProc = receive;
        klass.lpszClassName = name_.c_str();
        if (!RegisterClassW(&klass)) return HRESULT_FROM_WIN32(GetLastError());
        window_ = CreateWindowExW(0, name_.c_str(), L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, klass.hInstance, this);
        if (!window_) {
            HRESULT hr = HRESULT_FROM_WIN32(GetLastError());
            UnregisterClassW(name_.c_str(), klass.hInstance);
            return hr;
        }
        manager_ = manager; client_ = client;
        return S_OK;
    }
    STDMETHODIMP Deactivate() override {
        anchor_ = {};
        observed_ = {};
        selected_ = {};
        if (window_) {
            DestroyWindow(window_); window_ = nullptr;
            UnregisterClassW(name_.c_str(), reinterpret_cast<HMODULE>(&__ImageBase));
        }
        manager_.Reset();
        return S_OK;
    }
private:
    static LRESULT CALLBACK receive(HWND hwnd, UINT msg, WPARAM w, LPARAM l) {
        if (msg == WM_NCCREATE)
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(reinterpret_cast<CREATESTRUCTW*>(l)->lpCreateParams));
        if (msg == WM_TIMER && (w == 1 || w == 2 || w == 3)) {
            auto self = reinterpret_cast<SpeechService*>(GetWindowLongPtrW(hwnd,GWLP_USERDATA));
            if (self) { if (w == 1) self->anchor_ = {}; else if (w == 2) self->observed_ = {}; else self->selected_ = {}; }
            KillTimer(hwnd, static_cast<UINT_PTR>(w));
            return 0;
        }
        if (msg == wake) {
            auto self = reinterpret_cast<SpeechService*>(GetWindowLongPtrW(hwnd,GWLP_USERDATA));
            if (self && self->manager_ && !self->busy_ && GetFocus() &&
                GetAncestor(GetFocus(), GA_ROOT) == GetForegroundWindow()) {
                self->busy_ = true;
                try { self->handle(w, l); } catch (...) { /* IPC failure is reported by the broker. */ }
                self->busy_ = false;
            }
            return 0;
        }
        return DefWindowProcW(hwnd,msg,w,l);
    }
    void handle(WPARAM w, LPARAM l) {
        Handle pipe(CreateFileW(pipeName(w,l).c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING,
            FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, nullptr));
        if (!pipe.valid() || !fromBroker(pipe.value)) return;
        DWORD mode = PIPE_READMODE_MESSAGE;
        if (!SetNamedPipeHandleState(pipe.value, &mode, nullptr, nullptr)) return;
        auto deadline = GetTickCount64() + 500;
        std::vector<BYTE> frame(sizeof(Request) + maxChars * sizeof(wchar_t));
        DWORD bytes{};
        if (!transfer(pipe.value, false, frame.data(), static_cast<DWORD>(frame.size()), bytes, deadline) || bytes < sizeof(Request)) return;
        Request request{};
        memcpy(&request, frame.data(), sizeof(request));
        if (request.chars > maxChars || bytes != sizeof(request) + request.chars * sizeof(wchar_t) ||
            (request.operation != Operation::capture && request.operation != Operation::write && request.operation != Operation::observe &&
                request.operation != Operation::selection && request.operation != Operation::replace) ||
            ((request.operation == Operation::observe || request.operation == Operation::selection) && request.chars)) return;
        std::wstring observedText;
        Reply reply = run(request, reinterpret_cast<const wchar_t*>(frame.data()+sizeof(request)), observedText);
        const bool hasText = reply == Reply::observed || reply == Reply::selected;
        std::vector<BYTE> answer(sizeof(reply) + (hasText ? observedText.size() * sizeof(wchar_t) : 0));
        memcpy(answer.data(), &reply, sizeof(reply));
        if (hasText && !observedText.empty()) memcpy(answer.data() + sizeof(reply), observedText.data(), observedText.size() * sizeof(wchar_t));
        transfer(pipe.value, true, answer.data(), static_cast<DWORD>(answer.size()), bytes, deadline);
    }
    Reply run(const Request& request, const wchar_t* text, std::wstring& observedText) {
        const bool selecting = request.operation == Operation::selection, replacing = request.operation == Operation::replace;
        const bool capture = request.operation == Operation::capture || selecting;
        const bool observing = request.operation == Operation::observe;
        if (capture) { anchor_ = {}; observed_ = {}; selected_ = {}; }
        else if (observing) {
            if (!observed_.range || observed_.ticket != request.ticket || GetTickCount64() >= observed_.expires) { observed_ = {}; return Reply::moved; }
        }
        else if (replacing) {
            if (!request.chars || request.chars > 16384 || !selected_.range || selected_.ticket != request.ticket || GetTickCount64() >= selected_.expires) { selected_ = {}; return Reply::moved; }
        } else if (!request.chars || !anchor_.range || anchor_.ticket != request.ticket) return Reply::moved;
        auto edit = Make<DictationEdit>();
        if (!edit) return Reply::unsupported;
        edit->request = request; edit->manager = manager_;
        if (observing) edit->anchor = observed_;
        else if (replacing) { edit->anchor = std::move(selected_); selected_ = {}; edit->text.assign(text, request.chars); }
        else if (!capture) { edit->anchor = std::move(anchor_); anchor_ = {}; edit->text.assign(text, request.chars); }
        ComPtr<ITfDocumentMgr> document;
        if (manager_->GetFocus(&document) != S_OK || !document || document->GetTop(&edit->context) != S_OK || !edit->context)
            return capture ? Reply::unsupported : Reply::moved;
        if (!capture && edit->context.Get() != edit->anchor.context.Get()) return Reply::moved;
        HRESULT outcome = E_FAIL;
        edit->context->RequestEditSession(client_, edit.Get(), TF_ES_SYNC | (observing ? TF_ES_READ : TF_ES_READWRITE), &outcome);
        if (edit->result == Reply::captured) {
            if (!SetTimer(window_, 1, 300000, nullptr)) return Reply::unsupported;
            anchor_ = std::move(edit->anchor);
        }
        if (edit->result == Reply::selected) {
            if (!SetTimer(window_, 3, static_cast<UINT>(selectionLifetime), nullptr)) return Reply::unsupported;
            selected_ = std::move(edit->anchor); observedText = std::move(edit->observedText);
        }
        if (edit->result == Reply::written) {
            observed_ = std::move(edit->observation);
            if (observed_.range && !SetTimer(window_, 2, static_cast<UINT>(observationLifetime), nullptr)) observed_ = {};
        }
        if (observing) {
            observedText = std::move(edit->observedText);
            if (edit->result != Reply::observed && edit->result != Reply::waiting) observed_ = {};
        }
        return edit->result;
    }
    ComPtr<ITfThreadMgr> manager_;
    TfClientId client_ = TF_CLIENTID_NULL;
    HWND window_{};
    std::wstring name_;
    bool busy_{};
    Anchor anchor_;
    Anchor observed_;
    Anchor selected_;
};
CoCreatableClass(SpeechService);

STDAPI DllGetClassObject(REFCLSID clsid, REFIID iid, void** out) {
    return Module<InProc>::GetModule().GetClassObject(clsid, iid, out);
}
STDAPI DllCanUnloadNow() { return Module<InProc>::GetModule().GetObjectCount() ? S_FALSE : S_OK; }
