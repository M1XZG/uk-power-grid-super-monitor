"""Bundle the dependency-free source into one directly openable HTML file."""

import argparse
from base64 import b64encode
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def build():
    text = (ROOT / "src/index.html").read_text(encoding="utf-8")
    icon = b64encode((ROOT / "favicon.ico").read_bytes()).decode("ascii")
    text = text.replace("/* FAVICON */", icon)
    for token, name in (("STYLES", "style.css"), ("CORE", "core.js"), ("APP", "app.js")):
        text = text.replace(f"/* {token} */", (ROOT / "src" / name).read_text(encoding="utf-8"))
    return text


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    output = build()
    target = ROOT / "index.html"
    if args.check:
        if not target.exists() or target.read_text(encoding="utf-8") != output:
            raise SystemExit("index.html is out of date. Run python3 build.py.")
        print("Standalone HTML is up to date.")
    else:
        target.write_text(output, encoding="utf-8")
        print(f"Built {target.name} ({len(output.encode('utf-8')):,} bytes)")
