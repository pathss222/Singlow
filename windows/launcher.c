#define UNICODE
#define _UNICODE
#include <windows.h>
#include <wchar.h>

int WINAPI wWinMain(HINSTANCE h, HINSTANCE prev, LPWSTR arg, int show) {
    WCHAR folder[32768], exe[32768], command[] = L"pythonw.exe -B desktop.py";
    DWORD count=GetModuleFileNameW(NULL,folder,32768);
    if (!count || count>32680) return 1;
    WCHAR* slash=wcsrchr(folder,L'\\');
    if(!slash) return 1;
    wcscpy(slash,L"\\runtime");
    wcscpy(exe,folder);
    wcscat(exe,L"\\pythonw.exe");
    STARTUPINFOW si = {0};
    PROCESS_INFORMATION pi = {0};
    si.cb=sizeof(si);
    if(!CreateProcessW(exe,command,NULL,NULL,FALSE,0,NULL,folder,&si,&pi)) {
        MessageBoxW(NULL,L"ZIP 파일을 모두 압축 해제한 다음 Singlow.exe를 실행해 주세요.",L"Singlow",MB_OK|MB_ICONERROR);
        return 1;
    }
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return 0;
}
