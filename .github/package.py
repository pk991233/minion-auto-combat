"""Build the Foundry release assets from the checked-out source tree."""

import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


root = Path(__file__).resolve().parents[1]
manifest = json.loads((root / "module.json").read_bytes())
version = manifest["version"]
name = manifest["id"]
repo = manifest["url"]
assert manifest["manifest"] == f"{repo}/releases/latest/download/module.json"
assert manifest["download"] == f"{repo}/releases/download/v{version}/{name}.zip"

output = root.parent / f"release-{name}-{version}"
output.mkdir(exist_ok=True)
archive = output / f"{name}.zip"
files = [root / "module.json", root / "README.md", *sorted((root / "scripts").glob("*.mjs"))]
assert all(root / entry in files for entry in manifest["esmodules"])
with ZipFile(archive, "w") as package:
    for file in files:
        entry = ZipInfo(file.relative_to(root).as_posix())
        entry.create_system = 3
        entry.external_attr = 0o100644 << 16
        package.writestr(entry, file.read_bytes(), compress_type=ZIP_DEFLATED)
published_manifest = output / "module.json"
published_manifest.write_bytes(files[0].read_bytes())
with ZipFile(archive) as package:
    assert package.testzip() is None
    for file in files:
        assert package.read(file.relative_to(root).as_posix()) == file.read_bytes()
for file in (published_manifest, archive):
    print(f"{hashlib.sha256(file.read_bytes()).hexdigest()}  {file.name}")
