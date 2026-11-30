"""Social call extraction. A ticker alone never becomes a call."""

from __future__ import annotations

import re

MINT_RE = re.compile(r"\b[1-9A-HJ-NP-Za-km-z]{32,44}\b")


def extract_calls(text: str | None, *, known_mints: set[str] | None = None) -> list[dict]:
    if not text:
        return []
    found = []
    seen = set()
    for match in MINT_RE.findall(text):
        if match in seen:
            continue
        if known_mints is not None and match not in known_mints:
            continue
        seen.add(match)
        found.append(
            {
                "mint": match,
                "ticker": None,
                "evidence": "contract address mention",
            }
        )
    return found
