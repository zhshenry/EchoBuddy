#include "probe.h"
#include <richedit.h>
#include <cstdio>
#include <cwchar>

static bool ok(const wchar_t* stage, HRESULT hr) {
    wprintf(L"%ls 0x%08lX\n", stage, static_cast<unsigned long>(hr));
    return hr == S_OK;
}

static void pump(DWORD millis) {
    ULONGLONG deadline = GetTickCount64() + millis;
    do {
        MSG message;
        while (PeekMessageW(&message, nullptr, 0, 0, PM_REMOVE)) {
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
        auto now = GetTickCount64();
        if (now >= deadline) break;
        MsgWaitForMultipleObjectsEx(0, nullptr, static_cast<DWORD>(deadline - now), QS_ALLINPUT, MWMO_INPUTAVAILABLE);
    } while (true);
}

struct Trial {
    std::wstring request;
    DWORD thread{}, nonce1{}, nonce2{};
    Receipt receipt;
    ~Trial() { if (receipt.data) InterlockedExchange(&receipt.data->armed, 0); }
    bool init(HWND focus) {
        GUID nonce{};
        thread = GetWindowThreadProcessId(focus, nullptr);
        if (!thread || FAILED(CoCreateGuid(&nonce))) return false;
        nonce1 = nonce.Data1;
        nonce2 = MAKELONG(nonce.Data2, nonce.Data3);
        request = requestId(focus, nonce1, nonce2);
        return receipt.attach(request, true);
    }
    bool send() const {
        HWND receiver = FindWindowExW(HWND_MESSAGE, nullptr, receiverClass(thread).c_str(), nullptr);
        if (!receiver || GetWindowThreadProcessId(receiver, nullptr) != thread) {
            wprintf(L"speech_service_receiver_absent\n");
            return false;
        }
        return PostMessageW(receiver, trialMessage, nonce1, nonce2) != FALSE;
    }
};

static void state(const Trial& trial) {
    const auto& r = *trial.receipt.data;
    wprintf(L"service_received=%ld edit_callbacks=%ld request=0x%08lX session=0x%08lX insert=0x%08lX keyboard_profile_unchanged=%ld\n",
        r.seen, r.editEntered, r.requestHr, r.sessionHr, r.insertHr, r.keyboardUnchanged);
}

static void keyboardInfo(ITfInputProcessorProfileMgr* profiles) {
    TF_INPUTPROCESSORPROFILE p{};
    if (ok(L"keyboard_profile", profiles->GetActiveProfile(GUID_TFCAT_TIP_KEYBOARD, &p)))
        wprintf(L"keyboard_clsid=%ls keyboard_profile=%ls language=0x%04x\n",
            guidText(p.clsid).c_str(), guidText(p.guidProfile).c_str(), p.langid);
}

static unsigned receiverCount() {
    unsigned count = 0;
    HWND window = nullptr;
    while ((window = FindWindowExW(HWND_MESSAGE, window, nullptr, nullptr)) != nullptr) {
        wchar_t name[128]{};
        if (GetClassNameW(window, name, ARRAYSIZE(name)) &&
                receiverClass(GetWindowThreadProcessId(window, nullptr)) == name) ++count;
    }
    return count;
}

static std::wstring windowText(HWND window) {
    wchar_t text[160]{};
    GetWindowTextW(window, text, ARRAYSIZE(text));
    return text;
}

static bool editorTests(ITfThreadMgr* manager) {
    if (!LoadLibraryW(L"msftedit.dll")) return false;
    WNDCLASSW wc{};
    wc.lpfnWndProc = DefWindowProcW;
    wc.hInstance = GetModuleHandleW(nullptr);
    wc.lpszClassName = L"EchoBuddy.TsfProbe.Editor";
    if (!RegisterClassW(&wc)) return false;
    HWND window = CreateWindowExW(0, wc.lpszClassName, L"EchoBuddy TSF test", WS_OVERLAPPEDWINDOW,
        40, 40, 410, 180, nullptr, nullptr, GetModuleHandleW(nullptr), nullptr);
    struct CloseWindowOnExit { HWND window; ~CloseWindowOnExit() { DestroyWindow(window); } } close{window};
    HWND first = CreateWindowExW(0, MSFTEDIT_CLASS, L"左右", WS_CHILD | WS_VISIBLE | ES_MULTILINE,
        6, 6, 340, 40, window, nullptr, GetModuleHandleW(nullptr), nullptr);
    HWND second = CreateWindowExW(0, MSFTEDIT_CLASS, L"其他", WS_CHILD | WS_VISIBLE | ES_MULTILINE,
        6, 55, 340, 40, window, nullptr, GetModuleHandleW(nullptr), nullptr);
    if (!window || !first || !second) return false;
    for (HWND field : {first, second}) SendMessageW(field, EM_SETEDITSTYLE, SES_USECTF, SES_USECTF);
    ShowWindow(window, SW_SHOW);
    SetForegroundWindow(window);
    SetActiveWindow(window);
    SetFocus(first);
    pump(180);
    if (GetForegroundWindow() != window || GetFocus() != first) {
        wprintf(L"fixture_foreground=%d field_has_focus=%d\n", GetForegroundWindow() == window, GetFocus() == first);
        return false;
    }
    ComPtr<ITfDocumentMgr> document;
    ComPtr<ITfContext> context;
    if (!ok(L"editor_document", manager->GetFocus(&document)) || !document ||
            !ok(L"editor_context", document->GetTop(&context)) || !context) return false;
    SendMessageW(first, EM_SETSEL, 1, 1);
    DWORD clipboardBefore = GetClipboardSequenceNumber();
    Trial trial;
    if (!trial.init(first) || !trial.send()) return false;
    pump(250);
    state(trial);
    bool inserted = windowText(first) == std::wstring(L"左") + sample + L"右";
    if (!trial.send()) return false;
    pump(140);
    bool once = windowText(first) == std::wstring(L"左") + sample + L"右";

    Trial moved;
    if (!moved.init(first)) return false;
    SetFocus(second);
    pump(80);
    if (!moved.send()) return false;
    pump(140);
    bool stayed = !moved.receipt.data->seen && windowText(second) == L"其他" &&
        windowText(first) == std::wstring(L"左") + sample + L"右";
    SendMessageW(second, EM_SETREADONLY, TRUE, 0);
    Trial readonly;
    if (!readonly.init(second) || !readonly.send()) return false;
    pump(140);
    bool protectedField = readonly.receipt.data->seen && readonly.receipt.data->insertHr != S_OK && windowText(second) == L"其他";
    bool clipboard = clipboardBefore == GetClipboardSequenceNumber();
    wprintf(L"insert_at_caret=%d once_after_replay=%d moved_field_preserved=%d readonly_preserved=%d clipboard_unchanged=%d\n",
        inserted, once, stayed, protectedField, clipboard);
    const auto& r = *trial.receipt.data;
    return r.insertHr == S_OK && r.keyboardUnchanged && r.editEntered == 1 && inserted && once && stayed && protectedField && clipboard;
}

static int fixture(ITfThreadMgr* manager, ITfInputProcessorProfileMgr* profiles, bool direct) {
    ComPtr<ITfTextInputProcessor> service;
    if (direct) {
        // Positive control only. This does not test Windows activating a Speech TIP.
        ComPtr<ITfClientId> clients;
        TfClientId serviceClient{};
        if (!ok(L"fixture_com_service", CoCreateInstance(serviceId, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&service))) ||
                FAILED(manager->QueryInterface(IID_PPV_ARGS(&clients))) ||
                !ok(L"fixture_client", clients->GetClientId(serviceId, &serviceClient)) ||
                !ok(L"fixture_direct_activate", service->Activate(manager, serviceClient))) return 2;
    }
    const bool pass = editorTests(manager);
    if (service) service->Deactivate();
    keyboardInfo(profiles);
    return pass ? 0 : 2;
}

static bool hasSpeechCategory(ITfCategoryMgr* categories) {
    ComPtr<IEnumGUID> items;
    if (categories->EnumCategoriesInItem(serviceId, &items) != S_OK || !items) return false;
    GUID category{};
    while (items->Next(1, &category, nullptr) == S_OK) if (category == GUID_TFCAT_TIP_SPEECH) return true;
    return false;
}

static constexpr LANGID trialLanguage = 0x0804;

static int installedProfile(const wchar_t* action, ITfInputProcessorProfileMgr* profiles) {
    ComPtr<ITfCategoryMgr> categories;
    if (FAILED(CoCreateInstance(CLSID_TF_CategoryMgr, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&categories)))) return 2;
    TF_INPUTPROCESSORPROFILE profile{};
    HRESULT found = profiles->GetProfile(TF_PROFILETYPE_INPUTPROCESSOR, trialLanguage, serviceId, profileId, nullptr, &profile);
    if (wcscmp(action, L"install-profile") == 0) {
        if (found == S_OK || hasSpeechCategory(categories.Get())) {
            wprintf(L"probe_registration_already_exists\n");
            return 2;
        }
        if (!ok(L"register_speech_category", categories->RegisterCategory(serviceId, GUID_TFCAT_TIP_SPEECH, serviceId))) return 2;
        constexpr wchar_t title[] = L"EchoBuddy TSF trial";
        if (ok(L"register_disabled_profile", profiles->RegisterProfile(serviceId, trialLanguage, profileId, title,
                ARRAYSIZE(title) - 1, nullptr, 0, 0, nullptr, 0, FALSE, 0))) return 0;
        ok(L"undo_speech_category", categories->UnregisterCategory(serviceId, GUID_TFCAT_TIP_SPEECH, serviceId));
        return 2;
    }
    if (wcscmp(action, L"remove-profile") == 0) {
        if (found == S_OK) {
            ComPtr<ITfInputProcessorProfiles> registration;
            if (FAILED(profiles->QueryInterface(IID_PPV_ARGS(&registration))) ||
                    !ok(L"remove_trial_service", registration->Unregister(serviceId))) return 2;
        }
        if (hasSpeechCategory(categories.Get()) &&
                !ok(L"remove_category", categories->UnregisterCategory(serviceId, GUID_TFCAT_TIP_SPEECH, serviceId))) return 2;
        return 0;
    }
    if (wcscmp(action, L"disable") == 0) {
        HRESULT disabled = S_OK;
        if (found == S_OK) {
            if (profile.catid != GUID_TFCAT_TIP_SPEECH) return 2;
            disabled = profiles->DeactivateProfile(TF_PROFILETYPE_INPUTPROCESSOR, trialLanguage,
                serviceId, profileId, nullptr, TF_IPPMF_FORSESSION | TF_IPPMF_DISABLEPROFILE);
            ok(L"deactivate_own_profile", disabled);
        }
        HRESULT released = profiles->ReleaseInputProcessor(serviceId, TF_RIP_FLAG_FREEUNUSEDLIBRARIES);
        ok(L"release_probe", released);
        return FAILED(disabled) || FAILED(released) ? 2 : 0;
    }
    if (found != S_OK || profile.catid != GUID_TFCAT_TIP_SPEECH || !hasSpeechCategory(categories.Get())) {
        wprintf(L"registered_speech_profile_not_confirmed hr=0x%08lX category=%ls\n", found, guidText(profile.catid).c_str());
        return 2;
    }
    ComPtr<ITfInputProcessorProfiles> languages;
    ComPtr<IEnumTfLanguageProfiles> all;
    if (FAILED(profiles->QueryInterface(IID_PPV_ARGS(&languages))) ||
            FAILED(languages->EnumLanguageProfiles(trialLanguage, &all))) return 2;
    TF_LANGUAGEPROFILE item{};
    while (all->Next(1, &item, nullptr) == S_OK) {
        if (item.catid == GUID_TFCAT_TIP_SPEECH && item.fActive && item.clsid != serviceId) {
            wprintf(L"another_speech_service_is_active\n");
            return 2;
        }
    }
    return ok(L"enable_probe_for_session", profiles->ActivateProfile(TF_PROFILETYPE_INPUTPROCESSOR, trialLanguage,
        serviceId, profileId, nullptr, TF_IPPMF_FORSESSION | TF_IPPMF_ENABLEPROFILE)) ? 0 : 2;
}

static int run(wchar_t** argv) {
    ComPtr<ITfThreadMgr> manager;
    ComPtr<ITfInputProcessorProfileMgr> profiles;
    TfClientId client{};
    if (!ok(L"thread_manager", CoCreateInstance(CLSID_TF_ThreadMgr, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&manager))) ||
            !ok(L"thread_activate", manager->Activate(&client)) ||
            !ok(L"profiles", CoCreateInstance(CLSID_TF_InputProcessorProfiles, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&profiles)))) return 2;
    struct Deactivate { ITfThreadMgr* m; ~Deactivate() { m->Deactivate(); } } cleanup{manager.Get()};
    keyboardInfo(profiles.Get());
    if (wcscmp(argv[1], L"install-profile") == 0 || wcscmp(argv[1], L"remove-profile") == 0 ||
            wcscmp(argv[1], L"enable") == 0 || wcscmp(argv[1], L"disable") == 0)
        return installedProfile(argv[1], profiles.Get());
    if (wcscmp(argv[1], L"status") == 0) {
        TF_INPUTPROCESSORPROFILE active{};
        HRESULT hr = profiles->GetProfile(TF_PROFILETYPE_INPUTPROCESSOR, trialLanguage, serviceId, profileId, nullptr, &active);
        wprintf(L"probe_profile_hr=0x%08lX category=%ls flags=0x%lX\n", hr, guidText(active.catid).c_str(), active.dwFlags);
        wprintf(L"active_probe_receivers=%u\n", receiverCount());
        return 0;
    }
    if (wcscmp(argv[1], L"local-profile") == 0 || wcscmp(argv[1], L"category-trial") == 0) {
        ComPtr<ITfCategoryMgr> categories;
        bool addedCategory = false;
        if (wcscmp(argv[1], L"category-trial") == 0) {
            if (FAILED(CoCreateInstance(CLSID_TF_CategoryMgr, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&categories)))) return 2;
            if (!hasSpeechCategory(categories.Get())) {
                if (!ok(L"register_speech_category", categories->RegisterCategory(serviceId, GUID_TFCAT_TIP_SPEECH, serviceId))) return 2;
                addedCategory = true;
            }
        }
        struct RemoveCategory {
            ITfCategoryMgr* categories; bool added;
            ~RemoveCategory() {
                if (added) ok(L"remove_temporary_category", categories->UnregisterCategory(serviceId, GUID_TFCAT_TIP_SPEECH, serviceId));
            }
        } remove{categories.Get(), addedCategory};
        LANGID lang = LOWORD(reinterpret_cast<UINT_PTR>(GetKeyboardLayout(0)));
        constexpr wchar_t label[] = L"EchoBuddy TSF probe";
        if (!ok(L"register_process_profile", profiles->RegisterProfile(serviceId, lang, profileId,
                label, ARRAYSIZE(label)-1, nullptr, 0, 0, nullptr, 0, TRUE, TF_RP_LOCALPROCESS))) return 2;
        TF_INPUTPROCESSORPROFILE profile{};
        int result = 2;
        if (ok(L"read_process_profile", profiles->GetProfile(TF_PROFILETYPE_INPUTPROCESSOR, lang,
                serviceId, profileId, nullptr, &profile))) {
            wprintf(L"process_profile_category=%ls speech_category=%d\n", guidText(profile.catid).c_str(),
                profile.catid == GUID_TFCAT_TIP_SPEECH);
            if (profile.catid == GUID_TFCAT_TIP_SPEECH && ok(L"activate_process_speech",
                    profiles->ActivateProfile(TF_PROFILETYPE_INPUTPROCESSOR, lang, serviceId, profileId, nullptr, 0))) {
                result = fixture(manager.Get(), profiles.Get(), false);
                ok(L"deactivate_process_speech", profiles->DeactivateProfile(TF_PROFILETYPE_INPUTPROCESSOR, lang, serviceId, profileId, nullptr, 0));
            }
        }
        if (!ok(L"unregister_process_profile", profiles->UnregisterProfile(serviceId, lang, profileId, TF_URP_LOCALPROCESS))) return 2;
        return result;
    }
    if (wcscmp(argv[1], L"fixture-direct") == 0 || wcscmp(argv[1], L"fixture-system") == 0)
        return fixture(manager.Get(), profiles.Get(), wcscmp(argv[1], L"fixture-direct") == 0);
    return 1;
}

static int sendToTarget(int argc, wchar_t** argv) {
    if (wcscmp(argv[1], L"send") != 0 || (argc != 3 && !(argc == 4 && wcscmp(argv[3], L"--now") == 0))) return 1;
    wchar_t* end = nullptr;
    DWORD expected = wcstoul(argv[2], &end, 10);
    if (!expected || *end) return 1;
    if (argc == 3) {
        wprintf(L"Focus an empty draft in the chosen app in the next five seconds.\n");
        fflush(stdout);
        pump(5000);
    }
    GUITHREADINFO info{sizeof(info)};
    DWORD rootPid{}, fieldPid{};
    HWND foreground = GetForegroundWindow();
    GetWindowThreadProcessId(foreground, &rootPid);
    if (!GetGUIThreadInfo(0, &info) || !info.hwndFocus ||
            !GetWindowThreadProcessId(info.hwndFocus, &fieldPid) || (expected != rootPid && expected != fieldPid) ||
            GetAncestor(info.hwndFocus, GA_ROOT) != foreground) {
        wprintf(L"selected_app_is_not_focused expected_root=%d expected_field=%d has_focus=%d same_root=%d\n",
            rootPid == expected, fieldPid == expected, info.hwndFocus != nullptr,
            info.hwndFocus && GetAncestor(info.hwndFocus, GA_ROOT) == foreground);
        return 2;
    }
    DWORD clipboard = GetClipboardSequenceNumber();
    Trial trial;
    if (!trial.init(info.hwndFocus) || !trial.send()) return 2;
    pump(1200);
    state(trial);
    bool sameClipboard = clipboard == GetClipboardSequenceNumber();
    wprintf(L"clipboard_sequence_unchanged=%d\n", sameClipboard);
    return trial.receipt.data->insertHr == S_OK && trial.receipt.data->keyboardUnchanged && sameClipboard ? 0 : 2;
}

int wmain(int argc, wchar_t** argv) {
    if (argc < 2) {
        wprintf(L"tsf-probe status | local-profile | fixture-direct | fixture-system | send <target-pid>\n");
        return 1;
    }
    if (wcscmp(argv[1], L"send") == 0) return sendToTarget(argc, argv);
    if (FAILED(OleInitialize(nullptr))) return 2;
    int result = run(argv);
    OleUninitialize();
    return result;
}
