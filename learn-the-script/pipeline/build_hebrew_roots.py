#!/usr/bin/env python3
"""Link the pinned Hebrew corpus to Open Scriptures' explicit root families."""

import argparse
from collections import defaultdict
from functools import cache
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import unicodedata
import xml.etree.ElementTree as ET

SOURCE_REVISION = "21c9add13bc727d3a951361778e97e3ff7afd1ce"
SOURCE_CHECKSUMS = {
    "LexicalIndex.xml": "8f7a605c58899d2f44430149c143c00903976e1e91232476677972a69e5bc85f",
    "AugIndex.xml": "e7217ca8ff8ff3f21f9cf1bbe87411adf55f6aa88bcf5ed9ddc886cc6b160c5d",
}
NS = {"l": "http://openscriptures.github.com/morphhb/namespace"}
HEBREW = "{http://www.w3.org/XML/1998/namespace}lang"


def consonants(value):
    return "".join(c for c in unicodedata.normalize("NFD", value) if "\u05d0" <= c <= "\u05ea")


def build_index(lexicon, corpus_db, morphology_db):
    for name, expected in SOURCE_CHECKSUMS.items():
        if hashlib.sha256((lexicon / name).read_bytes()).hexdigest() != expected:
            raise ValueError(f"{name} does not match Open Scriptures revision {SOURCE_REVISION}")
    index = ET.parse(lexicon / "LexicalIndex.xml")
    parts = index.findall("l:part", NS)
    entries = {entry.attrib["id"]: entry for part in parts for entry in part.findall("l:entry", NS)}
    hebrew_ids = {entry.attrib["id"] for part in parts if part.get(HEBREW) == "heb"
                  for entry in part.findall("l:entry", NS)}
    candidates = defaultdict(set)
    for entry_id, entry in entries.items():
        xref = entry.find("l:xref", NS)
        if xref is not None and xref.get("strong", "").isdigit():
            candidates[int(xref.attrib["strong"])].add(entry_id)
    for word in ET.parse(lexicon / "AugIndex.xml").findall("l:w", NS):
        # Corpus lemma keys use base Strong's numbers. Retain all augmented
        # alternatives for that number so an ambiguous base key never wins.
        match = re.fullmatch(r"(\d+)[a-z]*", word.attrib["aug"])
        if match:
            candidates[int(match[1])].add(word.text.strip())

    @cache
    def root_for(entry_id):
        if entry_id not in hebrew_ids:
            return None
        entry = entries[entry_id]
        etym = entry.find("l:etym", NS)
        if etym is None:
            return None
        if etym.get("type") == "sub":
            parent = entries.get((etym.text or "").strip())
            if parent is None:
                return None
            parent_etym = parent.find("l:etym", NS)
            if parent_etym is None or parent_etym.get("type") not in {"main", "single"}:
                return None
            return root_for(parent.attrib["id"])
        label = etym.get("root", "").strip()
        return entry_id if etym.get("type") in {"main", "single"} and len(consonants(label)) >= 2 else None

    with sqlite3.connect(corpus_db.resolve().as_uri() + "?mode=ro", uri=True) as db:
        lemmas = db.execute("""
            SELECT DISTINCT l.lemma_id, l.lemma, l.strong_number, l.transliteration, l.gloss
            FROM CORPORA c
            JOIN CORPUS_WORD_STATS s USING (corpus_id)
            JOIN WORDS w USING (word_id)
            JOIN LEMMAS l USING (lemma_id)
            WHERE c.corpus_key = 'unfoldingword_uhb_2_1_32' AND l.strong_number IS NOT NULL
            ORDER BY l.lemma_id
        """).fetchall()

    roots = {}
    by_lemma = {}
    by_strong = {}
    for lemma_id, lemma, strong, romanization, gloss in lemmas:
        number = re.fullmatch(r"H(\d+)", strong)
        if not number:
            continue
        spelling = consonants(lemma)
        matches = {root_for(entry_id) for entry_id in candidates[int(number[1])]
                   if entry_id in entries and consonants(entries[entry_id].findtext("l:w", "", NS)) == spelling}
        if len(matches) != 1 or None in matches:
            continue
        root_id, = matches
        root = entries[root_id]
        root_label = root.find("l:etym", NS).get("root").strip()
        headword = root.find("l:w", NS)
        family = roots.setdefault(root_id, {
            "label": root_label,
            "romanization": headword.get("xlit", "") if headword is not None and consonants(headword.text or "") == consonants(root_label) else "",
            "gloss": root.findtext("l:def", "", NS).strip(),
            "lemmas": [],
        })
        family["lemmas"].append({"id": lemma_id, "lemma": lemma, "romanization": romanization or "", "gloss": gloss or ""})
        by_lemma[lemma_id] = root_id
        by_strong[strong] = root_id

    # The reader groups surface words by unpointed spelling. Show a word-level
    # root only if all indexed occurrences agree on a single Strong's number.
    with sqlite3.connect(morphology_db.resolve().as_uri() + "?mode=ro", uri=True) as db:
        words = db.execute("""
            SELECT word, min(strong) FROM readings
            WHERE language = 'hebrew' GROUP BY word HAVING count(DISTINCT strong) = 1
        """)
        by_word = {word: by_strong[strong] for word, strong in words if strong in by_strong}
    print(f"{len(roots)} root families, {len(by_lemma)} of {len(lemmas)} Hebrew lemmas, {len(by_word)} unambiguous spellings")
    return {"sourceRevision": SOURCE_REVISION, "roots": roots, "lemmas": by_lemma, "words": by_word}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("lexicon", type=Path, help=f"Open Scriptures HebrewLexicon at {SOURCE_REVISION}")
    parser.add_argument("corpus_db", type=Path)
    parser.add_argument("morphology_db", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    data = build_index(args.lexicon, args.corpus_db, args.morphology_db)
    args.output.write_text(json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
