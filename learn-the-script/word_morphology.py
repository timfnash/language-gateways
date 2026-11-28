"""Look up grammar from the same pinned corpus editions shown in the reader."""

import re
import sqlite3
import unicodedata
from pathlib import Path

INDEX = Path(__file__).resolve().parent / "site/data/word-morphology.db"


def normalize_word(word):
    letters = "".join(c for c in unicodedata.normalize("NFKD", word) if c.isalpha())
    return letters.lower().replace("ς", "σ")


def strong_key(value, language):
    prefix = "G" if language == "greek" else "H"
    matches = re.findall(rf"{prefix}(\d+)", value)
    if not matches:
        return ""
    lexemes = [digits for digits in matches if language != "hebrew" or int(digits) < 9000]
    digits = (lexemes or matches)[-1]
    if language == "greek" and len(digits) == 5:
        digits = digits[:-1]
    return prefix + str(int(digits))


def lookup_morphology(language, word="", strong=""):
    if language not in ("greek", "hebrew") or not INDEX.is_file():
        return {}
    if word and not strong:
        column, value = "word", normalize_word(word)
    elif strong and not word:
        column, value = "strong", strong_key(strong.upper(), language)
    else:
        return {}
    if not value:
        return {}
    with sqlite3.connect(f"{INDEX.as_uri()}?mode=ro", uri=True) as db:
        rows = db.execute(f"""
            select word, description from readings where language = ? and {column} = ?
            group by word, description order by word, sum(occurrences) desc, description
        """, (language, value)).fetchall()
    result = {}
    for token, description in rows:
        descriptions = result.setdefault(token, [])
        if len(descriptions) < 8:
            descriptions.append(description)
    return result
