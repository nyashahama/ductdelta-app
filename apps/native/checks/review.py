"""Build an offline index inside an extracted native screenshot bundle."""
import argparse
from html import escape
from pathlib import Path
import re
from urllib.parse import quote


# Never match by number alone. For example, 16 is an iPhone manual but
# enlarged Android text. Keep unmatched platform-specific captures visible.
ALIASES = {"03-work-order": "03-job", "17-manual": "16-manual", "16-large-text": "15-large-type"}


def captures(folder):
    rows = {}
    if folder.is_symlink():
        return rows
    for path in sorted(folder.rglob("*.png")):
        if path.is_symlink() or not path.is_file() or not re.fullmatch(r"\d{2,3}-[a-z0-9-]+", path.stem):
            continue
        key = ALIASES.get(path.stem, path.stem)
        if key in rows:
            raise ValueError(f"Duplicate state {key} in {folder}")
        rows[key] = path
    return rows


def build(root, ios, android):
    phones = [captures(root / ios), captures(root / android)]
    paired = len(phones[0].keys() & phones[1].keys())
    if not paired:
        raise ValueError("No matching iPhone and Android states. Check the artifact directories.")
    keys = sorted(phones[0].keys() | phones[1].keys(), key=lambda key: (int(key.split("-")[0]), key))
    links, sections = [], []
    for key in keys:
        label = key.split("-", 1)[1].replace("-", " ").capitalize()
        links.append(f'<a href="#{key}">{label}</a>')
        row = [f'<section id="{key}"><h2>{label}</h2>']
        for phone in phones:
            if key not in phone:
                row.append("<p>No matching capture</p>")
                continue
            file = quote(phone[key].relative_to(root).as_posix())
            row.append(f'<a href="{file}"><img loading="lazy" alt="{label}" src="{file}"></a>')
        sections.append("".join(row) + "</section>")

    return f"""<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DuctDelta · Phone review</title>
<style>
* {{box-sizing:border-box}} body {{margin:0;background:#f5f6f8;color:#101318;font:16px system-ui}}
a {{color:#193fcd;text-underline-offset:3px}} nav {{padding:1rem;display:flex;gap:1rem;overflow:auto;white-space:nowrap}}
header {{position:sticky;top:0;background:white;border-bottom:1px solid #ccd1dc}}
main,header {{max-width:940px;margin:auto}} h1 {{font-size:1.15rem;margin:0;padding:1rem 1rem 0}}
div,section {{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1rem;padding:1rem;text-align:center}}
div {{background:#121929;color:white;font-weight:600}} section {{scroll-margin-top:11rem}}
h2 {{grid-column:1/-1;margin:1rem 0 0}} img {{display:block;width:100%;box-shadow:0 2px 10px #12192921}}
p {{color:#404957}} a:focus-visible {{outline:3px solid #193fcd;outline-offset:3px}}
</style>
<header><h1>DuctDelta · {paired} paired screens</h1><nav aria-label="Screen">{''.join(links)}</nav>
<div><span>{escape(ios)}</span><span>{escape(android)}</span></div></header>
<main>{''.join(sections)}</main></html>"""


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--compact", action="store_true")
    parser.add_argument("--api", choices=["26", "35", "36"], default="36")
    args = parser.parse_args()
    left = "ios-compact-screens" if args.compact else "ios-screens"
    right = "android-screens-" + args.api
    output = args.folder / f"review-{left}-{args.api}.html"
    output.write_text(build(args.folder, left, right), encoding="utf-8")
    print(output)
