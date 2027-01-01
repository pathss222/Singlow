// Build with MSVC x64, Windows 11 SDK: cl /LD /O2 /MT /EHsc loopback.cpp mmdevapi.lib ole32.lib
#include <windows.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <wrl.h>
#include <vector>
using namespace Microsoft::WRL;
struct Completion final : RuntimeClass<RuntimeClassFlags<ClassicCom>, IActivateAudioInterfaceCompletionHandler, FtmBase> {
    HANDLE ready = CreateEventW(nullptr,FALSE,FALSE,nullptr);
    ComPtr<IAudioClient> client;
    HRESULT result=E_FAIL;
    ~Completion() { CloseHandle(ready); }
    HRESULT STDMETHODCALLTYPE ActivateCompleted(IActivateAudioInterfaceAsyncOperation* op) override {
        ComPtr<IUnknown> obj;
        HRESULT hr=op->GetActivateResult(&result,&obj);
        if(FAILED(hr)) result=hr;
        else if(SUCCEEDED(result)) result=obj.As(&client);
        SetEvent(ready);
        return S_OK;
    }
};
using Sink=int (__stdcall *)(const BYTE*,UINT32);
#define CHECK(expr) do { HRESULT hr=(expr); if(FAILED(hr)) return hr; } while(0)
extern "C" __declspec(dllexport) HRESULT captureApp(DWORD pid,Sink send) {
    CHECK(CoInitializeEx(nullptr,COINIT_MULTITHREADED));
    struct Guard { ~Guard(){ CoUninitialize(); } } guard;
    AUDIOCLIENT_ACTIVATION_PARAMS args{};
    args.ActivationType=AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
    args.ProcessLoopbackParams.TargetProcessId=pid;
    args.ProcessLoopbackParams.ProcessLoopbackMode=PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE;
    PROPVARIANT var{};
    var.vt=VT_BLOB;
    var.blob.cbSize=sizeof(args);
    var.blob.pBlobData=(BYTE*)&args;
    auto cb=Make<Completion>();
    ComPtr<IActivateAudioInterfaceAsyncOperation> op;
    CHECK(ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,__uuidof(IAudioClient),&var,cb.Get(),&op));
    if(WaitForSingleObject(cb->ready,4000)!=WAIT_OBJECT_0) return E_FAIL;
    CHECK(cb->result);
    auto client=cb->client;
    WAVEFORMATEX fmt{WAVE_FORMAT_PCM,2,48000,192000,4,16,0};
    CHECK(client->Initialize(AUDCLNT_SHAREMODE_SHARED,AUDCLNT_STREAMFLAGS_LOOPBACK|AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
        1000000,0,&fmt,nullptr));
    ComPtr<IAudioCaptureClient> input;
    CHECK(client->GetService(IID_PPV_ARGS(&input)));
    CHECK(client->Start());
    while(send(nullptr,0)) {
        UINT32 count=0;
        CHECK(input->GetNextPacketSize(&count));
        if(!count){Sleep(6);continue;}
        BYTE* raw=nullptr;
        DWORD flags=0;
        CHECK(input->GetBuffer(&raw,&count,&flags,nullptr,nullptr));
        int more=send((flags&AUDCLNT_BUFFERFLAGS_SILENT)?nullptr:raw,count);
        CHECK(input->ReleaseBuffer(count));
        if(!more)break;
    }
    return client->Stop();
}
