# Singlow

Windows에서 재생하는 노래의 **원문과 한글 발음**을 화면 아래 투명 자막으로 보여 줍니다. 다음 줄이 작게 대기하다가 노래 시작 0.5초 전에 위로 올라옵니다.

**[Windows 64비트 ZIP 다운로드](https://github.com/pathss222/Singlow/releases/latest/download/Singlow-Windows-x64.zip)**  ·  [릴리스와 소스 코드](https://github.com/pathss222/Singlow/releases)  ·  [전체 사용법](windows/사용법.txt)

## 시작하기

**v1.2.0**부터 재생 앱 연동과 자동 업데이트가 기본으로 켜집니다. Windows 미디어 제어를 지원하는 앱의 재생 위치를 함께 바꿀 수 있습니다. 두 기능은 설정에서 각각 끌 수 있습니다.

기존 사용자는 앱을 종료하고 최신 Windows ZIP을 쓰기 가능한 새 폴더에 풀어 실행하세요. 개인 설정은 유지됩니다. 시작 시 GitHub 최신 정식 릴리스를 확인하고 호환되는 앱 파일의 SHA-256을 검증한 후 다음 실행에 적용합니다. 실행 환경이나 업데이트 모듈이 변경되면 전체 ZIP을 다시 받아야 할 수 있습니다. 자동 업데이트를 끄면 다음 실행부터 새 버전을 확인하지 않습니다.

1. Windows 10 또는 11에서 ZIP을 모두 풀고 `Singlow.exe`를 실행하세요. 같은 폴더의 `runtime`을 유지하세요. Python 설치는 필요 없습니다.
2. 유튜브 등에서 노래를 재생하세요. 앱이 곡과 가사를 찾으면 투명 자막이 자동으로 나타납니다. 메인 창을 최소화해도 자막은 남습니다.
3. 톱니바퀴에서 글자 크기와 색상, 테두리, 그림자, 배경에 따른 대비 조절을 설정하세요. 인식은 상단의 **중지**, 자막은 **자막 숨기기**로 따로 제어합니다.

코드 서명이 없는 초기 버전입니다. 인터넷 연결과 Microsoft Edge WebView2, .NET Framework 4.8이 필요합니다.

## 자동 인식과 싱크

- **커버곡**은 PC 소리와 함께 Windows 재생 제목과 아티스트를 확인합니다. 원곡이 하나로 좁혀지면 해당 가사를 불러옵니다. 동명곡이나 가사가 없는 곡은 찾지 못할 수 있습니다.
- **자동 싱크**는 브라우저가 제공하는 위치와 일시정지, 탐색, 배속을 반영합니다. 위치 정보가 없으면 시간을 추정합니다. 보컬을 감지해 첫 소절과 간주 뒤의 시작 시점을 보정합니다. 악기나 코러스를 보컬로 판단하거나 편곡에서 절을 건너뛰면 오차가 생길 수 있습니다. 진행 막대와 ± 버튼으로 조절할 수 있습니다.
- **한글 발음**은 일본어, 영어, 표준 중국어를 지원합니다. 발음은 실제 가창과 다를 수 있습니다. 검색 메뉴에서 가지고 있는 LRC와 TXT 파일도 열 수 있습니다.

## 데이터 처리

추가 가사 검색이 켜져 있으면 일반 검색에서 찾지 못한 곡명과 가수 정보를 나무위키에 보낼 수 있습니다. 설정에서 끌 수 있습니다. YouTube 링크를 입력하면 공개 영상 제목과 채널명 조회를 위해 영상 ID를 YouTube에 보냅니다. [곡 정보 출처 및 라이선스](catalog-LICENSE.txt)도 참고하세요.

Windows 앱은 마이크를 사용하지 않습니다. 실행 시 기본으로 선택한 출력 장치의 재생음을 분석합니다. 원음은 저장하거나 전송하지 않고 곡 인식용 오디오 지문을 Shazam으로, 가사 검색용 곡명과 아티스트 등 검색어를 LRCLIB으로 보냅니다. 공식 제휴 앱이 아니며 외부 서비스에 따라 인식 결과와 이용 가능 여부가 달라집니다. 자동 싱크를 켜면 자막 재생 중 보컬을 PC에서 계속 분석합니다. 설정에서 시작 시 연속 인식, 커버곡 자동 검색, 자동 싱크를 각각 끌 수 있습니다.

설정은 `%LOCALAPPDATA%\Singlow\captions.json`에 저장됩니다. 모델과 글꼴, 아이콘의 출처 및 사용 조건은 [모델 설명](models/README.md), [Windows 글꼴](windows/Noto-LICENSE.txt), [웹 리소스](public/)에서 확인하세요. Windows 배포본에는 각 라이브러리의 라이선스 파일이 포함되어 있습니다.

## 구조

- desktop.py는 pywebview로 로컬 앱을 열고, 사용자가 선택한 WASAPI 루프백 장치의 재생 소리를 한 번에 8초씩 분석합니다. 기본 설정에서는 앱을 열면 약 25초마다 자동 인식을 시도합니다. 상단의 중지 버튼으로 멈출 수 있고 설정에서 다음 시작 시의 동작을 지정할 수 있습니다.
- media_session.py는 외부 곡의 자막을 재생하는 동안 Windows 미디어 컨트롤에서 재생 상태와 위치를 확인합니다. 별도 스레드가 일시정지, 재생, 탐색과 배속 변경을 감지하여 메인 창과 투명 자막에 반영합니다. 현재 세션의 앱과 제목은 로컬에서 비교합니다. Windows가 상태를 제공하지 않으면 자막은 자체 시계로 진행합니다.
- 커버곡 자동 검색은 Windows 재생 제목과 아티스트에서 추출한 검색어를 LRCLIB에 보냅니다. 커버 표기나 곡명과 가수 단서가 있으면 소리 인식과 함께 검색하고 제목 하나만 있으면 음원 또는 가사 인식 실패 시 길이까지 비교합니다. 재생 위치가 없으면 처음 감지한 시점에서 시간을 추정합니다. 연속 인식 중에는 약 3초 간격으로 제목 변경을 확인하고 이미 연결한 커버곡은 반복 검색하지 않습니다. 구간 생략이나 템포 변화는 자동 보정하지 않습니다.
- vocals.py는 외부 싱크 가사 재생 중 WASAPI 출력을 YAMNet으로 약 200ms마다 로컬 분류합니다. 출력 음성 데이터는 저장하지 않습니다. 인식 버튼과 독립된 간주 자동 대기 설정으로 켜고 끌 수 있습니다. 곡 인식은 같은 출력 스트림을 공유합니다.
- public/interlude.js는 전주나 간주에서 다음 가사 직전에 자막을 대기시킵니다. 보컬이 돌아오면 초과한 간주 시간만큼 기준 시각을 보정합니다. 전체 가사 대조나 음성 인식은 수행하지 않습니다. 보컬이 매우 작거나 악기와 구별되지 않을 때는 오감지가 생길 수 있습니다.
- overlay.py와 layered.py는 화면 하단에 픽셀별 알파값이 있는 자막을 표시합니다. 마우스 입력은 아래 앱에 전달되고 창을 복원하거나 최대화해도 자막이 유지됩니다. 배경 자동 조절이 켜져 있을 때는 자막 영역의 최대 9개 지점에서 밝기를 확인합니다. 화면 정보를 저장하거나 전송하지 않습니다.
- main.py는 ShazamIO에 음원 지문 생성을 맡기고 LRCLIB에서 텍스트 가사를 검색합니다. 외부 서비스 연결과 구간 정보의 품질에 따라 결과가 달라집니다.
- reading.py는 일본어 형태소 사전, CMU 발음 사전, 중국어 병음을 사용해 한글 독음을 만듭니다. 로마자로 적힌 일본어 가사는 음절과 조사 등을 바탕으로 추정해 히라가나와 한글로 표시합니다.
- public/lyrics.js는 LRC 시각을 해석합니다. 자막은 현재 시각을 기준으로 다음 가사 시작 0.5초 전부터 기본 250ms에 걸쳐 위로 움직입니다. 전환 시간은 100~500ms 범위에서 조절합니다.

## 개발 및 검사

Python 3.12에서 가상 환경을 만들고 requirements.txt를 설치합니다. 투명 자막과 보컬 감지 검사에는 Pillow 12.1.1, numpy 1.26.4, ai-edge-litert 2.5.1, ml-dtypes 0.5.4도 필요합니다. Windows에서는 windows/requirements.txt를 사용합니다. Windows 앱은 python desktop.py로 실행합니다. 웹 화면은 python -m uvicorn main:app --port 3000으로 시작합니다. 웹에서는 사용자가 허용한 탭이나 마이크의 8초 분량 PCM 데이터를 앱 서버에 보냅니다.

- python -m unittest discover -s tests -v 로 오디오 처리와 한글 변환을 검사합니다.
- node tests/tracks.mjs, python tests/cover_ui.py 및 python tests/auto_cover_ui.py 로 커버곡 후보, 일본어 우선순위와 로마자 표시를 확인합니다. UI 테스트는 로컬 서버와 모의 미디어 세션을 사용합니다.
- python tests/vocal_ui.py 로 간주 대기, 수동 해제, 일시정지 및 재개를 확인합니다. tests/test_vocals.py는 실제 분류 모델에 배경 잡음과 합성 모음 신호를 넣어 검사합니다.
- python tests/playback_ui.py 로 모의 재생 상태 변경 시 자막 정지, 탐색, 배속, 수동 일시정지를 확인합니다.
- python tests/ui.py 로 로컬 서버의 재생, 자막 전환, 투명 자막 전환, 입력 및 검색을 검사합니다. Playwright 및 Chromium이 필요합니다. Windows 창 API는 대역으로 확인하고 LRCLIB 검색에는 실제 네트워크를 사용합니다.

## Windows x64 배포

Windows용 CPython 3.12.10 embeddable package를 python.zip으로 준비합니다. 새 빌드 디렉터리에 python.zip, Singlow.exe, winlib 폴더를 넣습니다. 아래 명령은 저장소 루트에서 Zig 0.13 및 uv를 사용하는 경우입니다.

```sh
mkdir build
uv pip install --target build/winlib --python-platform x86_64-pc-windows-msvc --python-version 3.12 -r windows/requirements.txt
(cd windows && zig cc -target x86_64-windows-gnu -municode -Wl,--subsystem,windows -Os -s launcher.c launcher.rc -o ../build/Singlow.exe)
python windows/package.py build
```

별도의 Windows x64 환경에서 실제 장치와 Edge WebView2 호환성을 확인하세요. 설치 프로그램이나 자동 시작 등록은 포함하지 않습니다.
