"use strict";

const FAMILY_UNLOCK_PAGE_SIZE = 3;

function baseWordProgressKey() {
  const owner = state.account?.authenticated ? state.account.user.user_id : "guest";
  return `learnScriptBaseWordLessonsV1:${owner}:${state.corpus.corpus_key}`;
}

function learnedBaseWords(key = baseWordProgressKey()) {
  try { return new Set(JSON.parse(localStorage.getItem(key) || "[]")); }
  catch { return new Set(); }
}

function hebrewBaseWordFamilies() {
  const families = new Map();
  for (const word of state.words) {
    const id = Number(word.lemma_id);
    if (!id || !word.lemma) continue;
    if (!families.has(id)) families.set(id, {
      id, label: word.lemma, romanization: word.lemma_transliteration,
      gloss: word.gloss, forms: [], occurrences: 0,
    });
    const family = families.get(id);
    family.forms.push(word);
    family.occurrences += Number(word.total_count) || 0;
  }
  return families;
}

function familyOccurrencesCopy(forms, occurrences) {
  if (!forms) return "";
  return `${countNoun(forms, "word form")} ${forms === 1 ? "occurs" : "occur"} ${countNoun(occurrences, "time")} in the Hebrew Bible.`;
}

async function loadHebrewUnlocks(corpus, before, after) {
  const [index] = await Promise.all([hebrewRootsFor(corpus), loadAllWords()]);
  if (state.corpus !== corpus) return null;
  const knownBefore = knownCanonicalLetters(before);
  const knownAfter = knownCanonicalLetters(after);
  const families = hebrewBaseWordFamilies();
  const roots = [];
  let unlockedRoots = 0;
  for (const [id, root] of Object.entries(index?.roots || {})) {
    const letters = (root.label.match(/[א-ת]/gu) || []).map(canonicalCharacter);
    if (!letters.length || !letters.every(letter => knownAfter.has(letter))) continue;
    unlockedRoots += 1;
    if (!letters.every(letter => knownBefore.has(letter))) {
      const stats = { id, root, forms: 0, occurrences: 0 };
      for (const lemma of root.lemmas) {
        const family = families.get(Number(lemma.id));
        stats.forms += family?.forms.length || 0;
        stats.occurrences += family?.occurrences || 0;
      }
      roots.push(stats);
    }
  }
  const baseWords = [];
  let unlockedBaseWords = 0;
  for (const family of families.values()) {
    const headword = { display_word: family.label };
    if (!isWordUnlocked(headword, after)) continue;
    unlockedBaseWords += 1;
    if (!isWordUnlocked(headword, before)) baseWords.push(family);
  }
  roots.sort((a, b) => b.occurrences - a.occurrences);
  baseWords.sort((a, b) => b.occurrences - a.occurrences);
  return { roots, baseWords, unlockedRoots: index ? unlockedRoots : null, unlockedBaseWords };
}

async function showHebrewUnlocks(container, lesson) {
  const corpus = state.corpus;
  lesson.familyUnlocks ||= loadHebrewUnlocks(corpus, lesson.completedBefore, lesson.completedAfter)
    .catch(error => { console.warn("Could not load Hebrew family unlocks", error); return null; });
  const unlocks = await lesson.familyUnlocks;
  if (!container.isConnected || state.corpus !== corpus || state.lesson !== lesson) return;
  if (!unlocks) {
    container.textContent = "Root and base-word unlocks could not be loaded.";
    return;
  }
  const roots = practisedRoots();
  const baseWords = learnedBaseWords();
  const rootCount = unlocks.unlockedRoots === null ? "" : `${countNoun(unlocks.unlockedRoots, "root")} and `;
  container.innerHTML = `<p class="hebrew-unlocks">You’ve unlocked ${rootCount}${countNoun(unlocks.unlockedBaseWords, "base word")} so far.</p>`;
  if (unlocks.roots.length || unlocks.baseWords.length) {
    container.insertAdjacentHTML("beforeend", "<p>Try a lesson below to spot related words before you move on.</p>");
  }
  renderFamilyUnlockList(container, "New roots", "roots", unlocks.roots, ({ id, root, forms, occurrences }) => {
    const name = rootRomanLetters(root.label).join("");
    const count = countNoun(root.lemmas.length, "base word");
    const reach = forms ? `It connects ${count}. Together, their ${familyOccurrencesCopy(forms, occurrences)}` : `It connects ${count}.`;
    return familyUnlockRow(`You’ve unlocked the root ${rootSearchKeyMarkup(root)} ${rootLessonHebrew(root.label)}.`,
      reach, "data-practice-root", id, `root ${name}`, roots.has(id));
  });
  renderFamilyUnlockList(container, "New base words", "base-words", unlocks.baseWords, family =>
    familyUnlockRow(`You’ve unlocked the base word ${rootLessonHebrew(family.label)}.`,
      familyOccurrencesCopy(family.forms.length, family.occurrences), "data-start-base-word", family.id,
      `base word ${family.label}`, baseWords.has(family.id)));
}

function renderFamilyUnlockList(container, heading, key, items, row) {
  if (!items.length) return;
  const section = document.createElement("section");
  section.className = "family-unlock-section";
  section.dataset.familyUnlocks = key;
  section.innerHTML = `<h3>${heading} <span>(${items.length.toLocaleString()})</span></h3>
    <ul class="unlocked-word-list"></ul>
    <button type="button" class="inline-lemma-link" aria-label="Show more ${heading.toLowerCase()}">Show more</button>`;
  const list = section.querySelector("ul");
  const more = section.querySelector("button");
  let visible = 0;
  function showMore() {
    const next = items.slice(visible, visible + FAMILY_UNLOCK_PAGE_SIZE);
    list.insertAdjacentHTML("beforeend", next.map(row).join(""));
    visible += next.length;
    more.hidden = visible >= items.length;
  }
  more.addEventListener("click", () => {
    const previous = visible;
    showMore();
    list.children[previous]?.querySelector("button")?.focus();
  });
  showMore();
  container.appendChild(section);
}

function familyUnlockRow(name, reach, attribute, id, label, learned) {
  const action = learned ? "Review" : "Learn";
  return `<li class="unlocked-word-row family-unlock-row">
    <div><strong>${name}</strong><span>${escapeHtml(reach)}</span></div>
    <button type="button" class="unlocked-word-learn" ${attribute}="${escapeHtml(id)}"
      aria-label="${action} ${escapeHtml(label)}">${action}</button>
  </li>`;
}

async function startBaseWordLesson(id, trigger) {
  const corpus = state.corpus;
  if (corpus?.corpus_key !== HEBREW_ROOT_CORPUS) return;
  const previous = state.lesson;
  try { await loadAllWords(); }
  catch { return; }
  if (state.corpus !== corpus || state.lesson !== previous || !trigger.isConnected) return;
  const family = hebrewBaseWordFamilies().get(id);
  if (!family) return;
  if (!$("info-modal").hidden) closeInfo();
  if (!$("alphabet-modal").hidden) closeAlphabetChart();
  const lesson = {
    wordMode: true, family, stage: "word-intro", findRound: 0, verses: [],
    letterReport: previous?.stage === "report" ? previous : null,
    loadingExample: true, busy: false, storageKey: baseWordProgressKey(),
  };
  const spellings = new Set(family.forms.map(word => normalizeWordForMatch(word.normalized_word)));
  lesson.familyMatches = text => spellings.has(normalizeWordForMatch(text));
  state.lesson = lesson;
  updateBreadcrumb("read");
  renderWordLevelLesson();

  try { lesson.verses = await loadFamilyVerses(lesson, family.forms, lesson.familyMatches); }
  catch { /* The meaning exercise remains available. */ }
  lesson.loadingExample = false;
  if (state.lesson === lesson) $("lesson-app").querySelector("[data-word-next]")?.removeAttribute("disabled");
}

function baseWordLessonIntro(family) {
  const headword = normalizeWordForMatch(family.label);
  const examples = family.forms.filter(form => normalizeWordForMatch(form.normalized_word) !== headword).slice(0, 4);
  return `<h2 class="root-title" tabindex="-1">${rootLessonHebrew(family.label)}</h2>
    ${family.romanization ? `<p>${escapeHtml(family.romanization)}</p>` : ""}
    ${family.gloss ? `<p class="root-lesson-meaning">${escapeHtml(family.gloss)}</p>` : ""}
    <p>${escapeHtml(familyOccurrencesCopy(family.forms.length, family.occurrences))}</p>
    ${examples.length ? `<p>Look for these and other forms of the same base word.</p>
      <ul class="root-lesson-examples">${examples.map(form => `<li>${rootLessonHebrew(form.display_word)}</li>`).join("")}</ul>` : ""}`;
}

function renderBaseWordLessonReport(lesson) {
  const completed = learnedBaseWords(lesson.storageKey);
  completed.add(lesson.family.id);
  try { localStorage.setItem(lesson.storageKey, JSON.stringify([...completed])); } catch {}
  $("lesson-instruction-row").hidden = true;
  $("lesson-progress-dock").hidden = true;
  $("lesson-app").innerHTML = `<section class="lesson-report-card root-lesson-report">
    <h2 tabindex="-1">Base word lesson complete!</h2><span class="celebration-mark" aria-hidden="true">★</span>
    <p>You practised ${rootLessonHebrew(lesson.family.label)} and its forms.</p>
    <p>${escapeHtml(familyOccurrencesCopy(lesson.family.forms.length, lesson.family.occurrences))}</p>
    <button type="button" class="lesson-primary-button" data-family-done>${lesson.letterReport ? "Back to letter results" : "Back to the text"}</button>
  </section>`;
  $("lesson-app").querySelector("h2").focus();
  playTones([523.25, 659.25, 783.99, 1046.5], 0.14);
  showLessonConfetti();
}
