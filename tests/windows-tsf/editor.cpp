#include "../../native/windows-tsf/registration.h"
#include <richedit.h>
#include <wrl/client.h>
#include <cstdio>
using Microsoft::WRL::ComPtr;

static void pump(DWORD duration) {
    const auto end = GetTickCount64() + duration;
    do {
        MSG msg;
        while (PeekMessageW(&msg,nullptr,0,0,PM_REMOVE)) { TranslateMessage(&msg); DispatchMessageW(&msg); }
        if (GetTickCount64() >= end) break;
        MsgWaitForMultipleObjectsEx(0,nullptr,5,QS_ALLINPUT,MWMO_INPUTAVAILABLE);
    } while (true);
}

struct Broker {
    HANDLE input{}, output{}, process{};
    ~Broker() {
        if (input) CloseHandle(input);
        if (process) { if (WaitForSingleObject(process,500) == WAIT_TIMEOUT) TerminateProcess(process,2); CloseHandle(process); }
        if (output) CloseHandle(output);
    }
    bool start(const std::wstring& path, DWORD desktopOwner) {
        SECURITY_ATTRIBUTES sa{sizeof(sa),nullptr,TRUE}; HANDLE r{},w{};
        if (!CreatePipe(&r,&input,&sa,0) || !CreatePipe(&output,&w,&sa,0)) return false;
        SetHandleInformation(input,HANDLE_FLAG_INHERIT,0); SetHandleInformation(output,HANDLE_FLAG_INHERIT,0);
        STARTUPINFOW si{sizeof(si)}; si.dwFlags = STARTF_USESTDHANDLES; si.hStdInput=r; si.hStdOutput=w; si.hStdError=w;
        PROCESS_INFORMATION pi{};
        auto args = L"\"" + path + L"\" " + std::to_wstring(desktopOwner) + L" --only-target " + std::to_wstring(GetCurrentProcessId());
        bool ok = CreateProcessW(path.c_str(),args.data(),nullptr,nullptr,TRUE,CREATE_NO_WINDOW,nullptr,nullptr,&si,&pi) != FALSE;
        CloseHandle(r); CloseHandle(w);
        if (ok) { process = pi.hProcess; CloseHandle(pi.hThread); }
        return ok;
    }
    std::string ask(std::string command) {
        command += '\n';
        DWORD n{}; if (!WriteFile(input,command.data(),static_cast<DWORD>(command.size()),&n,nullptr)) return "pipe-error";
        std::string reply;
        const auto deadline = GetTickCount64() + 7500;
        do {
            pump(5);
            if (!PeekNamedPipe(output,nullptr,0,nullptr,&n,nullptr)) return "closed";
            while (n--) { char c{}; DWORD got{}; if (!ReadFile(output,&c,1,&got,nullptr)) return "closed";
                if (c=='\n') return reply;
                if (c!='\r') reply.push_back(c);
            }
        } while (GetTickCount64() < deadline);
        return "timeout";
    }
};

static std::string message(const std::wstring& text) {
    constexpr char digits[]="0123456789abcdef";
    std::string out="insert ";
    for (wchar_t c : text) for (unsigned shift : {4,0,12,8}) out += digits[(c>>shift)&15];
    return out;
}

static std::wstring keyboard() {
    ComPtr<ITfInputProcessorProfileMgr> p; TF_INPUTPROCESSORPROFILE k{};
    if (FAILED(CoCreateInstance(CLSID_TF_InputProcessorProfiles,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&p))) ||
        p->GetActiveProfile(GUID_TFCAT_TIP_KEYBOARD,&k)!=S_OK) return {};
    return std::to_wstring(k.langid) + speech::guid(k.clsid) + speech::guid(k.guidProfile) + std::to_wstring(reinterpret_cast<UINT_PTR>(k.hkl));
}

int wmain(int argc,wchar_t** argv) {
    if (argc < 2) return 2;
    if (FAILED(OleInitialize(nullptr))) return 2;
    wchar_t binary[32768]{}; GetModuleFileNameW(nullptr,binary,ARRAYSIZE(binary));
    auto dir=std::wstring(binary); dir.resize(dir.find_last_of(L'\\')+1);
    ComPtr<ITfThreadMgr> mgr; TfClientId hostId{};
    if (FAILED(CoCreateInstance(CLSID_TF_ThreadMgr,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&mgr))) || FAILED(mgr->Activate(&hostId))) return 2;
    LoadLibraryW(L"msftedit.dll");
    HWND root=CreateWindowExW(0,L"STATIC",L"EchoBuddy TSF acceptance",WS_OVERLAPPEDWINDOW,20,20,380,160,nullptr,nullptr,nullptr,nullptr);
    HWND first=CreateWindowExW(0,MSFTEDIT_CLASS,L"左右",WS_CHILD|WS_VISIBLE|ES_MULTILINE,4,4,300,44,root,nullptr,nullptr,nullptr);
    HWND second=CreateWindowExW(0,MSFTEDIT_CLASS,L"另一个草稿",WS_CHILD|WS_VISIBLE|ES_MULTILINE,4,55,300,44,root,nullptr,nullptr,nullptr);
    ShowWindow(root, SW_SHOW); SetForegroundWindow(root); SetActiveWindow(root); SetFocus(first); pump(180);
    auto editorText=[](HWND e){ wchar_t text[256]{}; GetWindowTextW(e,text,ARRAYSIZE(text)); return std::wstring(text); };
    if (GetForegroundWindow()!=root || GetFocus()!=first) {
        puts("Waiting for the test editor to receive focus."); fflush(stdout);
        for (int i=0;i<200 && GetForegroundWindow()!=root;++i) pump(100);
        if (GetForegroundWindow()!=root) return 2;
        SetFocus(first);
    }
    HMODULE library=LoadLibraryExW((dir+L"echo-speech.dll").c_str(),nullptr,LOAD_WITH_ALTERED_SEARCH_PATH);
    using Factory=HRESULT(STDAPICALLTYPE*)(REFCLSID,REFIID,void**);
    auto factory=library?reinterpret_cast<Factory>(GetProcAddress(library,"DllGetClassObject")):nullptr;
    ComPtr<IClassFactory> classes; ComPtr<ITfTextInputProcessor> service; ComPtr<ITfClientId> clients; TfClientId id{};
    if (!factory || FAILED(factory(speech::serviceId,IID_PPV_ARGS(&classes))) || FAILED(classes->CreateInstance(nullptr,IID_PPV_ARGS(&service))) ||
        FAILED(mgr.As(&clients)) || FAILED(clients->GetClientId(speech::serviceId,&id)) || FAILED(service->Activate(mgr.Get(),id))) return 2;
    Broker broker;
    if (!broker.start(dir+L"echo-input.exe",wcstoul(argv[1],nullptr,10))) return 2;
    int failures=0;
    auto check=[&](const char* label,bool pass){ printf("%s=%s\n",label,pass?"pass":"FAIL"); fflush(stdout); failures+=!pass; };
    auto expect=[&](const char* label,std::string cmd,const char* wanted){
        const auto reply=broker.ask(std::move(cmd)); printf("%s reply=%s ",label,reply.c_str()); check(label,reply==wanted); return reply==wanted; };
    const auto previousClipboard=GetClipboardSequenceNumber();
    const auto originalKeyboard=keyboard();
    SendMessageW(first,EM_SETSEL,1,1); pump(120);
    std::wstring spoken=L"周四 3 点 review，收到。";
    if (!expect("capture","capture","captured-tsf")) return 3;
    expect("actual_transcript",message(spoken),"written-tsf");
    check("buffer_once",editorText(first)==L"左"+spoken+L"右");
    expect("no_replay",message(spoken),"moved");
    expect("range_capture","capture","captured-tsf");
    SendMessageW(first,EM_SETSEL,0,0); pump(60);
    expect("moved_caret",message(L"不能出现"),"moved-range");
    expect("field_capture","capture","captured-tsf");
    SetFocus(second); pump(80);
    expect("moved_field",message(L"不能出现"),"moved-focus");
    check("other_field_preserved",editorText(second)==L"另一个草稿");
    SendMessageW(second,EM_SETREADONLY,TRUE,0); pump(50);
    expect("read_only","capture","unavailable");
    SetFocus(first); SendMessageW(first,EM_SETSEL,0,1); pump(80);
    expect("selection_capture","capture","captured-tsf");
    expect("selection_write",message(L"前"),"written-tsf");
    check("selection_replaced_once",editorText(first)==L"前"+spoken+L"右");
    for (int i=0; i<20; ++i) {
        SendMessageW(first,EM_SETSEL,0,1);
        if (!expect("repeat_capture","capture","captured-tsf") ||
            !expect("repeat_write",message(i%2 ? L"前" : L"后"),"written-tsf")) break;
    }
    check("repeat_buffer",editorText(first)==L"前"+spoken+L"右");
    service->Deactivate();
    SendMessageW(first,EM_SETSEL,0,0); pump(80);
    expect("legacy_capture","capture","captured");
    expect("legacy_write",message(L"回退"),"written");
    check("fallback_once",editorText(first)==L"回退前"+spoken+L"右");
    check("clipboard_unchanged",GetClipboardSequenceNumber()==previousClipboard);
    check("keyboard_unchanged",!originalKeyboard.empty() && originalKeyboard==keyboard());
    DestroyWindow(root); mgr->Deactivate();
    return failures?1:0;
}
