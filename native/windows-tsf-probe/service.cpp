#include "probe.h"
#include <wrl/implements.h>
#include <wrl/module.h>

using namespace Microsoft::WRL;
using Classic = RuntimeClassFlags<ClassicCom>;
extern "C" IMAGE_DOS_HEADER __ImageBase;

static std::wstring keyboardProfile() {
    ComPtr<ITfInputProcessorProfileMgr> profiles;
    TF_INPUTPROCESSORPROFILE current{};
    if (FAILED(CoCreateInstance(CLSID_TF_InputProcessorProfiles, nullptr, CLSCTX_INPROC_SERVER,
            IID_PPV_ARGS(&profiles))) || profiles->GetActiveProfile(GUID_TFCAT_TIP_KEYBOARD, &current) != S_OK ||
            current.dwProfileType != TF_PROFILETYPE_INPUTPROCESSOR || current.guidProfile == GUID_NULL)
        return {};
    return std::to_wstring(current.langid) + guidText(current.clsid) + guidText(current.guidProfile)
        + std::to_wstring(reinterpret_cast<UINT_PTR>(current.hkl));
}

class WriteSample final : public RuntimeClass<Classic, ITfEditSession> {
public:
    ComPtr<ITfThreadMgr> manager;
    ComPtr<ITfContext> context;
    std::wstring request;
    HWND focus = nullptr;

    STDMETHODIMP DoEditSession(TfEditCookie cookie) override {
        Receipt result;
        if (!result.attach(request, false)) return S_FALSE;
        InterlockedIncrement(&result.data->editEntered);
        ComPtr<ITfDocumentMgr> document;
        ComPtr<ITfContext> current;
        TF_STATUS status{};
        if (GetFocus() != focus || GetAncestor(focus, GA_ROOT) != GetForegroundWindow() ||
                manager->GetFocus(&document) != S_OK || !document || document->GetTop(&current) != S_OK ||
                !current) return S_FALSE;
        ComPtr<IUnknown> currentId, expectedId;
        if (FAILED(current.As(&currentId)) || FAILED(context.As(&expectedId)) ||
                currentId.Get() != expectedId.Get() || FAILED(context->GetStatus(&status)) ||
                (status.dwDynamicFlags & TS_SD_READONLY)) return S_FALSE;

        ComPtr<ITfInsertAtSelection> insert;
        HRESULT hr = context.As(&insert);
        if (FAILED(hr)) return hr;
        auto before = keyboardProfile();
        ComPtr<ITfRange> inserted;
        hr = insert->InsertTextAtSelection(cookie, 0, sample, ARRAYSIZE(sample) - 1, &inserted);
        result.data->insertHr = hr;
        if (hr == S_OK && inserted && SUCCEEDED(inserted->Collapse(cookie, TF_ANCHOR_END))) {
            TF_SELECTION caret{inserted.Get(), {TF_AE_NONE, FALSE}};
            context->SetSelection(cookie, 1, &caret);
        }
        if (hr == S_OK && !before.empty() && keyboardProfile() == before)
            InterlockedExchange(&result.data->keyboardUnchanged, 1);
        return hr;
    }
};

class __declspec(uuid("3bd4a540-8095-42e4-a607-8463971a41b2")) SpeechProbe final :
        public RuntimeClass<Classic, ITfTextInputProcessor> {
public:
    STDMETHODIMP Activate(ITfThreadMgr* manager, TfClientId client) override {
        if (manager_) return E_UNEXPECTED;
        className_ = receiverClass(GetCurrentThreadId());
        WNDCLASSW wc{};
        wc.hInstance = reinterpret_cast<HINSTANCE>(&__ImageBase);
        wc.lpfnWndProc = receive;
        wc.lpszClassName = className_.c_str();
        if (!RegisterClassW(&wc)) return HRESULT_FROM_WIN32(GetLastError());
        receiver_ = CreateWindowExW(0, className_.c_str(), L"", 0, 0, 0, 0, 0, HWND_MESSAGE,
            nullptr, wc.hInstance, this);
        if (!receiver_) {
            HRESULT hr = HRESULT_FROM_WIN32(GetLastError());
            UnregisterClassW(className_.c_str(), wc.hInstance);
            return hr;
        }
        manager_ = manager;
        client_ = client;
        return S_OK;
    }

    STDMETHODIMP Deactivate() override {
        if (receiver_) {
            DestroyWindow(receiver_);
            receiver_ = nullptr;
            UnregisterClassW(className_.c_str(), reinterpret_cast<HINSTANCE>(&__ImageBase));
        }
        manager_.Reset();
        return S_OK;
    }

private:
    static LRESULT CALLBACK receive(HWND hwnd, UINT message, WPARAM w, LPARAM l) {
        if (message == WM_NCCREATE)
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(reinterpret_cast<CREATESTRUCTW*>(l)->lpCreateParams));
        if (message == trialMessage) {
            auto self = reinterpret_cast<SpeechProbe*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
            if (self && self->manager_) self->write(static_cast<DWORD>(w), static_cast<DWORD>(l));
            return 0;
        }
        return DefWindowProcW(hwnd, message, w, l);
    }

    void write(DWORD first, DWORD second) {
        HWND focus = GetFocus();
        if (!focus || GetAncestor(focus, GA_ROOT) != GetForegroundWindow()) return;
        std::wstring request = requestId(focus, first, second);
        Receipt report;
        if (!report.attach(request, false) || InterlockedExchange(&report.data->armed, 0) != 1) return;
        InterlockedIncrement(&report.data->seen);
        ComPtr<ITfDocumentMgr> document;
        auto edit = Make<WriteSample>();
        if (!edit || manager_->GetFocus(&document) != S_OK || !document ||
                document->GetTop(&edit->context) != S_OK || !edit->context) return;
        edit->manager = manager_;
        edit->focus = focus;
        edit->request = request;
        HRESULT result = E_FAIL;
        // This probe never schedules a late write. An editor that denies a synchronous
        // edit is reported as unverified rather than issuing a second write.
        report.data->requestHr = edit->context->RequestEditSession(client_, edit.Get(), TF_ES_SYNC | TF_ES_READWRITE, &result);
        report.data->sessionHr = result;
    }

    ComPtr<ITfThreadMgr> manager_;
    std::wstring className_;
    HWND receiver_{};
    TfClientId client_ = TF_CLIENTID_NULL;
};

CoCreatableClass(SpeechProbe);

STDAPI DllGetClassObject(REFCLSID clsid, REFIID iid, void** out) {
    return Module<InProc>::GetModule().GetClassObject(clsid, iid, out);
}

STDAPI DllCanUnloadNow() {
    return Module<InProc>::GetModule().GetObjectCount() ? S_FALSE : S_OK;
}
