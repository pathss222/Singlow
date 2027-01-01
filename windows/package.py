"""Build a portable zip with pre-staged x64 dependencies, CPython and GUI launcher."""

import argparse
import shutil
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED


def runtime_exclusions(folder, names):
    # CPU interpreter and text rendering only. Keep all licenses and metadata.
    ignore = shutil.ignore_patterns("bin", "__pycache__", "*.pyc", ".lock", "*.whl")
    skipped = ignore(folder, names)
    if Path(folder).name == "ai_edge_litert":
        skipped.update({"tools", "aot", "libLiteRtWebGpuAccelerator.dll"})
    if Path(folder).name == "PIL":
        skipped.update(
            shutil.ignore_patterns("_avif*.pyd", "_webp*.pyd")(folder, names)
        )
    return skipped


def package(build):
    project = Path(__file__).resolve().parents[1]
    app = build / "Singlow"
    runtime = app / "runtime"
    if app.exists():
        raise FileExistsError(f"Please use a fresh staging directory: {app}")
    runtime.mkdir(parents=True)
    with ZipFile(build / "python.zip") as z:
        z.extractall(runtime)
    (runtime / "python312._pth").write_bytes(
        b"python312.zip\r\n.\r\nLib/site-packages\r\nimport site\r\n"
    )
    shutil.copytree(
        build / "winlib",
        runtime / "Lib" / "site-packages",
        ignore=runtime_exclusions,
    )
    # LiteRT loads the redistributable CRT alongside the embedded interpreter.
    for lib in ("msvcp140.dll", "vcruntime140_threads.dll"):
        shutil.copyfile(build / "winlib" / lib, runtime / lib)
    shutil.copytree(project / "models", runtime / "models")
    native=runtime/"native-v2"
    native.mkdir()
    for file in ("ggml-tiny.bin","loopback.dll"):
        shutil.copyfile(build/file,native/file)
    for file in ("Whisper-LICENSE.txt","Whisper-cpp-LICENSE.txt"):
        shutil.copyfile(project/"windows"/file,native/file)
    with ZipFile(build/"whisper.whl") as wheel:
        for item in wheel.namelist():
            if item.endswith((".pyd",".dll")):
                (native/Path(item).name).write_bytes(wheel.read(item))
            if item.endswith(".dist-info/licenses/LICENSE"):
                (native/"PyWhisper-LICENSE.txt").write_bytes(wheel.read(item))
    assert len(list(native.glob("*.dll")))==7 and (native/"_pywhispercpp.cp312-win_amd64.pyd").exists()
    with ZipFile(build/"Singlow-Runtime-v2.zip","w",compression=ZIP_DEFLATED) as z:
        for file in sorted(native.iterdir()):z.write(file,file.name)
    shutil.copytree(project / "public", runtime / "public")
    for name in (
        "desktop.py",
        "updater.py",
        "windows/VERSION",
        "wiki.py",
        "catalog.py",
        "catalog.json.gz",
        "catalog-LICENSE.txt",
        "vocals.py",
        "layered.py",
        "overlay.py",
        "windows/NotoSansCJK-Bold.ttc",
        "windows/Noto-LICENSE.txt",
        "main.py",
        "media_session.py",
        "reading.py",
        "windows/singlow.ico",
    ):
        shutil.copyfile(project / name, runtime / Path(name).name)
    shutil.copyfile(build / "Singlow.exe", app / "Singlow.exe")
    (app / "사용법.txt").write_text(
        (project / "windows" / "사용법.txt").read_text(encoding="utf-8-sig"),
        encoding="utf-8-sig",
        newline="\r\n",
    )
    update = build / "Singlow-Update-v1.zip"
    with ZipFile(update, "w", compression=ZIP_DEFLATED) as z:
        for file in sorted(runtime.iterdir()):
            if (file.name in ("VERSION", "catalog.json.gz", "catalog-LICENSE.txt")
                    or file.suffix == ".py" and file.name != "updater.py"):
                z.write(file, file.name)
        for file in sorted((runtime / "public").iterdir()):
            if file.is_file():
                z.write(file, file.relative_to(runtime))
    import sys
    sys.path.insert(0, str(project))
    from updater import unpack
    assert unpack(update.read_bytes()) == (runtime / "VERSION").read_text().strip()
    archive = build / "Singlow-Windows-x64.zip"
    with ZipFile(archive, "w", compression=ZIP_DEFLATED, compresslevel=6) as z:
        for file in sorted(app.rglob("*")):
            if file.is_file():
                z.write(file, file.relative_to(build))
    with ZipFile(archive) as z:
        assert z.testzip() is None
        print(f"{archive}, {len(z.namelist())} files, {archive.stat().st_size:,} bytes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("staging", type=Path)
    package(parser.parse_args().staging.resolve())
