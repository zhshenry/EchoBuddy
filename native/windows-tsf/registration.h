#pragma once
#include "channel.h"
#include <msctf.h>
#include <thread>
#include <wrl/client.h>

namespace speech {
inline constexpr LANGID languages[]{0x0804, 0x0409};
inline void activateSpeechProfile(LANGID language) {
    Microsoft::WRL::ComPtr<ITfThreadMgr> manager;
    TfClientId client{};
    if (FAILED(CoCreateInstance(CLSID_TF_ThreadMgr, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&manager))) ||
        FAILED(manager->Activate(&client))) return;
    Microsoft::WRL::ComPtr<ITfInputProcessorProfileMgr> profiles;
    if (SUCCEEDED(CoCreateInstance(CLSID_TF_InputProcessorProfiles, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&profiles)))) {
        TF_INPUTPROCESSORPROFILE active{}, profile{};
        const bool otherSpeech = profiles->GetActiveProfile(GUID_TFCAT_TIP_SPEECH, &active) == S_OK && active.clsid != serviceId;
        if (!otherSpeech && profiles->GetProfile(TF_PROFILETYPE_INPUTPROCESSOR, language, serviceId, profileId, nullptr, &profile) == S_OK &&
            profile.catid == GUID_TFCAT_TIP_SPEECH && !(profile.dwFlags & TF_IPP_FLAG_ACTIVE))
            profiles->ActivateProfile(TF_PROFILETYPE_INPUTPROCESSOR, language, serviceId, profileId, nullptr,
                TF_IPPMF_FORSESSION | TF_IPPMF_ENABLEPROFILE);
    }
    manager->Deactivate();
}
inline void enableForKeyboard(HWND focus) {
    DWORD thread = GetWindowThreadProcessId(focus, nullptr);
    if (!thread || FindWindowExW(HWND_MESSAGE, nullptr, receiverClass(thread).c_str(), nullptr)) return;
    LANGID language = LOWORD(reinterpret_cast<UINT_PTR>(GetKeyboardLayout(thread)));
    if (language != languages[0] && language != languages[1]) return;
    // UI Automation uses the helper's MTA. TSF activation belongs to its own apartment.
    std::thread([language] {
        if (SUCCEEDED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED))) {
            activateSpeechProfile(language);
            CoUninitialize();
        }
    }).join();
}
}
