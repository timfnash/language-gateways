"use strict";

const ROOT_ROMAN_LETTERS = {
  א: "A", ב: "B", ג: "G", ד: "D", ה: "H", ו: "W", ז: "Z",
  ח: "Ḥ", ט: "Ṭ", י: "Y", כ: "K", ך: "K", ל: "L", מ: "M", ם: "M",
  נ: "N", ן: "N", ס: "S", ע: "ʿ", פ: "P", ף: "P", צ: "Ṣ", ץ: "Ṣ",
  ק: "Q", ר: "R", ש: "Š", ת: "T",
};

function rootRomanLetters(label) {
  return (label.normalize("NFD").match(/[א-ת][\u05c1\u05c2]?/g) || [])
    .map(letter => letter === "שׂ" ? "Ś" : ROOT_ROMAN_LETTERS[letter[0]]);
}

function normalizeRootSearch(value) {
  return value.toLowerCase().replace(/[’ʿʾ]/gu, "a").replace(/š/gu, "sh")
    .normalize("NFD").replace(/[^\p{Letter}]/gu, "");
}

const ROOT_FIND_ROUNDS = 3;

function rootPracticeKey() {
  const owner = state.account?.authenticated ? state.account.user.user_id : "guest";
  return `learnScriptRootLessonsV2:${owner}`;
}

function practisedRoots(key = rootPracticeKey()) {
  try { return new Set(JSON.parse(localStorage.getItem(key) || "[]")); }
  catch { return new Set(); }
}

function rootLevelCoverage() {
  if (state.corpus?.corpus_key !== HEBREW_ROOT_CORPUS) return null;
  const learned = practisedRoots();
  if (!learned.size) return 0;
  if (!hebrewRootData || !state.allWordsLoaded) return null;
  const total = state.words.reduce((sum, word) => {
    const rootId = hebrewRootData.words[normalizeWordForMatch(word.normalized_word || word.display_word)];
    return learned.has(rootId) ? sum + (Number(word.pct_of_corpus) || 0) : sum;
  }, 0);
  return Math.min(100, total);
}

function rootLessonHebrew(text) {
  return `<bdi lang="he" dir="rtl">${escapeHtml(text)}</bdi>`;
}

async function startRootLesson(id, trigger) {
  const corpus = state.corpus;
  const previous = state.lesson;
  const index = await hebrewRootsFor(corpus);
  const root = index?.roots[id];
  if (!root || state.corpus !== corpus || state.lesson !== previous || !trigger.isConnected) return;

  closeInfo();
  if (!$("alphabet-modal").hidden) closeAlphabetChart();
  const lesson = {
    id, root, index, stage: "root-intro", findRound: 0, verses: [], loading: true,
    letterReport: previous?.stage === "report" ? previous : previous?.letterReport,
    storageKey: rootPracticeKey(),
    meaning: rootMeaningQuestion(root, index),
  };
  state.lesson = lesson;
  updateBreadcrumb("read");
  renderRootLesson();

  try { lesson.verses = await loadRootVerses(lesson); }
  catch { /* The family exercises also work without verse examples. */ }
  if (state.lesson !== lesson) return;
  lesson.loading = false;
  const next = $("lesson-app").querySelector("[data-root-next]");
  if (next) {
    next.disabled = false;
    next.textContent = "Find it";
  }
}

function rootLessonMatches(lesson, text) {
  return lesson.index.words[normalizeWordForMatch(text)] === lesson.id;
}

async function loadRootVerses(lesson) {
  await loadAllWords();
  if (state.lesson !== lesson) return [];
  const selected = state.currentText;
  const words = state.words.filter(word => rootLessonMatches(lesson, word.normalized_word || word.display_word));
  const examples = [];
  const addExample = verse => {
    if (!verse?.content || examples.some(item => item.content === verse.content)) return;
    const matches = extractWords(verse.content).map(token => rootLessonMatches(lesson, token.text));
    if (matches.some(Boolean) && matches.includes(false)) examples.push(verse);
  };
  const forms = words.sort((a, b) => a.rank - b.rank);
  const inText = new Set(extractWords(selected?.text || "").map(token => normalizeWordForMatch(token.text)));
  const localForms = forms.filter(word => inText.has(normalizeWordForMatch(word.normalized_word)));
  const formExamples = [...new Set([...localForms.slice(0, ROOT_FIND_ROUNDS), ...forms.slice(0, ROOT_FIND_ROUNDS)])];
  const fetchVerses = async (form, query = "") => {
    try { return await fetchJSON(`/api/verses?word_id=${form.word_id}&limit=6${query}`); }
    catch { return []; }
  };
  if (selected?.textId) {
    const groups = await Promise.all(localForms.slice(0, ROOT_FIND_ROUNDS)
      .map(form => fetchVerses(form, `&text_id=${encodeURIComponent(selected.textId)}`)));
    groups.flat().forEach(addExample);
  } else if (localForms.length) {
    addExample(selectedTextWordExample(localForms[0]));
  }
  if (state.lesson === lesson && examples.length < ROOT_FIND_ROUNDS) {
    const groups = await Promise.all(formExamples.map(form => fetchVerses(form)));
    // Take an example from each form before repeating a form.
    for (let round = 0; round < 6 && examples.length < ROOT_FIND_ROUNDS; round += 1) {
      groups.forEach(group => addExample(group[round]));
    }
  }
  return examples.slice(0, ROOT_FIND_ROUNDS);
}

function rootMeaningQuestion(root, index) {
  const example = root.lemmas.find(item => item.gloss);
  const answer = root.gloss || example?.gloss;
  if (!answer) return null;
  const distractors = distinctRootOptions(answer, Object.values(index.roots).map(item => item.gloss));
  return {
    prompt: root.gloss ? "What idea is associated with this root?" : `What can ${example.lemma} mean?`,
    answer, options: [answer, ...distractors],
    hint: rootLessonHebrew(root.gloss ? root.label : example.lemma),
  };
}

function distinctRootOptions(answer, options, key = text => text.trim().toLocaleLowerCase()) {
  const seen = new Set([key(answer)]);
  return options.filter(option => {
    if (!option || seen.has(key(option))) return false;
    seen.add(key(option));
    return true;
  }).slice(0, 3);
}

function rootFamilyQuestion(lesson) {
  const { root, index, findRound } = lesson;
  const otherRoots = shuffleChoices(Object.values(index.roots).filter(item => item !== root));
  const examples = root.lemmas;
  if (findRound === 0) {
    const options = distinctRootOptions(root.label, otherRoots.map(item => item.label), normalizeRootSearch);
    return {
      prompt: examples.length === 1 ? "Which root does this word belong to?" : "Which root do these words belong to?",
      hint: examples.slice(0, 3).map(item => rootLessonHebrew(item.lemma)).join(" · "),
      answer: root.label, options: [root.label, ...options], hebrew: true,
    };
  }
  const answer = examples[(findRound - 1) % examples.length].lemma;
  const family = new Set(examples.map(item => normalizeRootSearch(item.lemma)));
  const candidates = otherRoots.flatMap(item => item.lemmas.map(example => example.lemma))
    .filter(word => !family.has(normalizeRootSearch(word)));
  const options = distinctRootOptions(answer, candidates, normalizeRootSearch);
  return {
    prompt: "Which word belongs to this root family?",
    hint: `${rootLessonHebrew(root.label)} ${rootSearchKeyMarkup(root)}`,
    answer, options: [answer, ...options], hebrew: true,
  };
}

function renderRootLesson() {
  const lesson = state.lesson;
  const { root, stage } = lesson;
  resetLessonScroll();
  document.body.classList.add("lesson-active");
  document.documentElement.style.setProperty("--lesson-top", `${document.querySelector(".top-chrome").offsetHeight}px`);
  $("start-lesson").disabled = true;
  $("reader-toolbar").hidden = true;
  $("word-translation").hidden = true;
  $("lesson-remaining").hidden = true;
  $("lesson-instruction-row").hidden = true;
  const overlay = $("lesson-overlay");
  overlay.hidden = false;
  overlay.scrollTop = 0;
  const stages = ["root-intro", "root-find", "root-meaning", "root-report"];
  renderStudyProgress("Root", stages.indexOf(stage), lesson.findRound, ROOT_FIND_ROUNDS, lesson.meaning ? "Meaning" : "Review");

  if (stage === "root-intro") {
    const examples = root.lemmas.slice(0, 3);
    if (lesson.meaning?.answer && !root.gloss && !examples.some(item => item.gloss === lesson.meaning.answer)) {
      examples[examples.length - 1] = root.lemmas.find(item => item.gloss === lesson.meaning.answer);
    }
    $("lesson-app").innerHTML = `<section class="lesson-intro-card root-lesson-intro">
      <p class="lesson-card-level">ROOT</p>
      <h2 class="root-title" tabindex="-1">${rootLessonHebrew(root.label)} ${rootSearchKeyMarkup(root)}</h2>
      ${root.gloss ? `<p class="root-lesson-meaning">${escapeHtml(root.gloss)}</p>` : ""}
      <p>A root connects a family of Hebrew words. Look for its letters in these examples.</p>
      <ul class="root-lesson-examples">${examples.map(item => `<li>${rootLessonHebrew(item.lemma)}
        ${item.gloss ? `<span>${escapeHtml(item.gloss)}</span>` : ""}</li>`).join("")}</ul>
      <button type="button" class="lesson-primary-button" data-root-next ${lesson.loading ? "disabled" : ""}>${lesson.loading ? "Loading examples…" : "Find it"}</button>
    </section>`;
    $("lesson-app").querySelector("h2").focus();
    return;
  }
  if (stage === "root-find") {
    lesson.busy = false;
    const verse = lesson.verses[lesson.findRound];
    if (!verse) { renderRootChoices(rootFamilyQuestion(lesson)); return; }
    showLessonInstruction(`Tap every word in the ${root.label} family.`, rootRomanLetters(root.label).join(" "));
    renderStudyVerse(verse, text => rootLessonMatches(lesson, text), {
      useSelectedText: verse.text_id === state.currentText?.textId,
    });
    const remaining = $("lesson-remaining");
    remaining.textContent = `${countNoun($("passage-text").querySelectorAll('[data-target-word][data-correct="true"]').length, "word")} to find`;
    remaining.hidden = false;
    const instruction = $("lesson-instruction-row").querySelector("p");
    instruction.tabIndex = -1;
    instruction.focus({ preventScroll: true });
    return;
  }
  if (stage === "root-meaning") {
    renderRootChoices(lesson.meaning || rootFamilyQuestion(lesson));
    return;
  }
  renderRootLessonReport(lesson);
}

function renderRootChoices(question) {
  const lesson = state.lesson;
  lesson.answered = false;
  const options = shuffleChoices(question.options);
  $("lesson-app").innerHTML = `<section class="root-lesson-question">
    <h2 tabindex="-1">${escapeHtml(question.prompt)}</h2><p>${question.hint}</p>
    <div class="gloss-options">${options.map(option => `<button type="button" data-root-answer data-correct="${option === question.answer}">
      ${question.hebrew ? rootLessonHebrew(option) : escapeHtml(option)}
    </button>`).join("")}</div>
    <p data-root-feedback role="status"></p>
    <button type="button" class="lesson-primary-button" data-root-next hidden>${lesson.stage === "root-meaning" ? "Finish" : "Next"}</button>
  </section>`;
  $("lesson-app").querySelector("h2").focus();
}

function answerRootChoice(button) {
  const lesson = state.lesson;
  if (!lesson?.stage?.startsWith("root-") || lesson.answered) return;
  const correct = button.dataset.correct === "true";
  const feedback = $("lesson-app").querySelector("[data-root-feedback]");
  playAnswerSound(correct);
  button.classList.add(correct ? "correct" : "incorrect");
  feedback.textContent = correct ? "That’s right!" : "Try another answer.";
  if (!correct) return;
  lesson.answered = true;
  $("lesson-app").querySelectorAll("[data-root-answer]").forEach(choice => { choice.disabled = true; });
  const next = $("lesson-app").querySelector("[data-root-next]");
  next.hidden = false;
  next.focus();
}

function answerRootVerseWord(button) {
  const lesson = state.lesson;
  if (lesson.busy) return;
  const correct = button.dataset.correct === "true";
  button.classList.add(correct ? "correct" : "incorrect");
  playAnswerSound(correct);
  if (!correct) { registerWrongAttempt(`root-find-${lesson.findRound}`); return; }
  button.disabled = true;
  const outstanding = $("passage-text").querySelectorAll('[data-target-word][data-correct="true"]:not(:disabled)').length;
  $("lesson-remaining").textContent = outstanding ? `${outstanding} more to find` : "You found them all!";
  if (outstanding) return;
  lesson.busy = true;
  setTimeout(() => { if (state.lesson === lesson) advanceRootLesson(); }, 650);
}

function advanceRootLesson() {
  const lesson = state.lesson;
  if (lesson.stage === "root-intro" && !lesson.loading) lesson.stage = "root-find";
  else if (lesson.stage === "root-find" && (lesson.busy || lesson.answered)) {
    lesson.findRound += 1;
    if (lesson.findRound === ROOT_FIND_ROUNDS) lesson.stage = "root-meaning";
  } else if (lesson.stage === "root-meaning" && lesson.answered) lesson.stage = "root-report";
  else return;
  renderRootLesson();
}

function renderRootLessonReport(lesson) {
  $("lesson-progress-dock").hidden = true;
  const completed = practisedRoots(lesson.storageKey);
  completed.add(lesson.id);
  try { localStorage.setItem(lesson.storageKey, JSON.stringify([...completed])); } catch {}
  $("lesson-app").innerHTML = `<section class="lesson-report-card root-lesson-report">
    <h2 tabindex="-1">Root lesson complete!</h2>
    <span class="celebration-mark" aria-hidden="true">★</span>
    <p>You practised the ${rootLessonHebrew(lesson.root.label)} family${lesson.root.gloss ? ` and its meaning, <strong>${escapeHtml(lesson.root.gloss)}</strong>` : ""}.</p>
    <p>${countNoun(completed.size, "root lesson")} completed</p>
    <button type="button" class="lesson-primary-button" data-root-done>${lesson.letterReport ? "Back to letter results" : "Back to the text"}</button>
  </section>`;
  $("lesson-app").querySelector("h2").focus();
  playTones([523.25, 659.25, 783.99, 1046.5], 0.14);
  showLessonConfetti();
}

function finishRootLesson() {
  if (!state.lesson?.stage?.startsWith("root-")) return;
  const previous = state.lesson?.letterReport;
  if (!previous) { returnToReader(); return; }
  state.lesson = previous;
  $("reader-toolbar").hidden = false;
  updateBreadcrumb("read");
  renderLessonReport();
  $("lesson-app").querySelector("[data-continue-after-report]").focus();
}

async function showHebrewUnlocks(container, corpus) {
  const [index] = await Promise.all([hebrewRootsFor(corpus), loadAllWords().catch(() => null)]);
  if (!container.isConnected || state.corpus !== corpus) return;
  if (!index || !state.allWordsLoaded) {
    container.textContent = "Root and base-word totals are unavailable right now.";
    return;
  }
  const known = knownCanonicalLetters();
  const unlockedRoots = Object.entries(index.roots).filter(([, root]) => {
    const letters = Array.from(root.label).filter(char => /[א-ת]/u.test(char));
    return letters.length && letters.every(char => known.has(canonicalCharacter(char)));
  });
  const unlockedLemmas = new Set(state.words.filter(word => word.lemma_id && isWordUnlocked(word))
    .map(word => word.lemma_id));
  const completed = practisedRoots();
  const ready = unlockedRoots.filter(([id]) => !completed.has(id));
  const firstRoot = ready.find(([, root]) => root.lemmas.length > 1) || ready[0] || unlockedRoots[0];
  container.textContent = `You’ve unlocked ${countNoun(unlockedRoots.length, "root")} and ${countNoun(unlockedLemmas.size, "base word")} (lemmas).`;
  if (firstRoot) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "lesson-primary-button secondary";
    button.dataset.practiceRoot = firstRoot[0];
    button.textContent = "Try a root lesson";
    container.after(button);
  }
}
