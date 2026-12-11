"""Derive the packaged TwemojiMozilla.ttf from the Twemoji Mozilla v0.7.0 release.

The release forms each emoji sequence that contains U+FE0F (a keycap such as 1-FE0F-20E3, or a
ZWJ sequence such as 1F3F3-FE0F-200D-1F308) from one `ccmp` ligature that includes the U+FE0F
glyph. Chrome does not pass U+FE0F to that ligature, so the sequence drew as its separate,
sometimes empty, component glyphs. For each such ligature this script adds the same ligature
without U+FE0F, which maps to the same glyph. It changes only the GSUB ligature subtable; the
artwork and every other table stay as released.

Usage: python3 -I derive-twemoji-mozilla.py Twemoji.Mozilla.ttf TwemojiMozilla.ttf
Requires FontTools 4.69. The output SHA-256 is `installedSha256` in assets/sources.json.
"""

import sys

from fontTools.ttLib import TTFont
from fontTools.ttLib.tables.otTables import Ligature

VARIATION_SELECTOR_16 = "ufe0f"


def derive(source: str, target: str) -> int:
    font = TTFont(source)
    lookups = font["GSUB"].table.LookupList.Lookup
    if len(lookups) != 1 or lookups[0].LookupType != 4 or len(lookups[0].SubTable) != 1:
        raise SystemExit("unexpected GSUB layout: expected one ligature lookup with one subtable")
    ligatures = lookups[0].SubTable[0].ligatures
    existing = {(first, tuple(lig.Component)) for first, ligs in ligatures.items() for lig in ligs}
    added = 0
    for first, ligs in ligatures.items():
        for lig in list(ligs):
            if VARIATION_SELECTOR_16 not in lig.Component:
                continue
            components = tuple(c for c in lig.Component if c != VARIATION_SELECTOR_16)
            if not components or (first, components) in existing:
                continue
            bare = Ligature()
            bare.Component = list(components)
            bare.CompCount = len(components) + 1
            bare.LigGlyph = lig.LigGlyph
            ligs.append(bare)
            existing.add((first, components))
            added += 1
        # A ligature set is tried in order, so a longer sequence stays ahead of its prefixes.
        ligs.sort(key=lambda lig: -len(lig.Component))
    font.recalcTimestamp = False
    font.save(target)
    return added


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    print(f"added {derive(sys.argv[1], sys.argv[2])} ligatures")
