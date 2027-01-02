"""Stage Windows notices and source, or inspect two already-built installer payloads."""
import argparse
import csv
import hashlib
import json
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT / "docs/licensing"
NOTICE = "THIRD-PARTY-NOTICES.txt"
ARCHIVE = "Anvil-windows-source.zip"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def verify(name, data, expected):
    if digest(data) != expected:
        raise ValueError(f"Review {name}: expected {expected}, found {digest(data)}")


def stage(out, cache=None):
    # No credentials, no execution or unpacking. Require the exact upstream bytes.
    files = {name: (DOCS / name).read_bytes() for name in
             (NOTICE, "windows-sources.json", "windows.csv", "assets.csv", "reviewed-inputs.json", "INSTALLATION.txt", "README.md")}
    for name, source in json.loads(files["windows-sources.json"]).items():
        if cache:
            data = (cache / name).read_bytes()
        else:
            data = subprocess.check_output([
                "curl", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
                "--retry", "3", "--max-time", "120", "--max-filesize", "33554432", source["url"],
            ])
        verify(name, data, source["sha256"])
        files[name] = data
    out.mkdir(parents=True, exist_ok=True)
    (out / NOTICE).write_bytes(files[NOTICE])
    (out / "windows-sources.json").write_bytes(files["windows-sources.json"])
    with zipfile.ZipFile(out / ARCHIVE, "w") as z:
        for name, data in sorted(files.items()):
            # Stable timestamps make release and website copies comparable.
            z.writestr(zipfile.ZipInfo(name), data)
    print(ARCHIVE, digest((out / ARCHIVE).read_bytes()))


def extract(tool, archive, dest, compound=False):
    args = [tool, "x", "-y", "-o" + str(dest)]
    if compound:
        args.append("-tCompound")
    subprocess.run([*args, str(archive)], check=True, stdout=subprocess.DEVNULL)
    return {file.relative_to(dest).as_posix(): file for file in dest.rglob("*") if file.is_file()}


def compare_app(nsis, msi):
    # SignPath packages one identical, already signed EXE. Normal Tauri bundling
    # changes one bundle-type slot. Debug builds also contain the lookup strings.
    if nsis == msi:
        return
    marker = b"__TAURI_BUNDLE_TYPE_VAR_NSS"
    at = nsis.find(marker)
    while at != -1:
        if msi.startswith(b"__TAURI_BUNDLE_TYPE_VAR_MSI", at):
            end = at + len(marker)
            if nsis[:at] == msi[:at] and nsis[end:] == msi[end:]:
                print("Verified single Tauri bundle marker at byte", at)
                return
        at = nsis.find(marker, at + 1)
    raise ValueError(f"Review application payloads: NSIS {len(nsis)} bytes {digest(nsis)}, "
                     f"MSI {len(msi)} bytes {digest(msi)}")


def icon_frames(ico):
    """Read the PNG payloads in Anvil's Windows icon directory. Zero means 256 px."""
    if len(ico) < 6 or ico[:4] != b"\0\0\1\0":
        raise ValueError("Invalid ICO header")
    count = struct.unpack_from("<H", ico, 4)[0]
    if not count or 6 + 16 * count > len(ico):
        raise ValueError("Invalid ICO directory")
    frames = {}
    for i in range(count):
        w, h, length, start = struct.unpack_from("<BB6xII", ico, 6 + 16 * i)
        size = w or 256
        frame = ico[start:start + length]
        if (w != h or size in frames or len(frame) != length
                or not frame.startswith(b"\x89PNG\r\n\x1a\n")
                or frame[16:24] != struct.pack(">II", size, size)):
            raise ValueError(f"Invalid {size} px icon frame")
        frames[size] = frame
    return frames


def verify_app_icon(app, ico):
    # Windows embeds each PNG separately as an RT_ICON resource.
    for size, frame in icon_frames(ico).items():
        if frame not in app:
            raise ValueError(f"Missing current {size} px icon in the installed application")


def inspect(nsis, msi, cli, tool):
    # Inspect data without installing either package or launching the application.
    notices = (DOCS / NOTICE).read_bytes()
    if notices not in cli.read_bytes():
        raise ValueError("CLI is missing the embedded Windows notices")
    with (DOCS / "v0.11.3-installers.csv").open(encoding="utf-8") as handle:
        reference = {row["component"]: row["sha256"] for row in csv.DictReader(handle)
                     if row["component"].startswith(("$PLUGINSDIR/", "Binary."))}
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        exe = extract(tool, nsis, root / "nsis")
        cab = extract(tool, msi, root / "msi")
        streams = extract(tool, msi, root / "streams", compound=True)
        icon = (ROOT / "src-tauri/icons/icon.ico").read_bytes()
        verify("product icon", streams["Icon.ProductIcon"].read_bytes(), digest(icon))
        support = {k: p for k, p in streams.items() if k.startswith("Binary.")}
        support.update({k: p for k, p in exe.items() if k.startswith("$PLUGINSDIR/")})
        if support.keys() != reference.keys():
            raise ValueError(f"Review changed installer components: {support.keys() ^ reference.keys()}")
        for k, path in support.items():
            verify(k, path.read_bytes(), reference[k])
        # The generated NSIS uninstaller is a script entry on some 7-Zip versions.
        expected = {"anvil-app.exe", NOTICE}
        if set(exe) - set(support) - {"uninstall.exe"} != expected:
            raise ValueError(f"Review NSIS layout: {sorted(exe)}")
        verify("NSIS notices", exe[NOTICE].read_bytes(), digest(notices))
        # WiX cabinet keys are generated identifiers, not installed filenames.
        apps = [p for p in cab.values() if p.read_bytes() != notices]
        if len(cab) != 2 or len(apps) != 1:
            raise ValueError(f"Expected one MSI notice and one executable, found {sorted(cab)}")
        app = exe["anvil-app.exe"].read_bytes()
        compare_app(app, apps[0].read_bytes())
        verify_app_icon(app, icon)
        for file in (nsis, msi, cli, exe["anvil-app.exe"], *cab.values()):
            print(file.name, digest(file.read_bytes()))
        print(f"Verified notices, both application payloads, product icon and {len(support)} support files.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="command", required=True)
    package = actions.add_parser("stage")
    package.add_argument("out", type=Path)
    package.add_argument("--cache", type=Path)
    check = actions.add_parser("inspect")
    check.add_argument("nsis", type=Path)
    check.add_argument("msi", type=Path)
    check.add_argument("cli", type=Path)
    check.add_argument("--tool", default=shutil.which("7z") or "7zz")
    args = parser.parse_args()
    if args.command == "stage":
        stage(args.out, args.cache)
    else:
        inspect(args.nsis, args.msi, args.cli, args.tool)
