// Cooperative positive control for our own Electron browser process only.
#include "probe.h"
#include <node_api.h>
#include <cstdio>

extern "C" IMAGE_DOS_HEADER __ImageBase;

NAPI_MODULE_INIT() {
    wchar_t path[MAX_PATH];
    DWORD len = GetModuleFileNameW(reinterpret_cast<HMODULE>(&__ImageBase), path, ARRAYSIZE(path));
    if (!len || len >= ARRAYSIZE(path)) {
        napi_throw_error(env, nullptr, "Cannot locate the fixture manifest");
        return nullptr;
    }
    auto manifest = std::wstring(path).substr(0, std::wstring(path).find_last_of(L'\\') + 1) + L"tsf-probe.exe";
    ACTCTXW desc{sizeof(desc)};
    desc.dwFlags = ACTCTX_FLAG_RESOURCE_NAME_VALID;
    desc.lpSource = manifest.c_str();
    desc.lpResourceName = MAKEINTRESOURCEW(1);
    HANDLE activation = CreateActCtxW(&desc);
    ULONG_PTR cookie{};
    if (activation == INVALID_HANDLE_VALUE || !ActivateActCtx(activation, &cookie)) {
        if (activation != INVALID_HANDLE_VALUE) ReleaseActCtx(activation);
        napi_throw_error(env, nullptr, "Cannot activate the fixture manifest");
        return nullptr;
    }
    ComPtr<ITfTextInputProcessor> service;
    HRESULT hr = CoCreateInstance(serviceId, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&service));
    DeactivateActCtx(0, cookie);
    ReleaseActCtx(activation);

    auto getManager = reinterpret_cast<decltype(&TF_GetThreadMgr)>(
        GetProcAddress(GetModuleHandleW(L"msctf.dll"), "TF_GetThreadMgr"));
    ComPtr<ITfThreadMgr> manager;
    if (SUCCEEDED(hr)) hr = getManager ? getManager(&manager) : E_NOINTERFACE;
    if (SUCCEEDED(hr) && !manager) hr = TF_E_NOSERVICE;
    ComPtr<ITfClientId> clients;
    if (SUCCEEDED(hr)) hr = manager.As(&clients);
    TfClientId client{};
    if (SUCCEEDED(hr)) hr = clients->GetClientId(serviceId, &client);
    if (SUCCEEDED(hr)) hr = service->Activate(manager.Get(), client);
    if (FAILED(hr)) {
        char message[100];
        sprintf_s(message, "Chromium fixture activation failed: 0x%08lX", hr);
        napi_throw_error(env, nullptr, message);
        return nullptr;
    }
    if (napi_add_env_cleanup_hook(env, [](void* object) {
            auto probe = static_cast<ITfTextInputProcessor*>(object);
            probe->Deactivate();
            probe->Release();
        }, service.Get()) != napi_ok) {
        service->Deactivate();
        napi_throw_error(env, nullptr, "Cannot register fixture cleanup");
        return nullptr;
    }
    service.Detach();
    return exports;
}
