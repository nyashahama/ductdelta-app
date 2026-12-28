"""Keep the named walkthrough PNGs without the simulator's per-action snapshots."""
import json
import re
import shutil
import sys
from pathlib import Path


def collect(source, output):
    output.mkdir(parents=True, exist_ok=True)
    tests = json.loads((source / "manifest.json").read_text())
    for case in tests:
        for item in case.get("attachments", []):
            label = item.get("suggestedHumanReadableName", "")
            name = item.get("exportedFileName", "")
            match = re.fullmatch(r"((?:[0-9]{2}|[1-9][0-9]{2})-[a-z0-9-]+|failed)(?:_[0-9]+_[0-9A-Fa-f-]+)?\.png", label)
            if not match or not re.fullmatch(r"[A-Za-z0-9_-]+\.png", name):
                continue
            image = source / name
            if image.is_symlink() or not image.is_file():
                continue
            stem = match[1]
            target = output / (stem + ".png")
            n = 1
            while target.exists():
                n += 1
                target = output / f"{stem}-{n}.png"
            shutil.copyfile(image, target)


if __name__ == "__main__":
    collect(Path(sys.argv[1]), Path(sys.argv[2]))
