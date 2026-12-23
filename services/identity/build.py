"""Build narrow and reproducible Lambda ZIPs for the separate private worker stack."""
from pathlib import Path
from tempfile import TemporaryDirectory
import hashlib
import shutil
import stat
import subprocess
import sys
import zipfile

HERE = Path(__file__).resolve().parent


def bundle(name, files, out, *, requirements=False):
    with TemporaryDirectory() as working:
        folder = Path(working)
        if requirements:
            subprocess.run([
                "uv", "pip", "install", "--target", working, "--python-version", "3.12",
                "--python-platform", "x86_64-manylinux_2_28", "--require-hashes", "--only-binary=:all:",
                "--no-deps", "-r", str(HERE / "requirements.txt"),
            ], check=True)
        for file in files:
            shutil.copyfile(HERE / file, folder / file)
        archive = out / (name + ".zip")
        with zipfile.ZipFile(archive, "x", compression=zipfile.ZIP_DEFLATED) as z:
            for path in sorted(folder.rglob("*")):
                if not path.is_file():
                    continue
                relative = path.relative_to(folder)
                if relative.parts[0] == "bin" or "__pycache__" in relative.parts or relative.name in (".lock", "RECORD", "uv_cache.json"):
                    continue
                public_roots = relative.as_posix() == "certifi/cacert.pem" or (
                    relative.as_posix().startswith("pyhanko/sign/validation/qualified/lotl-certs/") and path.name.endswith(".cert.pem"))
                if path.is_symlink() or path.suffix in (".pdf", ".jpeg", ".key", ".p12") or (
                    path.suffix == ".pem" and (not public_roots or b"PRIVATE KEY" in path.read_bytes())):
                    raise ValueError("Unexpected package material")
                info = zipfile.ZipInfo(relative.as_posix(), date_time=(2026, 1, 1, 0, 0, 0))
                info.external_attr = (stat.S_IFREG | 0o644) << 16
                z.writestr(info, path.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
        print(name, archive.stat().st_size, hashlib.sha256(archive.read_bytes()).hexdigest())


if __name__ == "__main__":
    output = Path(sys.argv[1]).resolve()
    output.mkdir(mode=0o700, parents=True, exist_ok=True)
    bundle("certificate", ["contracts.py", "certificate.py"], output, requirements=True)
    bundle("broker", ["contracts.py", "provider.py", "broker.py"], output)
