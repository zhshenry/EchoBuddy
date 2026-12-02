#include "registration.h"
using namespace speech;
using Microsoft::WRL::ComPtr;
extern "C" IMAGE_DOS_HEADER __ImageBase;

static HRESULT registerService(bool install) {
    wchar_t path[32768]{};
    DWORD length = GetModuleFileNameW(reinterpret_cast<HMODULE>(&__ImageBase),path,ARRAYSIZE(path));
    if (!length || length == ARRAYSIZE(path)) return E_FAIL;
    const auto cls = L"SOFTWARE\\Classes\\CLSID\\" + guid(serviceId);
    const auto server = cls + L"\\InprocServer32";
    if (!install) {
        wchar_t registered[32768]{}; DWORD size = sizeof(registered);
        LSTATUS read = RegGetValueW(HKEY_LOCAL_MACHINE, server.c_str(), nullptr, RRF_RT_REG_SZ, nullptr, registered, &size);
        if (read == ERROR_FILE_NOT_FOUND) return S_OK;
        if (read != ERROR_SUCCESS) return HRESULT_FROM_WIN32(read);
        if (_wcsicmp(path, registered) != 0) return S_OK; // A newer installation owns this class.
    }
    ComPtr<ITfCategoryMgr> categories;
    ComPtr<ITfInputProcessorProfileMgr> profiles;
    HRESULT hr = CoCreateInstance(CLSID_TF_CategoryMgr, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&categories));
    if (FAILED(hr)) return hr;
    hr = CoCreateInstance(CLSID_TF_InputProcessorProfiles, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&profiles));
    if (FAILED(hr)) return hr;
    if (!install) {
        ComPtr<ITfInputProcessorProfiles> registration;
        hr = profiles.As(&registration);
        if (SUCCEEDED(hr)) hr = registration->Unregister(serviceId);
        if (FAILED(hr)) return hr;
        categories->UnregisterCategory(serviceId,GUID_TFCAT_TIP_SPEECH,serviceId);
        LSTATUS status = RegDeleteTreeW(HKEY_LOCAL_MACHINE, cls.c_str());
        return status == ERROR_FILE_NOT_FOUND ? S_OK : HRESULT_FROM_WIN32(status);
    }

    bool created[ARRAYSIZE(languages)]{};
    ComPtr<IEnumGUID> list;
    bool existingCategory = false;
    if (categories->EnumCategoriesInItem(serviceId,&list) == S_OK && list) {
        GUID value{};
        while (list->Next(1,&value,nullptr) == S_OK) if (value == GUID_TFCAT_TIP_SPEECH) existingCategory = true;
    }
    if (!existingCategory && FAILED(hr = categories->RegisterCategory(serviceId,GUID_TFCAT_TIP_SPEECH,serviceId))) return hr;
    for (size_t i = 0; i < ARRAYSIZE(languages); ++i) {
        TF_INPUTPROCESSORPROFILE profile{};
        if (profiles->GetProfile(TF_PROFILETYPE_INPUTPROCESSOR,languages[i],serviceId,profileId,nullptr,&profile) == S_OK &&
            profile.catid == GUID_TFCAT_TIP_SPEECH) continue;
        constexpr wchar_t title[] = L"EchoBuddy Dictation";
        hr = profiles->RegisterProfile(serviceId,languages[i],profileId,title,ARRAYSIZE(title)-1,nullptr,0,0,nullptr,0,TRUE,0);
        if (FAILED(hr)) break;
        created[i] = true;
    }
    if (SUCCEEDED(hr)) {
        HKEY key{}; DWORD disposition{};
        LSTATUS status = RegCreateKeyExW(HKEY_LOCAL_MACHINE,server.c_str(),0,nullptr,0,KEY_SET_VALUE,nullptr,&key,&disposition);
        if (status == ERROR_SUCCESS) {
            constexpr wchar_t model[] = L"Apartment";
            status = RegSetValueExW(key,L"ThreadingModel",0,REG_SZ,reinterpret_cast<const BYTE*>(model),sizeof(model));
            if (status == ERROR_SUCCESS) status = RegSetValueExW(key,nullptr,0,REG_SZ,reinterpret_cast<const BYTE*>(path),(length+1)*sizeof(wchar_t));
            RegCloseKey(key);
            if (status != ERROR_SUCCESS && disposition == REG_CREATED_NEW_KEY) RegDeleteTreeW(HKEY_LOCAL_MACHINE,cls.c_str());
        }
        hr = HRESULT_FROM_WIN32(status);
    }
    if (FAILED(hr)) {
        for (size_t i=0; i<ARRAYSIZE(languages); ++i) if (created[i]) profiles->UnregisterProfile(serviceId,languages[i],profileId,0);
        if (!existingCategory) categories->UnregisterCategory(serviceId,GUID_TFCAT_TIP_SPEECH,serviceId);
    }
    return hr;
}
static HRESULT configure(bool install) {
    HRESULT init = CoInitializeEx(nullptr,COINIT_APARTMENTTHREADED);
    if (FAILED(init) && init != RPC_E_CHANGED_MODE) return init;
    HRESULT result = registerService(install);
    if (SUCCEEDED(init)) CoUninitialize();
    return result;
}
STDAPI DllRegisterServer() { return configure(true); }
STDAPI DllUnregisterServer() { return configure(false); }
