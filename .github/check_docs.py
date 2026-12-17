"""Catch broken repository links, unequal examples and stale model IDs."""
import json
import re
from pathlib import Path

root = Path(__file__).resolve().parents[1]
example = json.loads((root / "deploy/opencode.example.json").read_text())
provider = example["providers"]["gemini-bridge"]
expected = set(provider["models"]) | {
    provider["settings"]["baseURL"], provider["settings"]["apiKey"],
    "gemini_web_start", "gemini_web_get", "gemini_web_status",
}
guides = ["README.md", "README.ja.md", "README.zh-CN.md"]
package = json.loads((root / "package.json").read_text())
examples = []
for filename in guides:
    text = (root / filename).read_text(encoding="utf-8")
    assert filename in package["files"], f"missing package file: {filename}"
    links = set(re.findall(r'\]\(([^)]+)\)', text))
    for target in links:
        if target.startswith(("https://", "http://", "#")):
            continue
        path = (root / target.split("#")[0]).resolve()
        assert root in path.parents and path.exists(), f"{filename}: broken link {target}"
    assert set(guides) - {filename} <= links, f"{filename}: language navigation"
    if filename in guides[:2]:
        missing = expected - set(re.findall(r'`([^`\n]+)`', text))
        assert not missing, f"{filename}: missing {sorted(missing)}"
        examples.append(re.findall(r'```sh\n(.*?)\n```', text, re.S))
assert examples[0] and examples[0] == examples[1], "English and Japanese examples differ"
print("PASS language navigation, local links, client settings and matching commands")
