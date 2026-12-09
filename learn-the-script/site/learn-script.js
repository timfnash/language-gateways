"use strict";

const state = {
  languages: [],
  language: null,
  corpora: [],
  corpus: null,
  letters: [],
  words: [],
  lemmas: [],
  wordCorpus: null,
  unlockLoading: null,
  learnedWords: new Set(),
  newlyUnlockedWords: [],
  unlockedWordsVisible: 50,
  wordLessonsSinceLetter: 0,
  texts: [],
  books: [],
  chapters: [],
  selectedBook: null,
  selectedChapter: null,
  languageRequestId: 0,
  bookRequestId: 0,
  letterByChar: new Map(),
  canonicalByChar: new Map(),
  formByChar: new Map(),
  currentText: null,
  activeLetterIndex: 0,
  activeOccurrence: 0,
  currentOccurrenceCount: 0,
  orientationSlide: 0,
  focusMode: "letter",
  activeWord: null,
  recordTab: "letters",
  wordSort: "frequency",
  lemmaSort: "frequency",
  wordFilter: "learned",
  lemmaFilter: "all",
  highlightedWordId: null,
  recordLemmaId: null,
  allWordsLoaded: false,
  wordsLoading: null,
  activeForm: null,
  readerCase: "lowercase",
  alphabetSort: "frequency",
  alphabetCase: "lowercase",
  chartLetterIndex: null,
  manualLessonSelection: false,
  learningRecords: {},
  lesson: null,
  introduction: null,
  completedLessons: new Set(),
  account: null,
  csrfToken: null,
  savedTexts: [],
  editingSavedTextId: null,
  coach: null,
  audio: null,
  infoReturnFocus: null,
};

const ARABIC_ALIASES = { "ة": "ت", "ى": "ي", "ئ": "ي", "ؤ": "و" };
const ALEF_VARIANTS = new Set(["ا", "أ", "إ", "آ", "ٱ"]);
const DATA_VERSION = "16";
const HEBREW_ROOT_CORPUS = "unfoldingword_uhb_2_1_32";
const ROOT_PAGE_SIZE = 80;
let hebrewRootIndex;
let hebrewRootData;
const READER_VERSION = 3;
const MAX_PASTED_CHARACTERS = 20000;
const LESSON_PROGRESS_COOKIE = "learnScriptLessonProgressV1";
const GUIDE_COOKIE = "learnScriptGuideV2";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 400;
const ORIENTATION_SLIDES = [
  { heading: "DON’T BE AFRAID!", subheading: "OUR TRUE RACE IS HUMAN", credit: "After H. G. Wells (1866–1946)", copy: "Different languages are just different ways that people like us have developed to navigate the world we share. Let’s not turn away from these different perspectives; let’s learn from them." },
  { heading: "START AT THE END", subheading: "", credit: "", copy: "Pick a text in a different script that you want to make some sense of, and we’ll help you to do just that. Take one simple step at a time and see how quickly your confidence and understanding snowball." },
  { heading: "ONE THING AT A TIME", subheading: "", credit: "", copy: "Looking at a different script can be overwhelming, so we’ll highlight one new thing at a time in gold. Things you’ve learned before we’ll display in black; things you’ve not learned yet will be in grey." },
  { heading: "IN FREQUENCY ORDER", subheading: "", credit: "", copy: "We want you to feel comfortable as quickly as possible, so we’ll draw your attention to things in order of how often you’re likely to see them." },
  { heading: "FROM SIMPLE TO COMPLEX", subheading: "", credit: "", copy: "We want you to enjoy the text from the start, so we’ll work from the simpler levels to the more complex: from individual letters to the combinations that make up words. Ready? Let’s go!" },
];
const COACH_STEPS = [
  {
    view: "script", target: ".script-card", title: "Choose a writing system.", waitForAction: true,
  },
  {
    view: "text", target: ".selection-card:not([hidden])", title: "Choose a text to explore.", waitForAction: true,
  },
  {
    view: "read", target: "#letter-info-button", title: "This is the next letter to focus on.",
  },
  {
    view: "read", target: "#start-lesson", title: "Click 'Go' for a brief intro", waitForAction: true, last: true,
  },
];
const $ = (id) => document.getElementById(id);

let activityTracker = null;

function trackActivity(name, extra = {}, letter = currentLetter()) {
  if (!activityTracker) return;
  const details = {};
  if (state.language?.language_key) details.language = state.language.language_key;
  if (name !== "language_selected") {
    const text = state.currentText;
    if (text) {
      details.source_type = ["book", "pasted", "library", "saved", "saved_text"].includes(text.sourceType) ? text.sourceType : "library";
      const ids = { text_id: text.savedTextId, book_id: text.bookId, corpus_id: state.corpus?.corpus_id };
      for (const [key, value] of Object.entries(ids)) {
        if (value != null && /^[A-Za-z0-9_.:-]{1,100}$/.test(String(value))) details[key] = String(value);
      }
      if (Number.isInteger(text.chapterNumber)) details.chapter = text.chapterNumber;
    }
    if (["letter_opened", "letter_focused", "lesson_started", "section_completed", "answer_submitted", "lesson_completed", "review_completed", "audio_played"].includes(name) && letter) {
      details.letter_key = String(letter.letter_key);
      details.form = letter === currentLetter() ? selectedLessonFormType(letter) : primaryLessonFormType(letter);
    }
  }
  activityTracker.track(name, { ...details, ...extra });
}

const feedbackPrompt = { sessionId: null, activeSeconds: 0, shown: new Set(), opening: false, returnFocus: null };
const FEEDBACK_PROMPT_KEY = "learnScriptFeedbackPromptV1";

function setupFeedbackPrompt() {
  window.addEventListener("learning-session-activity", event => {
    const { session_id, active_seconds } = event.detail || {};
    if (!session_id || !Number.isFinite(active_seconds)) return;
    feedbackPrompt.sessionId = session_id;
    feedbackPrompt.activeSeconds = active_seconds;
    void maybeShowFeedbackPrompt();
  });
  setInterval(() => { void maybeShowFeedbackPrompt(); }, 3000);
  $("feedback-close").addEventListener("click", closeFeedbackPrompt);
  $("feedback-later").addEventListener("click", closeFeedbackPrompt);
  $("feedback-modal").addEventListener("click", event => {
    if (event.target === $("feedback-modal")) closeFeedbackPrompt();
  });
  $("feedback-modal").addEventListener("keydown", event => {
    if (event.key !== "Tab") return;
    const controls = Array.from($("feedback-modal").querySelectorAll("button:not(:disabled), textarea"));
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  });
  $("feedback-message").addEventListener("input", () => {
    $("feedback-submit").disabled = !$("feedback-message").value.trim();
  });
  $("feedback-form").addEventListener("submit", event => {
    event.preventDefault();
    const message = $("feedback-message").value.trim();
    if (!message) { $("feedback-message").focus(); return; }
    window.location.href = feedbackMailto(message);
    $("feedback-status").textContent = "Your email app should open with a draft. Send it there when you’re ready.";
    $("feedback-status").hidden = false;
  });
}

function feedbackMailto(message) {
  return `mailto:feedback@languagegateways.com?subject=${encodeURIComponent("Language Gateways feedback")}&body=${encodeURIComponent(message)}`;
}

function feedbackCanOpen() {
  if (state.introduction || document.hidden || !document.hasFocus() || state.coach || $("reader-menu").open || !$("feedback-modal").hidden) return false;
  if (["account-modal", "alphabet-modal", "info-modal"].some(id => !$(id).hidden)) return false;
  // Wait for a natural break instead of covering an answer in progress.
  return !state.lesson || (!state.lesson.busy && ["intro", "report"].includes(state.lesson.stage));
}

async function maybeShowFeedbackPrompt() {
  const sessionId = feedbackPrompt.sessionId;
  if (!sessionId || feedbackPrompt.activeSeconds < 300 || feedbackPrompt.shown.has(sessionId)
    || feedbackPrompt.opening || !feedbackCanOpen()) return;
  feedbackPrompt.opening = true;
  const show = () => {
    if (feedbackPrompt.sessionId !== sessionId || !feedbackCanOpen()) return;
    try {
      if (localStorage.getItem(FEEDBACK_PROMPT_KEY) === sessionId) {
        feedbackPrompt.shown.add(sessionId);
        return;
      }
      localStorage.setItem(FEEDBACK_PROMPT_KEY, sessionId);
    } catch {}
    feedbackPrompt.shown.add(sessionId);
    feedbackPrompt.returnFocus = document.activeElement;
    $("feedback-modal").hidden = false;
    $("feedback-message").focus();
  };
  try {
    if (navigator.locks) await navigator.locks.request("learning-feedback-prompt", show);
    else show();
  } finally { feedbackPrompt.opening = false; }
}

function closeFeedbackPrompt() {
  $("feedback-modal").hidden = true;
  if (feedbackPrompt.returnFocus?.isConnected) feedbackPrompt.returnFocus.focus();
}

async function fetchJSON(path) {
  const separator = path.includes("?") ? "&" : "?";
  const response = await fetch(`${path}${separator}v=${DATA_VERSION}`);
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || `Could not load ${path}`);
  }
  return response.json();
}

async function apiJSON(path, options = {}) {
  const method = options.method || "GET";
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && state.csrfToken) headers["X-CSRF-Token"] = state.csrfToken;
  const response = await fetch(path, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  if (response.status === 204) return null;
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Could not complete ${method} ${path}`);
  return payload;
}

async function boot() {
  setupEvents();
  readLessonProgress();
  try {
    const [account, languages] = await Promise.all([
      fetchJSON("/api/me"),
      fetchJSON("/api/languages"),
    ]);
    state.account = account;
    state.csrfToken = account.csrf_token;
    state.languages = languages;
    if (account.authenticated) await importGuestWordProgress(account);
    activityTracker = new LearningActivity(() => state.csrfToken);
    renderAccountState();
    renderLanguageCards();
    const savedSession = window.location.hash === "#read" ? readSavedReader() : null;
    if (state.account?.authenticated && savedSession?.ownerId === null && savedSession.currentText?.languageKey) {
      await selectLanguage(savedSession.currentText.languageKey, false);
      if (restoreReader(savedSession)) {
        if (INTRODUCTIONS[state.language.language_key]) mergeIntroProgress(readIntroProgress("guest"));
        saveReader();
        saveReaderPosition();
        startResumedLesson();
        return;
      }
    }
    if (state.account?.authenticated && await resumeAccountReader()) return;
    if (!state.account?.authenticated && savedSession?.currentText?.languageKey) {
      await selectLanguage(savedSession.currentText.languageKey, false);
      if (restoreReader(savedSession)) return;
    }
    setView("script");
  } catch (error) {
    setView("script");
    $("language-list").innerHTML = `<p class="home-message">${escapeHtml(error.message || "The letter data could not be loaded.")}</p>`;
  }
}

function setupEvents() {
  setupFeedbackPrompt();
  renderOrientation();
  $("language-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-language]");
    if (button) selectLanguage(button.dataset.language, true);
  });
  $("orientation-start").addEventListener("click", advanceOrientation);
  $("menu-orientation").addEventListener("click", () => { $("reader-menu").open = false; showOrientation(); });
  $("menu-script").addEventListener("click", () => { $("reader-menu").open = false; showLanguagePicker(); });
  $("reader-level-selector").addEventListener("click", async event => {
    const level = event.target.closest("[data-reader-level]")?.dataset.readerLevel;
    if (!level) return;
    if (level === "root") {
      void openRootBrowser(event.target.closest("button"));
      return;
    }
    if (state.lesson) clearLessonUi();
    if (level === "letter") { state.focusMode = "letter"; state.activeWord = null; showReader(); return; }
    if (level === "word" && state.currentText) {
      const text = state.currentText;
      await loadAllWords().catch(() => {});
      if (state.currentText !== text || state.lesson || state.introduction) return;
      const words = new Map(state.words.map(word => [normalizeWordForMatch(word.normalized_word || word.display_word), word]));
      const first = extractWords(text.text).find(token => words.has(normalizeWordForMatch(token.text)));
      state.focusMode = "word";
      state.activeWord = first ? words.get(normalizeWordForMatch(first.text)) : null;
      state.activeOccurrence = 0;
      showReader();
      return;
    }
    openAlphabetChart();
    void switchRecordTab(level === "lemma" ? "lemmas" : "words");
  });
  $("restart-tour").addEventListener("click", restartGuide);
  document.querySelectorAll("[data-go-text]").forEach((button) => button.addEventListener("click", showTextPicker));
  $("find-letters").addEventListener("click", openSelectedText);
  $("open-chapter").addEventListener("click", openSelectedChapter);
  $("corpus-select").addEventListener("change", renderTextOptions);
  $("text-select").addEventListener("change", () => {
    if ($("text-select").value) clearPasteFields();
  });
  $("paste-input").addEventListener("input", () => {
    if ($("paste-input").value.trim()) $("text-select").value = "";
  });
  $("save-pasted-text").addEventListener("change", renderPasteAccountControls);
  $("paste-sign-in").addEventListener("click", openAccountModal);
  $("menu-account").addEventListener("click", () => {
    $("reader-menu").open = false;
    if (state.account?.authenticated) signOut(); else openAccountModal();
  });
  document.addEventListener("click", event => {
    if (!$("reader-menu").contains(event.target)) $("reader-menu").open = false;
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && $("reader-menu").open) {
      event.preventDefault();
      event.stopImmediatePropagation();
      $("reader-menu").open = false;
      $("reader-menu").querySelector("summary").focus();
    }
  });
  new ResizeObserver(() => {
    document.documentElement.style.setProperty("--lesson-top", `${document.querySelector(".top-chrome").offsetHeight}px`);
  }).observe(document.querySelector(".top-chrome"));
  // Reserve the full pinned area, including status text when it wraps.
  const dockObserver = new ResizeObserver(() => {
    document.documentElement.style.setProperty("--reader-dock-height", `${$("site-footer").offsetHeight}px`);
    document.documentElement.style.setProperty("--lesson-dock-height", `${$("lesson-progress-dock").offsetHeight}px`);
  });
  dockObserver.observe($("site-footer"));
  dockObserver.observe($("lesson-progress-dock"));
  let swipeStart = null;
  $("passage-text").addEventListener("touchstart", event => {
    swipeStart = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
  }, { passive: true });
  $("passage-text").addEventListener("touchend", event => {
    if (!swipeStart || state.lesson || state.introduction) return;
    const dx = event.changedTouches[0].clientX - swipeStart.x;
    const dy = event.changedTouches[0].clientY - swipeStart.y;
    swipeStart = null;
    if (Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy) * 1.5) moveLetter(dx < 0 ? 1 : -1);
  }, { passive: true });
  $("account-button").addEventListener("click", openAccountModal);
  $("account-close").addEventListener("click", closeAccountModal);
  $("account-modal").addEventListener("click", (event) => {
    if (event.target === $("account-modal")) closeAccountModal();
    const edit = event.target.closest("[data-edit-saved-text]");
    if (edit) editSavedText(edit.dataset.editSavedText);
    const remove = event.target.closest("[data-delete-saved-text]");
    if (remove) deleteSavedText(remove.dataset.deleteSavedText);
  });
  $("profile-form").addEventListener("submit", saveProfile);
  $("show-password-login").addEventListener("click", () => showAuthView("login"));
  $("show-password-register").addEventListener("click", () => showAuthView("register"));
  $("password-login-form").addEventListener("submit", passwordLogin);
  $("password-register-form").addEventListener("submit", passwordRegister);
  $("sign-out").addEventListener("click", signOut);
  $("delete-account").addEventListener("click", deleteAccount);
  $("book-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-book-id]");
    if (button) selectBook(Number(button.dataset.bookId));
  });
  $("chapter-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-chapter]");
    if (button) selectChapter(Number(button.dataset.chapter));
  });
  $("letter-info-button").addEventListener("click", () => openInfo("letter"));
  $("info-close").addEventListener("click", closeInfo);
  $("info-modal").addEventListener("click", (event) => {
    const viewWords = event.target.closest("[data-view-lemma-words]");
    if (viewWords) void viewLemmaWords(Number(viewWords.dataset.viewLemmaWords));
    const wordAudio = event.target.closest("[data-word-speech]");
    if (wordAudio) speakWord(wordAudio.dataset.wordSpeech, wordAudio);

    if (event.target === $("info-modal")) closeInfo();
    const audioButton = event.target.closest("[data-modal-audio]");
    if (audioButton) playAudio(audioButton.dataset.modalAudio, audioButton);
    const lemmaButton = event.target.closest("[data-open-word-lemma]");
    if (lemmaButton) void openLemmaInfo(Number(lemmaButton.dataset.openWordLemma));
    const rootButton = event.target.closest("[data-open-root]");
    if (rootButton) void openRootInfo(rootButton.dataset.openRoot);
    const practice = event.target.closest("[data-practice-root]");
    if (practice) void startRootLesson(practice.dataset.practiceRoot, practice);
    if (event.target.closest("[data-browse-roots]")) void openRootBrowser();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !$("feedback-modal").hidden) closeFeedbackPrompt();
    else if (event.key === "Escape" && !$("account-modal").hidden) closeAccountModal();
    else if (event.key === "Escape" && state.coach) finishGuide();
    else if (event.key === "Escape" && !$("info-modal").hidden) closeInfo();
    else if (event.key === "Escape" && !$("alphabet-modal").hidden) dismissAlphabetChart();
    else if (event.key === "Escape" && state.lesson?.stage?.startsWith("root-")) finishRootLesson();
    else if (event.key === "Escape" && state.lesson?.family) returnToLetterResults();
    else if (event.key === "Escape" && document.body.classList.contains("lesson-active")) returnToReader();
  });
  $("letter-back").addEventListener("click", () => moveOccurrence(-1));
  $("letter-next").addEventListener("click", () => moveOccurrence(1));
  $("start-lesson").addEventListener("click", () => {
    if (state.focusMode === "word" && state.activeWord) startWordLesson(state.activeWord.word_id);
    else if ((!state.manualLessonSelection && introRequired()) || (state.coach && INTRODUCTIONS[state.language?.language_key])) startIntroduction();
    else startLesson(state.activeLetterIndex);
  });
  $("alphabet-button").addEventListener("click", openAlphabetChart);
  $("alphabet-close").addEventListener("click", dismissAlphabetChart);
  $("alphabet-modal").addEventListener("click", (event) => {
    if (event.target.closest("[data-open-intro]")) { closeAlphabetChart(); startIntroduction(); return; }
    if (event.target === $("alphabet-modal")) closeAlphabetChart();
    const sortButton = event.target.closest("[data-chart-sort]");
    if (sortButton) {
      state.alphabetSort = sortButton.dataset.chartSort;
      renderAlphabetChart();
    }
    const caseButton = event.target.closest("[data-chart-case]");
    if (caseButton) {
      state.alphabetCase = caseButton.dataset.chartCase;
      renderAlphabetButton();
      renderAlphabetChart();
    }
    const letterButton = event.target.closest("[data-chart-letter]");
    if (letterButton) openLetterPage(Number(letterButton.dataset.chartLetter));
    if (event.target.closest("[data-letter-back]")) {
      const index = state.chartLetterIndex;
      showAlphabetOverview(state.progressRecordOpen);
      $("alphabet-grid").querySelector(`[data-chart-letter="${index}"]`)?.focus();
    }
    const audioButton = event.target.closest("[data-modal-audio]");
    if (audioButton) playAudio(audioButton.dataset.modalAudio, audioButton);
    const formButton = event.target.closest("[data-letter-form]");
    if (formButton) {
      const index = state.chartLetterIndex;
      const formType = formButton.dataset.letterForm;
      closeAlphabetChart();
      focusLetter(index);
      state.activeForm = formType;
      if (state.language.language_key === "greek") state.readerCase = formType;
      startLesson(index, { skipIntroduction: true });
    }
    if (event.target.closest("[data-letter-focus]")) {
      const index = state.chartLetterIndex;
      closeAlphabetChart();
      focusLetter(index, { manual: true });
    }
    const recordTab = event.target.closest("[data-record-tab]");
    if (recordTab) { state.recordLemmaId = null; switchRecordTab(recordTab.dataset.recordTab); }
    const viewWords = event.target.closest("[data-view-lemma-words]");
    if (viewWords) void viewLemmaWords(Number(viewWords.dataset.viewLemmaWords));
    if (event.target.closest("[data-clear-lemma-filter]")) { state.recordLemmaId = null; renderWordsRecord(); }
    const progressLevel = event.target.closest("[data-progress-level]");
    if (progressLevel?.dataset.progressLevel === "roots") {
      void openRootBrowser(progressLevel, { progress: true });
    } else if (progressLevel) {
      switchRecordTab(progressLevel.dataset.progressLevel);
    }
    const wordSort = event.target.closest("[data-word-sort]");
    if (wordSort) { state.wordSort = wordSort.dataset.wordSort; renderWordsRecord(); }
    const lemmaSort = event.target.closest("[data-lemma-sort]");
    if (lemmaSort) { state.lemmaSort = lemmaSort.dataset.lemmaSort; renderLemmasRecord(); }
    const wordFilter = event.target.closest("[data-word-filter]");
    if (wordFilter) { state.wordFilter = wordFilter.dataset.wordFilter; renderWordsRecord(); }
    const lemmaFilter = event.target.closest("[data-lemma-filter]");
    if (lemmaFilter) { state.lemmaFilter = lemmaFilter.dataset.lemmaFilter; renderLemmasRecord(); }
    const wordContext = event.target.closest("[data-word-context]");
    if (wordContext) { closeAlphabetChart(); focusWord(Number(wordContext.dataset.wordContext)); }
    const wordLearn = event.target.closest("[data-word-learn]");
    if (wordLearn) { closeAlphabetChart(); startWordLesson(Number(wordLearn.dataset.wordLearn)); }
    const wordInfo = event.target.closest("[data-word-info]");
    if (wordInfo) void openWordInformation(wordInfo.dataset.wordInfo, wordInfo, Number(wordInfo.dataset.wordId));
    const lemmaInfo = event.target.closest("[data-lemma-info]");
    if (lemmaInfo) openLemmaInfo(Number(lemmaInfo.dataset.lemmaInfo));
    const baseWord = event.target.closest("[data-start-base-word]");
    if (baseWord) void startBaseWordLesson(Number(baseWord.dataset.startBaseWord), baseWord);
  });
  document.querySelectorAll("[data-reader-case]").forEach((button) => {
    button.addEventListener("click", () => {
      state.readerCase = button.dataset.readerCase;
      state.activeForm = state.readerCase;
      renderReader();
      if (state.lesson) renderLesson();
    });
  });
  $("passage-text").addEventListener("click", handleLessonChoice);
  $("lesson-instruction-row").addEventListener("click", (event) => {
    const wordInfo = event.target.closest("[data-word-info]");
    if (wordInfo) void openWordInformation(wordInfo.dataset.wordInfo, wordInfo, Number(wordInfo.dataset.wordId));
    const audioButton = event.target.closest("[data-lesson-audio]");
    if (audioButton) playAudio(audioButton.dataset.lessonAudio, audioButton);
    const wordAudioButton = event.target.closest("[data-word-speech]");
    if (wordAudioButton) speakWord(wordAudioButton.dataset.wordSpeech, wordAudioButton);
    const showMeButton = event.target.closest("[data-show-me]");
    if (showMeButton) event.preventDefault();
    if (event.target.closest("[data-lesson-next]")) advanceLesson();
  });
  $("lesson-app").addEventListener("click", (event) => {
    const practice = event.target.closest("[data-practice-root]");
    if (practice) void startRootLesson(practice.dataset.practiceRoot, practice);
    const baseWord = event.target.closest("[data-start-base-word]");
    if (baseWord) void startBaseWordLesson(Number(baseWord.dataset.startBaseWord), baseWord);
    if (event.target.closest("[data-family-done]")) returnToLetterResults();
    const rootAnswer = event.target.closest("[data-root-answer]");
    if (rootAnswer) answerRootChoice(rootAnswer);
    if (event.target.closest("[data-root-next]")) advanceRootLesson();
    if (event.target.closest("[data-root-done]")) finishRootLesson();
    const wordInfo = event.target.closest("[data-word-info]");
    if (wordInfo) void openWordInformation(wordInfo.dataset.wordInfo, wordInfo, Number(wordInfo.dataset.wordId));
    const lemmaButton = event.target.closest("[data-open-word-lemma]");
    if (lemmaButton) {
      state.infoReturnFocus = lemmaButton;
      openLemmaInfo(Number(lemmaButton.dataset.openWordLemma));
    }

    const audioButton = event.target.closest("[data-lesson-audio]");
    if (audioButton) playAudio(audioButton.dataset.lessonAudio, audioButton);
    const wordAudioButton = event.target.closest("[data-word-speech]");
    if (wordAudioButton) speakWord(wordAudioButton.dataset.wordSpeech, wordAudioButton);
    if (event.target.closest("[data-return-reader]")) returnToReader();
    if (event.target.closest("[data-return-word-reader]")) returnToWordInText();
    const translationToggle = event.target.closest("[data-toggle-translation]");
    if (translationToggle) toggleVerseTranslation(translationToggle);
    if (event.target.closest("[data-lesson-next]")) advanceLesson();
    const isolatedChoice = event.target.closest("[data-isolated-choice]");
    if (isolatedChoice) answerIsolatedChoice(isolatedChoice);
    const wordChoice = event.target.closest("[data-word-choice]");
    if (wordChoice) answerWordChoice(wordChoice);
    const phraseWord = event.target.closest("[data-phrase-word]");
    if (phraseWord) answerPhraseWord(phraseWord);
    if (event.target.closest("[data-continue-after-report]")) continueAfterLesson();
    const unlockedWord = event.target.closest("[data-start-word]");
    if (unlockedWord) startWordLesson(Number(unlockedWord.dataset.startWord));
    if (event.target.closest("[data-show-more-words]")) {
      state.unlockedWordsVisible += 50;
      renderUnlockedWords();
    }
    if (event.target.closest("[data-next-letter]")) continueToNextLetter();
    if (event.target.closest("[data-focus-unlocked]")) {
      const next = availableUnlockedWords().sort((a, b) => a.rank - b.rank)[0];
      if (next) focusWord(next); else continueToNextLetter();
    }
    const targetWord = event.target.closest("[data-target-word]");
    if (targetWord) answerTargetWord(targetWord);
    const glossChoice = event.target.closest("[data-gloss-choice]");
    if (glossChoice) answerGlossChoice(glossChoice);
    if (event.target.closest("[data-word-next]")) advanceWordLesson();
  });
  $("lesson-instruction-row").addEventListener("pointerdown", event => {
    const button = event.target.closest("[data-show-me]");
    if (button) { document.body.classList.add("show-lesson-answer"); button.setAttribute("aria-pressed", "true"); }
  });
  for (const eventName of ["pointerup", "pointercancel", "pointerleave"]) {
    document.addEventListener(eventName, () => {
      document.body.classList.remove("show-lesson-answer");
      document.querySelector("[data-show-me]")?.setAttribute("aria-pressed", "false");
    });
  }
  $("lesson-instruction-row").addEventListener("keydown", event => {
    if (event.target.closest("[data-show-me]") && (event.key === " " || event.key === "Enter")) {
      event.preventDefault(); document.body.classList.add("show-lesson-answer"); event.target.setAttribute("aria-pressed", "true");
    }
  });
  $("lesson-instruction-row").addEventListener("keyup", event => {
    if (event.target.closest("[data-show-me]")) { document.body.classList.remove("show-lesson-answer"); event.target.setAttribute("aria-pressed", "false"); }
  });
  window.addEventListener("scroll", constrainLessonScroll, { passive: true });
  for (const eventName of ["wheel", "touchstart", "keydown"]) {
    window.addEventListener(eventName, interruptLessonScroll, { passive: true });
  }
  window.addEventListener("touchstart", () => { lessonScroll.touching = true; }, { passive: true });
  for (const eventName of ["touchend", "touchcancel"]) {
    window.addEventListener(eventName, () => { lessonScroll.touching = false; constrainLessonScroll(); }, { passive: true });
  }
  window.addEventListener("resize", () => requestAnimationFrame(constrainLessonScroll));
  new ResizeObserver(() => requestAnimationFrame(constrainLessonScroll)).observe($("lesson-instruction-row"));
}

function renderAccountState() {
  const authenticated = Boolean(state.account?.authenticated && state.account.user);
  const user = state.account?.user;
  $("menu-account").textContent = authenticated ? "Sign out" : "Sign in";
  $("account-label").textContent = authenticated ? (user.display_name || "Profile") : "Sign In";
  $("account-avatar").hidden = !authenticated || !user.avatar_url;
  if (authenticated && user.avatar_url) $("account-avatar").src = user.avatar_url;
  $("signed-out-panel").hidden = authenticated;
  $("signed-in-panel").hidden = !authenticated;
  if (authenticated) {
    $("profile-email").textContent = user.email;
    $("profile-name").value = user.display_name;
    $("profile-auto-skip").checked = Boolean(user.auto_skip_completed);
    $("profile-avatar").hidden = !user.avatar_url;
    if (user.avatar_url) $("profile-avatar").src = user.avatar_url;
    $("profile-auth-method").textContent = user.auth_methods?.includes("password")
      ? "Email and password"
      : "Google account";
    const sharedAccountLink = $("shared-account-link");
    if (sharedAccountLink) {
      sharedAccountLink.hidden = !state.account.shared_account_url;
      if (state.account.shared_account_url) {
        sharedAccountLink.href = state.account.shared_account_url;
        $("profile-auth-method").textContent = "Language Gateways account";
      }
    }
  }
  const googleEnabled = Boolean(state.account?.google_enabled);
  $("google-sign-in").setAttribute("aria-disabled", String(!googleEnabled));
  $("auth-config-message").hidden = googleEnabled;
  $("auth-config-message").textContent = googleEnabled
    ? ""
    : "Google sign-in is waiting for its local OAuth credentials.";
  renderPasteAccountControls();
}

function showAuthView(view) {
  const registering = view === "register";
  $("password-login-form").hidden = registering;
  $("password-register-form").hidden = !registering;
  $("show-password-login").classList.toggle("active", !registering);
  $("show-password-register").classList.toggle("active", registering);
  $("show-password-login").setAttribute("aria-selected", String(!registering));
  $("show-password-register").setAttribute("aria-selected", String(registering));
  setAuthMessage("");
  (registering ? $("register-email") : $("login-identifier")).focus();
}

function setAuthMessage(message, error = false) {
  $("auth-message").textContent = message;
  $("auth-message").hidden = !message;
  $("auth-message").classList.toggle("error", error);
}

async function passwordLogin(event) {
  event.preventDefault();
  setAuthMessage("");
  const submit = event.submitter;
  if (submit) submit.disabled = true;
  try {
    const account = await apiJSON("/api/auth/login", {
      method: "POST",
      body: {
        identifier: $("login-identifier").value.trim(),
        password: $("login-password").value,
      },
    });
    $("login-password").value = "";
    await completePasswordAuthentication(account);
  } catch (error) {
    setAuthMessage(error.message, true);
  } finally {
    if (submit) submit.disabled = false;
  }
}

async function passwordRegister(event) {
  event.preventDefault();
  setAuthMessage("");
  const password = $("register-password").value;
  if (password !== $("register-password-confirm").value) {
    setAuthMessage("The passwords do not match.", true);
    return;
  }
  const submit = event.submitter;
  if (submit) submit.disabled = true;
  try {
    const account = await apiJSON("/api/auth/register", {
      method: "POST",
      body: {
        email: $("register-email").value.trim(),
        password,
      },
    });
    $("register-password").value = "";
    $("register-password-confirm").value = "";
    if (account.confirmation_required) {
      setAuthMessage("Check your inbox to confirm your email, then sign in.");
      return;
    }
    await completePasswordAuthentication(account);
  } catch (error) {
    setAuthMessage(error.message, true);
  } finally {
    if (submit) submit.disabled = false;
  }
}

async function completePasswordAuthentication(account) {
  const guestIntroLanguage = state.language?.language_key;
  const guestIntro = state.language && !state.account?.authenticated ? readIntroProgress() : null;
  state.account = account;
  state.csrfToken = account.csrf_token;
  ++state.languageRequestId;
  activityTracker?.resetIdentity();
  trackActivity("page_view", { view: document.body.dataset.view || "script" });
  renderAccountState();
  await loadSavedTexts();
  if (document.body.dataset.view !== "read" && await resumeAccountReader()) {
    closeAccountModal();
    return;
  }
  if (document.body.dataset.view === "read" && state.currentText) {
    saveReader();
    saveReaderPosition();
  }
  if (state.language) {
    const language = state.language;
    if (document.body.dataset.view !== "read") {
      await selectLanguage(language.language_key, true);
      return;
    }
    await importGuestWordProgress(account);
    const [letterResult, wordResult] = await Promise.allSettled([
      apiJSON(`/api/progress?language=${encodeURIComponent(language.language_key)}`),
      apiJSON(`/api/word-progress?language=${encodeURIComponent(language.language_key)}`),
    ]);
    if (state.language === language && state.account === account) {
      const records = letterResult.status === "fulfilled" ? letterResult.value : {completed:[],introduction:null};
      const wordProgress = wordResult.status === "fulfilled" ? wordResult.value : {completed:[]};
      if (letterResult.status === "rejected") console.warn("Account letter progress could not be loaded", letterResult.reason);
      if (wordResult.status === "rejected") console.warn("Account word progress could not be loaded", wordResult.reason);
      mergeIntroProgress(records.introduction);
      if (guestIntro && guestIntroLanguage === language.language_key) { mergeIntroProgress(guestIntro); persistIntroProgress(readIntroProgress()); }
      state.learningRecords = {};
      state.completedLessons = completedLessonsForLanguage(language.language_key);
      records.completed.forEach(record => {
        const key = `${record.letter_key}:${record.form_type}`;
        state.learningRecords[key] = record;
        state.completedLessons.add(key);
      });
      state.learnedWords = storedWordProgress(language.language_key);
      wordProgress.completed.forEach(record => state.learnedWords.add(`${record.corpus_key}:${record.normalized_word}`));
      saveWordProgress(language.language_key);
      if (document.body.dataset.view === "read") { if (state.introduction) { state.introduction.progress = readIntroProgress(); renderIntroduction(); } else renderReader(); }
    }
  }
}

async function openAccountModal() {
  if (state.coach) finishGuide();
  $("google-sign-in").href = state.currentText && document.body.dataset.view === "read"
    ? "/auth/google?return_to=%2F%23read"
    : "/auth/google";
  $("account-modal").hidden = false;
  $("account-close").focus();
  if (state.account?.authenticated) await loadSavedTexts();
}

function closeAccountModal() {
  $("account-modal").hidden = true;
  $("account-button").focus();
}

async function saveProfile(event) {
  event.preventDefault();
  setProfileMessage("");
  try {
    const user = await apiJSON("/api/me", {
      method: "PATCH",
      body: {
        display_name: $("profile-name").value.trim(),
        auto_skip_completed: $("profile-auto-skip").checked,
      },
    });
    state.account.user = user;
    renderAccountState();
    setProfileMessage("Profile saved.");
    if (document.body.dataset.view === "read") { if (state.introduction) { state.introduction.progress = readIntroProgress(); renderIntroduction(); } else renderReader(); }
  } catch (error) {
    setProfileMessage(error.message, true);
  }
}

function setProfileMessage(message, error = false) {
  $("profile-message").textContent = message;
  $("profile-message").hidden = !message;
  $("profile-message").classList.toggle("error", error);
}

async function signOut() {
  setProfileMessage("");
  try {
    await activityTracker?.flush();
    await state.readerPositionWrite;
    if (activityTracker) activityTracker.paused = true;
    await apiJSON("/api/logout", { method: "POST" });
    window.location.reload();
  } catch (error) {
    if (activityTracker) activityTracker.paused = false;
    setProfileMessage(error.message, true);
  }
}

async function deleteAccount() {
  const confirmed = window.confirm("Delete your profile, saved progress, and every pasted text? This cannot be undone.");
  if (!confirmed) return;
  setProfileMessage("");
  try {
    await apiJSON("/api/me", { method: "DELETE" });
    try {
      localStorage.removeItem(readerStorageKey());
      sessionStorage.removeItem("learnScriptReader");
    } catch {}
    window.location.reload();
  } catch (error) {
    setProfileMessage(error.message, true);
  }
}

async function loadSavedTexts() {
  try {
    state.savedTexts = await apiJSON("/api/saved-texts");
    renderSavedTextManager();
  } catch (error) {
    $("saved-text-list").innerHTML = `<p class="saved-text-empty">${escapeHtml(error.message)}</p>`;
  }
}

function renderSavedTextManager() {
  $("saved-text-count").textContent = `${state.savedTexts.length} saved`;
  if (!state.savedTexts.length) {
    $("saved-text-list").innerHTML = '<p class="saved-text-empty">Paste a text, add its source, and choose “Save to My pasted texts”.</p>';
    return;
  }
  $("saved-text-list").innerHTML = state.savedTexts.map((item) => `
    <article class="saved-text-item">
      <strong>${escapeHtml(item.title)}</strong>
      <small>${escapeHtml(item.language_key)} · ${escapeHtml(item.source_url || item.source_note || "Source recorded")}</small>
      <div class="saved-text-actions">
        <button type="button" data-edit-saved-text="${escapeHtml(item.text_id)}">Edit</button>
        <button type="button" data-delete-saved-text="${escapeHtml(item.text_id)}">Delete</button>
      </div>
    </article>
  `).join("");
}

async function editSavedText(textId) {
  const item = state.savedTexts.find((saved) => saved.text_id === textId);
  if (!item) return;
  closeAccountModal();
  if (state.language?.language_key !== item.language_key) await selectLanguage(item.language_key, true);
  else showTextPicker();
  state.editingSavedTextId = item.text_id;
  $("paste-input").value = item.content;
  $("paste-title").value = item.title;
  $("paste-source-url").value = item.source_url || "";
  $("paste-source-note").value = item.source_note || "";
  $("save-pasted-text").checked = true;
  $("text-select").value = "";
  renderPasteAccountControls();
  $("paste-input").focus();
}

async function deleteSavedText(textId) {
  const item = state.savedTexts.find((saved) => saved.text_id === textId);
  if (!item || !window.confirm(`Delete “${item.title}” from My pasted texts?`)) return;
  try {
    await apiJSON(`/api/saved-texts/${encodeURIComponent(textId)}`, { method: "DELETE" });
    state.savedTexts = state.savedTexts.filter((saved) => saved.text_id !== textId);
    renderSavedTextManager();
    if (state.language?.language_key === item.language_key) {
      state.texts = state.texts.filter((text) => text.text_id !== textId);
      const personal = state.corpora.find((corpus) => corpus.corpus_key === "my_pasted_texts");
      if (personal) personal.text_count = Math.max(0, Number(personal.text_count) - 1);
      if (document.body.dataset.view === "text") {
        renderCorpusOptions();
        renderTextOptions();
      }
    }
  } catch (error) {
    setProfileMessage(error.message, true);
  }
}

function renderPasteAccountControls() {
  const authenticated = Boolean(state.account?.authenticated);
  $("paste-account-prompt").hidden = authenticated;
  $("save-pasted-row").hidden = !authenticated;
  $("paste-metadata").hidden = !authenticated || !$("save-pasted-text").checked;
}

function clearPasteFields() {
  state.editingSavedTextId = null;
  $("paste-input").value = "";
  $("paste-title").value = "";
  $("paste-source-url").value = "";
  $("paste-source-note").value = "";
}

function renderLanguageCards() {
  const sample = { arabic: "أ ب ت", greek: "α β γ", hebrew: "א ב ג" };
  $("language-list").innerHTML = state.languages.filter((language) => language.language_key !== "arabic").map((language) => `
    <button class="language-option" type="button" role="listitem"
      data-language="${escapeHtml(language.language_key)}" ${language.available ? "" : "disabled"}>
      <span>
        <strong>${escapeHtml(language.name)}</strong>
        <small>${escapeHtml(language.native_name)}</small>
      </span>
      <b dir="${escapeHtml(language.direction)}" lang="${escapeHtml(language.iso_code)}">
        ${escapeHtml(sample[language.language_key] || "")}
      </b>
      <span aria-hidden="true">→</span>
    </button>
  `).join("");
}

async function selectLanguage(languageKey, showPicker = true) {
  const language = state.languages.find((item) => item.language_key === languageKey);
  if (!language?.available) return;
  const requestId = ++state.languageRequestId;
  const account = state.account;
  const isCurrent = () => requestId === state.languageRequestId && state.account === account;
  hideMessage("language-message");
  state.language = language;
  state.currentText = null;
  state.selectedBook = null;
  state.selectedChapter = null;
  state.chapters = [];
  state.readerCase = "lowercase";

  const requests = [
    fetchJSON(`/api/letters?language=${encodeURIComponent(languageKey)}`),
    fetchJSON(`/api/corpora?language=${encodeURIComponent(languageKey)}`),
  ];
  requests.push(
    languageKey === "arabic"
      ? fetchJSON(`/api/texts?language=${encodeURIComponent(languageKey)}`)
      : fetchJSON(`/api/books?language=${encodeURIComponent(languageKey)}`)
  );
  let payload;
  let corpora;
  let selectable;
  try {
    [payload, corpora, selectable] = await Promise.all(requests);
  } catch (error) {
    if (!isCurrent()) return;
    state.language = null;
    if (!showPicker) throw error;
    showMessage("language-message", error.message || `Could not load ${language.name}. Try again.`);
    return;
  }
  if (!isCurrent()) return;
  let wordCorpus = null;
  try {
    const wordPayload = await fetchJSON(`/api/words?corpus_id=${encodeURIComponent(payload.corpus.corpus_id)}&limit=1`);
    wordCorpus = wordPayload.corpus;
  } catch (error) {
    if (!isCurrent()) return;
    console.warn("Word-level data could not be loaded", error);
  }
  if (!isCurrent()) return;
  const learnedWords = storedWordProgress(languageKey);
  const storedLessonKeys = completedLessonsForLanguage(languageKey);
  const learningRecords = account?.authenticated ? {} : readLearningRecords(languageKey);
  let introduction = null;
  if (account?.authenticated) {
    const [letterResult, wordResult] = await Promise.allSettled([
      apiJSON(`/api/progress?language=${encodeURIComponent(languageKey)}`),
      apiJSON(`/api/word-progress?language=${encodeURIComponent(languageKey)}`),
    ]);
    if (!isCurrent()) return;
    if (letterResult.status === "fulfilled") {
      const accountProgress = letterResult.value;
      introduction = accountProgress.introduction;
      accountProgress.completed.forEach((item) => {
        const key = `${item.letter_key}:${item.form_type}`;
        storedLessonKeys.add(key);
        learningRecords[key] = item;
      });
    } else console.warn("Account letter progress could not be loaded", letterResult.reason);
    if (wordResult.status === "fulfilled") wordResult.value.completed.forEach(item => learnedWords.add(`${item.corpus_key}:${item.normalized_word}`));
    else console.warn("Account word progress could not be loaded", wordResult.reason);
  }
  if (!isCurrent()) return;
  trackActivity("language_selected", { language: languageKey });
  state.corpus = payload.corpus;
  state.newlyUnlockedWords = [];
  state.unlockLoading = null;
  state.corpora = corpora;
  state.letters = payload.letters;
  state.allWordsLoaded = false;
  state.wordsLoading = null;
  state.words = [];
  state.wordCorpus = wordCorpus;
  state.lemmas = [];
  state.recordLemmaId = null;
  state.learnedWords = learnedWords;
  state.learningRecords = learningRecords;
  if (introduction) mergeIntroProgress(introduction);
  state.completedLessons = new Set();
  payload.letters.forEach((letter) => {
    const legacyKey = String(letter?.letter_id ?? letter?.canonical_char ?? "");
    lessonFormTypes(letter).forEach((formType) => {
      const key = lessonProgressKey(letter, formType);
      const legacyFormKey = `${legacyKey}:${formType}`;
      if (storedLessonKeys.has(key) || storedLessonKeys.has(legacyFormKey)
        || (formType === primaryLessonFormType(letter) && storedLessonKeys.has(legacyKey))) {
        state.completedLessons.add(key);
      }
    });
  });
  state.texts = languageKey === "arabic" ? selectable : [];
  state.books = languageKey === "arabic" ? [] : selectable;
  rebuildCharacterMaps();
  renderAlphabetButton();
  prepareTextPicker();
  if (showPicker) setView("text");
}

function rebuildCharacterMaps() {
  state.letterByChar = new Map();
  state.canonicalByChar = new Map();
  state.formByChar = new Map();
  state.letters.forEach((letter) => {
    state.letterByChar.set(letter.canonical_char, letter);
    state.canonicalByChar.set(baseCharacter(letter.canonical_char), letter.canonical_char);
    Object.entries(letter.forms || {}).forEach(([formType, form]) => {
      const base = baseCharacter(form.display_char);
      state.canonicalByChar.set(base, letter.canonical_char);
      if (!["dagesh", "final_dagesh"].includes(formType)) state.formByChar.set(base, formType);
    });
  });
}

function renderAlphabetButton() {
  const languageName = state.language?.name || "selected";
  $("alphabet-button").setAttribute("aria-label", `Open ${languageName} letters chart`);
  $("alphabet-button").title = `Open ${languageName} letters chart`;
}

function prepareTextPicker() {
  const isArabic = state.language.language_key === "arabic";
  $("selection-description").textContent = isArabic
    ? "Choose a passage from the library, or paste a text of your own."
    : `Choose a book and chapter from the ${state.corpus.name}.`;
  $("arabic-picker").hidden = !isArabic;
  $("scripture-picker").hidden = isArabic;
  $("paste-input").dir = state.language.direction;
  $("paste-input").lang = state.language.iso_code;
  hideMessage("home-message");
  hideMessage("scripture-message");
  if (isArabic) {
    renderCorpusOptions();
    renderTextOptions();
    renderPasteAccountControls();
  } else {
    renderBookOptions();
    renderChapterOptions();
  }
}

function renderCorpusOptions() {
  const corpora = state.corpora.filter((corpus) => corpus.text_count > 0 || corpus.corpus_type === "personal");
  $("corpus-select").innerHTML = corpora.map((corpus) =>
    `<option value="${escapeHtml(corpus.corpus_key)}">${escapeHtml(corpus.name)}</option>`
  ).join("");
}

function renderTextOptions() {
  const corpusKey = $("corpus-select").value;
  const texts = state.texts.filter((text) => !corpusKey || text.corpus_key === corpusKey);
  $("text-select").innerHTML = '<option value="">Choose from the reading list</option>';
  texts.forEach((text) => {
    const option = document.createElement("option");
    option.value = text.text_key;
    option.textContent = text.level ? `${text.title} · ${text.level}` : text.title;
    $("text-select").appendChild(option);
  });
}

function renderBookOptions() {
  $("book-list").innerHTML = state.books.map((book) => `
    <button class="book-option${state.selectedBook?.book_id === book.book_id ? " selected" : ""}"
      type="button" role="option" aria-selected="${state.selectedBook?.book_id === book.book_id}"
      data-book-id="${book.book_id}">
      <span>${escapeHtml(book.title)}</span>
      <b dir="${escapeHtml(state.language.direction)}" lang="${escapeHtml(state.language.iso_code)}">
        ${escapeHtml(book.native_title || "")}
      </b>
    </button>
  `).join("");
}

async function selectBook(bookId) {
  const book = state.books.find((item) => item.book_id === bookId);
  if (!book) return;
  const requestId = ++state.bookRequestId;
  state.selectedBook = book;
  state.selectedChapter = null;
  state.chapters = [];
  $("open-chapter").disabled = true;
  hideMessage("scripture-message");
  $("chapter-prompt").textContent = `Loading ${book.title}…`;
  renderBookOptions();
  renderChapterOptions();
  try {
    const chapters = await fetchJSON(`/api/texts?book_id=${book.book_id}`);
    if (requestId !== state.bookRequestId || state.selectedBook?.book_id !== book.book_id) return;
    state.chapters = chapters;
    $("chapter-prompt").textContent = countNoun(book.chapter_count, "chapter");
    renderChapterOptions();
    $("chapter-list").querySelector("button")?.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      if (requestId !== state.bookRequestId) return;
      const chapterTop = document.querySelector(".chapter-column").getBoundingClientRect().top + window.scrollY;
      const chromeHeight = document.querySelector(".top-chrome").getBoundingClientRect().height;
      window.scrollTo({ top: Math.max(0, chapterTop - chromeHeight - 16), behavior: "smooth" });
    });
  } catch (error) {
    if (requestId !== state.bookRequestId || state.selectedBook?.book_id !== book.book_id) return;
    showMessage("scripture-message", error.message || "This book could not be loaded.");
  }
}

function selectChapter(chapterNumber) {
  const chapter = state.chapters.find((item) => item.chapter_number === chapterNumber);
  if (!chapter) return;
  state.selectedChapter = chapter;
  $("open-chapter").disabled = false;
  renderChapterOptions();
  openSelectedChapter();
  window.scrollTo({ top: 0, behavior: "instant" });
}

function renderChapterOptions() {
  if (!state.selectedBook) {
    $("chapter-prompt").textContent = "Choose a book to see its chapters.";
    $("chapter-list").replaceChildren();
    return;
  }
  $("chapter-list").innerHTML = state.chapters.map((chapter) => `
    <button class="chapter-option${state.selectedChapter?.chapter_number === chapter.chapter_number ? " selected" : ""}"
      type="button" role="option" aria-selected="${state.selectedChapter?.chapter_number === chapter.chapter_number}"
      data-chapter="${chapter.chapter_number}">${chapter.chapter_number}</button>
  `).join("");
}

async function openSelectedText() {
  const pastedText = $("paste-input").value.trim();
  let selected = state.texts.find((text) => text.text_key === $("text-select").value);
  const rawText = pastedText || selected?.content || "";
  const text = state.language?.language_key === "arabic" ? rawText.normalize("NFKC") : rawText;
  if (!text) {
    showMessage("home-message", "Paste a text or choose one from the reading list.");
    $("paste-input").focus();
    return;
  }
  if (pastedText.length > MAX_PASTED_CHARACTERS || text.length > MAX_PASTED_CHARACTERS) {
    showMessage("home-message", `Keep pasted text under ${MAX_PASTED_CHARACTERS.toLocaleString()} characters so the letter reader stays responsive.`);
    $("paste-input").focus();
    return;
  }
  if (!countLetters(text).total) {
    showMessage("home-message", `No ${state.language.name} letters were found. Choose another text and try again.`);
    if (pastedText) $("paste-input").focus();
    return;
  }
  if (pastedText && state.account?.authenticated && $("save-pasted-text").checked) {
    const title = $("paste-title").value.trim();
    const sourceUrl = $("paste-source-url").value.trim();
    const sourceNote = $("paste-source-note").value.trim();
    if (!title) {
      showMessage("home-message", "Add a title before saving this pasted text.");
      $("paste-title").focus();
      return;
    }
    if (!sourceUrl && !sourceNote) {
      showMessage("home-message", "Add a source URL or source note before saving this pasted text.");
      $("paste-source-url").focus();
      return;
    }
    try {
      const path = state.editingSavedTextId
        ? `/api/saved-texts/${encodeURIComponent(state.editingSavedTextId)}`
        : "/api/saved-texts";
      selected = await apiJSON(path, {
        method: state.editingSavedTextId ? "PATCH" : "POST",
        body: {
          language_key: state.language.language_key,
          title,
          content: text,
          source_url: sourceUrl,
          source_note: sourceNote,
        },
      });
      const existing = state.texts.findIndex((item) => item.text_id === selected.text_id);
      if (existing >= 0) state.texts[existing] = selected;
      else state.texts.unshift(selected);
      const personalCorpus = state.corpora.find((corpus) => corpus.corpus_key === "my_pasted_texts");
      if (personalCorpus) {
        personalCorpus.text_count = state.texts.filter((item) => item.corpus_key === "my_pasted_texts").length;
        renderCorpusOptions();
        $("corpus-select").value = "my_pasted_texts";
        renderTextOptions();
        $("text-select").value = selected.text_key;
      }
      state.editingSavedTextId = null;
    } catch (error) {
      showMessage("home-message", error.message || "This pasted text could not be saved.");
      return;
    }
  }
  hideMessage("home-message");
  const selectedCorpus = state.corpora.find((corpus) => corpus.corpus_key === selected?.corpus_key);
  state.currentText = {
    text,
    title: selected?.title || (pastedText ? "Pasted text" : "Selected text"),
    languageKey: state.language.language_key,
    sourceType: selected?.source_type || (pastedText ? "pasted" : "library"),
    sourceLabel: selected?.corpus_key === "my_pasted_texts" ? "My pasted texts" : (pastedText ? "Pasted" : (selectedCorpus?.name || "Library")),
    savedTextId: selected?.text_id || null,
    sourceUrl: selected?.source_url || null,
    sourceNote: selected?.source_note || null,
  };
  startReader();
}

function openSelectedChapter() {
  if (!state.selectedBook || !state.selectedChapter) {
    showMessage("scripture-message", "Choose a book and chapter first.");
    return;
  }
  state.currentText = {
    text: state.selectedChapter.content,
    textId: state.selectedChapter.text_id,
    title: `${state.selectedBook.title} · Chapter ${state.selectedChapter.chapter_number}`,
    languageKey: state.language.language_key,
    sourceType: "book",
    bookId: state.selectedBook.book_id,
    sourceLabel: state.selectedBook.title,
    bookTitle: state.selectedBook.title,
    chapterNumber: state.selectedChapter.chapter_number,
    sourceReference: state.selectedChapter.source_reference,
  };
  startReader();
}

function startReader() {
  trackActivity("text_opened");
  const { counts } = countLetters(state.currentText?.text || "");
  const firstPresent = state.letters.findIndex((letter) => (counts.get(letter.canonical_char) || 0) > 0);
  const firstIncomplete = state.letters.findIndex((letter) =>
    (counts.get(letter.canonical_char) || 0) > 0 && !isLetterCompleteForNavigation(letter));
  state.activeLetterIndex = autoSkipCompleted() && firstIncomplete >= 0
    ? firstIncomplete
    : (firstPresent >= 0 ? firstPresent : 0);
  state.activeForm = null;
  state.focusMode = "letter";
  state.activeWord = null;
  saveReader();
  saveReaderPosition();
  showReader();
  window.requestAnimationFrame(() => {
    if (!state.currentText || document.body.dataset.view !== "read" || state.lesson || state.introduction) return;
    if (introRequired()) startIntroduction();
    else startLesson(state.activeLetterIndex, { skipIntroduction: true });
  });
}

function showReader() {
  if (!state.currentText || !state.letters.length) return;
  const total = countLetters(state.currentText.text).total;
  if (!total) {
    $("letter-reader").hidden = true;
    $("reader-empty").hidden = false;
  } else {
    $("reader-empty").hidden = true;
    $("letter-reader").hidden = false;
    renderReader();
  }
  setView("read");
  const isEmpty = total === 0;
  $("reader-toolbar").hidden = isEmpty;
  $("reader-footer").hidden = isEmpty;
  $("site-footer").hidden = isEmpty;
  if (isEmpty) $("start-lesson").disabled = true;
}

function showScriptPicker() {
  closeInfo();
  setView("script");
  showOrientation();
}

function showOrientation() {
  setView("script");
  $("orientation-page").hidden = false;
  $("script-picker-page").hidden = true;
  state.orientationSlide = 0;
  renderOrientation();
}

function renderOrientation() {
  const slide = ORIENTATION_SLIDES[state.orientationSlide];
  $("orientation-heading").textContent = slide.heading;
  $("orientation-subheading").textContent = slide.subheading;
  $("orientation-subheading").hidden = !slide.subheading;
  $("orientation-credit").textContent = slide.credit;
  $("orientation-credit").hidden = !slide.credit;
  $("orientation-copy").textContent = slide.copy;
  $("orientation-start").setAttribute("aria-label", state.orientationSlide === ORIENTATION_SLIDES.length - 1 ? "Pick a script" : "Next orientation screen");
  $("orientation-dots").innerHTML = ORIENTATION_SLIDES.map((_, index) => `<i class="${index === state.orientationSlide ? "active" : ""}" aria-label="${index + 1} of ${ORIENTATION_SLIDES.length}"></i>`).join("");
}

function advanceOrientation() {
  if (state.orientationSlide >= ORIENTATION_SLIDES.length - 1) { showLanguagePicker(); return; }
  state.orientationSlide += 1;
  renderOrientation();
}

function showLanguagePicker() {
  setView("script");
  $("orientation-page").hidden = true;
  $("script-picker-page").hidden = false;
  $("script-heading").focus?.({ preventScroll: true });
}

function showTextPicker() {
  closeInfo();
  if (!state.language) {
    setView("script");
    return;
  }
  setView("text");
}

function setView(name) {
  if (name !== "read" && state.introduction) closeIntroduction(false);
  if (document.body.dataset.view !== name) trackActivity("page_view", { view: name });
  if (name !== "read" && state.lesson) clearLessonUi();
  ["script", "text", "read", "lesson"].forEach((view) => {
    $(`${view}-view`).classList.toggle("active", view === name);
  });
  document.body.dataset.view = name;
  $("reader-toolbar").hidden = name !== "read";
  $("reader-footer").hidden = name !== "read";
  $("site-footer").hidden = name !== "read";
  updateBreadcrumb(name);
  window.location.hash = ["read", "lesson"].includes(name) ? "read" : "";
  syncGuideToView(name);
}

function updateBreadcrumb(view) {
  if (view === "script" || !state.language) {
    $("breadcrumb").hidden = true;
    $("reader-level-selector").hidden = true;
    return;
  }
  const inLesson = view === "lesson" || Boolean(state.lesson);
  const items = [{ label: state.language.name, action: "script" }];
  if (view === "text") {
    items.push({ label: "Pick a text" });
  } else if (state.currentText?.sourceType === "book") {
    items.push({ label: state.currentText.bookTitle, action: "text" });
    items.push({ label: `Chapter ${state.currentText.chapterNumber}`, action: inLesson ? "read" : null });
  } else {
    items.push({ label: state.currentText?.sourceLabel || "Library", action: "text" });
    items.push({ label: state.currentText?.title || "This text", action: inLesson ? "read" : null });
  }
  if (inLesson && !state.introduction) items.push({ label: state.lesson?.word?.display_word || currentLetter()?.name || "Letter lesson" });
  $("breadcrumb-list").innerHTML = items.map((item, index) => `
    <li>
      ${item.action
        ? `<button type="button" data-crumb="${item.action}">${escapeHtml(item.label)}</button>`
        : `<span aria-current="page">${escapeHtml(item.label)}</span>`}
      ${index < items.length - 1 ? '<b aria-hidden="true">›</b>' : ""}
    </li>
  `).join("");
  $("breadcrumb-list").querySelectorAll("[data-crumb]").forEach((button) => {
    button.addEventListener("click", () => {
      if (button.dataset.crumb === "script") showScriptPicker();
      else if (button.dataset.crumb === "read") returnToReader();
      else showTextPicker();
    });
  });
  $("breadcrumb").hidden = false;
  $("reader-level-selector").hidden = view !== "read" || Boolean(state.introduction);
  const hideRoot = state.language?.language_key === "greek";
  const rootButton = $("reader-level-selector").querySelector('[data-reader-level="root"]');
  rootButton.hidden = hideRoot;
  rootButton.disabled = state.corpus?.corpus_key !== HEBREW_ROOT_CORPUS;
  $("reader-level-selector").querySelector("[data-root-separator]").hidden = hideRoot;
  $("reader-level-selector").querySelectorAll("[data-reader-level]").forEach(button => {
    const level = state.lesson?.family ? "lemma" : state.lesson?.stage?.startsWith("root-") ? "root" : state.focusMode;
    button.setAttribute("aria-current", button.dataset.readerLevel === level ? "true" : "false");
  });
}

function openAlphabetChart() {
  if (state.introduction) closeIntroduction();
  trackActivity("alphabet_opened");
  const current = currentLetter();
  if (!current) return;
  if (state.coach) finishGuide();
  stopAudio();
  showAlphabetOverview();
  $("alphabet-modal").hidden = false;
  document.body.classList.add("learning-records-open");
  $("alphabet-close").focus();
}

function dismissAlphabetChart() {
  if (state.chartLetterIndex !== null) {
    showAlphabetOverview(state.progressRecordOpen);
    $("alphabet-close").focus();
  } else if (state.progressRecordOpen) {
    showAlphabetOverview();
    $("alphabet-close").focus();
  } else {
    closeAlphabetChart();
  }
}

function closeAlphabetChart() {
  stopAudio();
  $("alphabet-modal").hidden = true;
  document.body.classList.remove("learning-records-open");
  if (document.body.dataset.view === "read") $("alphabet-button").focus();
}

function renderAlphabetChart() {
  const current = currentLetter();
  if (!current) return;

  document.querySelectorAll("[data-chart-sort]").forEach((button) => {
    const selected = button.dataset.chartSort === state.alphabetSort;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  const showCaseToggle = state.language.language_key === "greek";
  $("chart-case-control").hidden = !showCaseToggle;
  document.querySelectorAll("[data-chart-case]").forEach((button) => {
    const selected = button.dataset.chartCase === state.alphabetCase;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });

  const ordered = state.letters.map((letter, index) => ({ letter, index }))
    .sort((a, b) => state.alphabetSort === "alphabetical"
      ? a.letter.sort_order - b.letter.sort_order
      : a.letter.rank - b.letter.rank);
  $("alphabet-grid").dir = state.language.direction;
  $("alphabet-grid").lang = state.language.iso_code;
  $("alphabet-grid").innerHTML = (INTRODUCTIONS[state.language.language_key] ? '<button type="button" class="alphabet-cell intro-entry" data-open-intro>Intro</button>' : "") + ordered.map(({ letter, index }) => {
    const isCurrent = index === state.activeLetterIndex;
    const forms = lessonFormTypes(letter);
    const learnedCount = forms.filter(form => isLessonComplete(letter, form)).length;
    const isComplete = learnedCount === forms.length;
    const primaryNumber = state.alphabetSort === "alphabetical" ? letter.sort_order : letter.rank;
    return `<button type="button" role="listitem"
      class="alphabet-cell${isCurrent ? " current" : ""}${isComplete ? " completed" : ""}${learnedCount ? " has-progress" : ""}"
      data-chart-letter="${index}"
      aria-label="${escapeHtml(letter.name)}: ${learnedCount} of ${forms.length} forms learned${isCurrent ? ', focus letter' : ''}. Open letter page.">
      <small>${primaryNumber}</small>
      ${isComplete || (state.language.language_key === "hebrew" && learnedCount) ? '<i class="alphabet-fill" aria-hidden="true"></i>' : ""}
      <b>${escapeHtml(chartCharacter(letter))}</b>
      <span>${escapeHtml(letter.name)}</span>
      ${formProgressDots(letter, isCurrent)}
    </button>`;
  }).join("");
  ordered.forEach(({ letter, index }) => {
    const forms = lessonFormTypes(letter);
    const learnedCount = forms.filter(form => isLessonComplete(letter, form)).length;
    $("alphabet-grid").querySelector(`[data-chart-letter="${index}"]`)?.style.setProperty("--learned-share", `${forms.length ? learnedCount / forms.length * 100 : 0}%`);
  });
}

function levelProgressMarkup(extraClass = "") {
  const rootCoverage = rootLevelCoverage();
  const levels = [
    { name: "Letter", value: completedLessonCoverage(), tab: "letters" },
    { name: "Root", value: rootCoverage, showZero: rootCoverage === 0, tab: state.corpus.corpus_key === HEBREW_ROOT_CORPUS ? "roots" : null },
    { name: "Base word", value: lemmaLevelCoverage(), tab: "lemmas" },
    { name: "Word", value: wordLevelCoverage(), tab: "words" },
  ].filter(level => level.name !== "Root" || state.language.language_key !== "greek");
  const rings = levels.map(({ name, value, showZero }, index) => {
    const radius = 104 - index * 20;
    return value > 0
      ? `<g class="level-ring" data-ring-percent="${value}"><title>${name} level: ${formatPct(value)}%</title><circle class="level-ring-track" cx="120" cy="120" r="${radius}"/><circle class="level-ring-value" cx="120" cy="120" r="${radius}" pathLength="100"/></g>`
      : `<circle class="level-ring-slot" cx="120" cy="120" r="${radius}"><title>${name} level: ${showZero ? "0%" : "no learned items"}</title></circle>`;
  }).join("");
  return `<div${extraClass ? "" : ' id="level-progress-rings"'} class="level-progress-rings ${extraClass}">
    ${extraClass ? "" : '<span class="progress-chart-star" aria-hidden="true">★</span>'}
    <svg class="progress-rings" viewBox="0 0 240 240" role="img" aria-label="Corpus coverage by learning level">${rings}</svg>
    <p>In the ${escapeHtml(state.corpus.name)} corpus, you’ve learned</p>
    <dl class="progress-levels">${levels.map(({ name, value, tab, showZero }) => `<div class="progress-level"><dt>${name} level</dt><dd><strong>${value > 0 ? `${formatPct(value)}%` : showZero ? "0%" : "–"}</strong>${!extraClass && tab ? `<button type="button" class="level-details" data-progress-level="${tab}" aria-label="${name} level details">Details</button>` : ""}</dd></div>`).join("")}</dl></div>`;
}

function renderLevelProgressRings() {
  const previous = $("level-progress-rings");
  const selected = previous.contains(document.activeElement) ? document.activeElement : state.infoReturnFocus;
  const level = previous.contains(selected) ? selected.dataset.progressLevel : null;
  previous.outerHTML = levelProgressMarkup();
  const progress = $("level-progress-rings");
  progress.hidden = Boolean(state.progressRecordOpen);
  setProgressRingValues(progress);
  if (!level) return;
  const replacement = progress.querySelector(`[data-progress-level="${level}"]`);
  if (selected === state.infoReturnFocus) state.infoReturnFocus = replacement;
  else replacement?.focus({ preventScroll: true });
}

async function loadLevelProgressData(corpus) {
  await Promise.all([loadAllWords().catch(() => {}), hebrewRootsFor(corpus)]);
}

function renderLessonLevelProgress() {
  const progress = $("lesson-app").querySelector(".lesson-level-progress");
  const corpus = state.corpus;
  setProgressRingValues(progress);
  if (corpus.corpus_key !== HEBREW_ROOT_CORPUS || (hebrewRootData && state.allWordsLoaded)) return;
  void loadLevelProgressData(corpus).then(() => {
    if (state.corpus !== corpus || !progress.isConnected) return;
    progress.outerHTML = levelProgressMarkup("lesson-level-progress");
    setProgressRingValues($("lesson-app"));
  });
}

function setProgressRingValues(root) {
  root?.querySelectorAll("[data-ring-percent]").forEach(ring => {
    ring.querySelector(".level-ring-value").style.strokeDashoffset = String(100 - Math.max(0, Math.min(100, Number(ring.dataset.ringPercent))));
  });
}

async function loadAllWords() {
  if (state.allWordsLoaded) return;
  if (!state.wordsLoading) {
    const corpus = state.corpus;
    const request = fetchJSON(`/api/words?corpus_id=${encodeURIComponent(corpus.corpus_id)}&limit=100000`)
      .then(payload => {
        if (state.corpus !== corpus) return;
        state.words = payload.words || [];
        state.wordCorpus = payload.corpus;
        state.allWordsLoaded = true;
      })
      .finally(() => {
        if (state.wordsLoading === request) state.wordsLoading = null;
      });
    state.wordsLoading = request;
  }
  await state.wordsLoading;
}

async function switchRecordTab(tab, details = true) {
  state.progressRecordOpen = details;
  $("level-progress-rings").hidden = details;
  $("alphabet-close").setAttribute("aria-label", details ? "Back to progress chart" : "Close progress chart");
  state.recordTab = ["words", "lemmas"].includes(tab) ? tab : "letters";
  document.querySelectorAll("[data-record-tab]").forEach(button => {
    const selected = button.dataset.recordTab === state.recordTab;
    button.setAttribute("aria-selected", String(selected));
  });
  $("letters-record").hidden = state.recordTab !== "letters";
  $("words-record").hidden = state.recordTab !== "words";
  $("lemmas-record").hidden = state.recordTab !== "lemmas";
  const names = { letters: "Letters", lemmas: "Base words", words: "Words" };
  $("alphabet-heading").textContent = details ? names[state.recordTab] : "Your Progress";
  for (const id of ["letters-record", "words-record", "lemmas-record"]) {
    if (!details) $(id).hidden = true;
  }
  const description = $("progress-record-description");
  description.hidden = !details;
  if (details) updateProgressRecordDescription();
  $("alphabet-kicker").textContent = details ? "DETAILS" : "";
  if (state.recordTab === "words") {
    $("words-record-summary").textContent = "Loading word records…";
    try { await loadAllWords(); } catch (error) {
      $("words-record-summary").textContent = "Word records could not be loaded.";
      return;
    }
    renderWordsRecord();
  } else if (state.recordTab === "lemmas") {
    $("lemmas-record-summary").textContent = "Loading base words…";
    try {
      await loadAllWords();
      if (!state.lemmas.length) state.lemmas = await fetchJSON(`/api/lemmas?language=${encodeURIComponent(state.language.language_key)}&limit=100000`);
      renderLemmasRecord();
    } catch {
      $("lemmas-record-summary").textContent = "Base words could not be loaded.";
    }
  }
  if (details && state.progressRecordOpen) updateProgressRecordDescription();
}

function updateProgressRecordDescription() {
  const percentages = { letters: completedLessonCoverage, lemmas: lemmaLevelCoverage, words: wordLevelCoverage };
  const level = { letters: "letter", lemmas: "base word", words: "word" }[state.recordTab];
  $("progress-record-description").innerHTML = `You have learned <strong>${formatPct(percentages[state.recordTab]())}%</strong> of the ${escapeHtml(state.corpus.name)} at the ${level} level.${state.recordTab === "lemmas" ? "<br>" : ""}`;
}

function renderWordsRecord() {
  document.querySelectorAll("[data-word-sort]").forEach(button => {
    const selected = button.dataset.wordSort === state.wordSort;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  document.querySelectorAll("[data-word-filter]").forEach(button => {
    const selected = button.dataset.wordFilter === state.wordFilter;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  const unlocked = isWordUnlocked;
  let words = state.words.filter(word => (!state.recordLemmaId || Number(word.lemma_id) === state.recordLemmaId)
    && (state.wordFilter === "all" || (state.wordFilter === "learned" ? isWordLearned(word) : unlocked(word))));
  words.sort((a, b) => state.wordSort === "alphabetical"
    ? a.display_word.localeCompare(b.display_word, state.language.locale)
    : a.rank - b.rank);
  const shown = words.slice(0, 500);
  const selectedWords = new Set(extractWords(state.currentText?.text || "").map(token => normalizeWordForMatch(token.text)));
  $("words-record-summary").innerHTML = `${words.length.toLocaleString()} words.${words.length > shown.length ? ` Showing the first ${shown.length.toLocaleString()}.` : ""}${state.recordLemmaId ? ' <button type="button" class="inline-lemma-link" data-clear-lemma-filter>Show all words</button>' : ""}`;
  $("words-record-list").dir = state.language.direction;
  $("words-record-list").innerHTML = shown.length ? shown.map(word => `
    <article class="word-record-row${isWordLearned(word) ? " learned" : ""}${Number(word.word_id) === Number(state.highlightedWordId) ? " highlighted" : ""}" data-word-record-id="${word.word_id}">
      <span class="word-record-rank">${word.rank}</span>
      <div class="record-word-copy"><div class="record-word-heading"><b>${escapeHtml(word.display_word)}</b>${word.display_transliteration ? `<small>(${escapeHtml(word.display_transliteration)})</small>` : ""}</div>${word.gloss ? `<span dir="auto">${escapeHtml(word.gloss)}</span>` : ""}</div>
      <div class="word-record-actions">${selectedWords.has(normalizeWordForMatch(word.normalized_word || word.display_word)) ? `<button type="button" data-word-context="${word.word_id}">Show in text</button>` : '<span class="word-context-unavailable">Not in this text</span>'}<button type="button" data-word-info="${escapeHtml(word.display_word)}" data-word-id="${word.word_id}">Word info</button><button type="button" data-word-learn="${word.word_id}">${isWordLearned(word) ? "Review" : "Learn"}</button></div>
    </article>`).join("") : '<p class="empty-word-record">No words match this filter yet.</p>';
}

function renderLemmasRecord() {
  const familyLessons = state.corpus.corpus_key === HEBREW_ROOT_CORPUS;
  const learned = familyLessons ? learnedBaseWords() : new Set();
  document.querySelectorAll("[data-lemma-sort]").forEach(button => {
    const selected = button.dataset.lemmaSort === state.lemmaSort;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  document.querySelectorAll("[data-lemma-filter]").forEach(button => {
    const selected = button.dataset.lemmaFilter === state.lemmaFilter;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  const statuses = new Map();
  for (const word of state.words) {
    const lemmaId = Number(word.lemma_id);
    if (!lemmaId) continue;
    const status = statuses.get(lemmaId) || { unlocked: false, learned: false };
    status.unlocked ||= isWordUnlocked(word);
    status.learned ||= isWordLearned(word);
    statuses.set(lemmaId, status);
  }
  const statusFor = lemma => {
    const id = Number(lemma.lemma_id);
    const status = statuses.get(id);
    return familyLessons
      ? { unlocked: Boolean(status) && isWordUnlocked({ display_word: lemma.lemma }), learned: learned.has(id) || Boolean(status?.learned) }
      : status || { unlocked: false, learned: false };
  };
  const ranks = new Map(state.lemmas.map((lemma, index) => [Number(lemma.lemma_id), index + 1]));
  const filtered = state.lemmas.filter(lemma => state.lemmaFilter === "all" || statusFor(lemma)[state.lemmaFilter]);
  filtered.sort((a, b) => state.lemmaSort === "alphabetical"
    ? a.lemma.localeCompare(b.lemma, state.language.locale)
    : (ranks.get(Number(a.lemma_id)) || 0) - (ranks.get(Number(b.lemma_id)) || 0));
  const lemmas = filtered.slice(0, 500);
  $("lemmas-record-summary").textContent = `${countNoun(filtered.length, "base word")}${filtered.length > lemmas.length ? ` · showing first ${lemmas.length}` : ""}`;
  $("lemmas-record-list").dir = state.language.direction;
  $("lemmas-record-list").innerHTML = lemmas.map(lemma => { const status = statusFor(lemma); return `<article class="word-record-row lemma-record-row${status.learned ? " learned" : ""}">
    <span class="word-record-rank">${ranks.get(Number(lemma.lemma_id))}</span>
    <div class="record-word-copy"><div class="record-word-heading"><b>${escapeHtml(lemma.lemma)}</b>${lemma.transliteration ? `<small>(${escapeHtml(lemma.transliteration)})</small>` : ""}</div>${lemma.gloss ? `<span dir="auto">${escapeHtml(lemma.gloss)}</span>` : ""}</div>
    <div class="word-record-actions"><button type="button" data-lemma-info="${lemma.lemma_id}">View words</button>
    ${familyLessons && statuses.has(Number(lemma.lemma_id)) ? `<button type="button" data-start-base-word="${lemma.lemma_id}">${learned.has(Number(lemma.lemma_id)) ? "Review" : "Learn"}</button>` : ""}</div>
  </article>`; }).join("") || '<p class="empty-word-record">No base words match this filter yet.</p>';
}

async function openLemmaInfo(lemmaId) {
  const { language, corpus } = state;
  const [lemmas, wordResult] = await Promise.all([
    fetchJSON(`/api/lemmas?language=${encodeURIComponent(language.language_key)}&lemma_id=${lemmaId}&limit=1`).catch(() => []),
    fetchJSON(`/api/words?corpus_id=${corpus.corpus_id}&lemma_id=${lemmaId}&limit=100000`).catch(() => ({})),
  ]);
  if (state.language !== language || state.corpus !== corpus) return;
  const lemma = lemmas[0];
  if (!lemma) return;
  const forms = wordResult.words || [];
  const [descriptions, rootIndex] = await Promise.all([
    lemma.strong_number ? morphologyFor(language, "strong", lemma.strong_number) : {},
    hebrewRootsFor(corpus),
  ]);
  if (state.language !== language || state.corpus !== corpus) return;
  $("info-heading").textContent = "BASE WORD";
  $("info-content").innerHTML = `<p><strong dir="${escapeHtml(state.language.direction)}">${escapeHtml(lemma.lemma)}</strong>${lemma.transliteration ? ` (${escapeHtml(lemma.transliteration)})` : ""}</p>
    ${lemma.gloss ? `<p><strong>${escapeHtml(lemma.gloss)}</strong></p>` : ""}
    ${rootLinkMarkup(rootIndex, rootIndex?.lemmas[lemmaId])}
    <p>${countNoun(forms.length, "form")} in this text collection</p>
    <div class="lemma-form-links">${forms.map(word => `<button type="button" data-lemma-word="${word.word_id}"><b>${escapeHtml(word.display_word)}</b>${word.display_transliteration ? `<small>${escapeHtml(word.display_transliteration)}</small>` : ""}</button>`).join("") || "None loaded."}</div>
    ${Object.keys(descriptions).length ? `<details class="word-extra"><summary>How these forms are used</summary><dl class="lemma-form-grammar">${forms.map(word => {
      const labels = descriptions[normalizeWordForMatch(word.display_word)] || [];
      return labels.length ? `<div><dt><bdi>${escapeHtml(word.display_word)}</bdi></dt><dd>${labels.map(escapeHtml).join(" · ")}</dd></div>` : "";
    }).join("")}</dl></details>` : ""}
    ${lemma.strong_number ? `<details class="word-extra"><summary>Dictionary reference</summary><p>Strong’s number: <strong>${escapeHtml(lemma.strong_number)}</strong></p></details>` : ""}`;
  $("info-modal").hidden = false;
  $("info-content").querySelectorAll("[data-lemma-word]").forEach(button => button.addEventListener("click", () => {
    state.highlightedWordId = Number(button.dataset.lemmaWord);
    void viewLemmaWords(lemmaId).then(() => {
      $("words-record-list").querySelector(`[data-word-record-id="${state.highlightedWordId}"]`)?.scrollIntoView({ block: "center" });
    });
  }));
}

function hebrewRootsFor(corpus) {
  if (corpus?.corpus_key !== HEBREW_ROOT_CORPUS) return null;
  hebrewRootIndex ||= fetchJSON("/data/hebrew-roots.json")
    .then(index => { hebrewRootData = index; return index; })
    .catch(() => {
      hebrewRootIndex = null;
      return null;
    });
  return hebrewRootIndex;
}

function rootLinkMarkup(index, id) {
  const root = index?.roots[id];
  if (!root) return "";
  return `<p><strong>Root:</strong> <button type="button" class="inline-lemma-link" data-open-root="${escapeHtml(id)}"><bdi lang="he" dir="rtl">${escapeHtml(root.label)}</bdi></button> ${rootSearchKeyMarkup(root)}</p>`;
}

function rootSearchKeyMarkup(root) {
  return `<strong class="root-search-key" dir="ltr">${escapeHtml(rootRomanLetters(root.label).join(" "))}</strong>`;
}

function wordRootMarkup(index, normalized) {
  const id = index?.words[normalized];
  return id ? rootLinkMarkup(index, id) : "";
}

async function openRootBrowser(trigger, { progress = false } = {}) {
  const corpus = state.corpus;
  if (corpus?.corpus_key !== HEBREW_ROOT_CORPUS) return;
  if (trigger) state.infoReturnFocus = trigger;
  const content = $("info-content");
  $("info-heading").textContent = progress ? "ROOT PROGRESS" : "HEBREW ROOTS";
  content.innerHTML = '<p data-roots-loading role="status">Loading Hebrew roots…</p>';
  $("info-modal").hidden = false;
  $("info-close").focus();
  const loading = content.firstElementChild;
  const index = await hebrewRootsFor(corpus);
  if (!loading.isConnected || $("info-modal").hidden || state.corpus !== corpus) return;
  if (!index) {
    loading.textContent = "Hebrew roots could not be loaded.";
    return;
  }
  const learned = practisedRoots();
  content.innerHTML = `${progress ? `<p>You’ve completed ${countNoun(learned.size, "root lesson")}.</p>
    <div class="segmented-control root-progress-filter" aria-label="Root filter">
      <button type="button" data-root-filter="learned" aria-pressed="true">Learned</button>
      <button type="button" data-root-filter="all" aria-pressed="false">All roots</button>
    </div>` : ""}
    <label class="root-search-label">Find a root<input type="search" placeholder="Try KTB or כתב"></label>
    <p class="root-hint">Search by the highlighted letters or copy a Hebrew root.</p>
    <p data-root-count role="status"></p><div class="lemma-form-links root-cards" data-root-list></div>
    <button type="button" class="inline-lemma-link" data-more-roots>Show more roots</button>`;
  const search = content.querySelector("input");
  const more = content.querySelector("[data-more-roots]");
  const roots = Object.entries(index.roots).sort(([, a], [, b]) => a.label.localeCompare(b.label, "he"))
    .map(([id, root]) => ({ id, root, searchKey: normalizeRootSearch(rootRomanLetters(root.label).join("")) }));
  let limit = ROOT_PAGE_SIZE;
  let filter = progress ? "learned" : "all";
  function renderRoots() {
    const query = search.value.trim().toLowerCase();
    const key = normalizeRootSearch(query);
    const visibleRoots = filter === "learned" ? roots.filter(({ id }) => learned.has(id)) : roots;
    const matches = visibleRoots.filter(({ root, searchKey }) => !query || (key && (
      searchKey.includes(key) || normalizeRootSearch(root.label).includes(key)
      || normalizeRootSearch(root.romanization).includes(key))) || root.gloss.toLowerCase().includes(query));
    content.querySelector("[data-root-count]").textContent = filter === "learned" && !visibleRoots.length
      ? "Choose All roots to find a lesson."
      : query ? countNoun(matches.length, "match", "matches") : "";
    content.querySelector("[data-root-list]").innerHTML = matches.slice(0, limit).map(({ id, root }) => `
      <button type="button" data-open-root="${escapeHtml(id)}"><b lang="he" dir="rtl">${escapeHtml(root.label)}</b>
      ${rootSearchKeyMarkup(root)}${root.gloss ? `<small>${escapeHtml(root.gloss)}</small>` : ""}
      ${progress && filter === "all" && learned.has(id) ? "<small>Learned</small>" : ""}</button>`).join("");
    more.hidden = matches.length <= limit;
  }
  search.addEventListener("input", () => { limit = ROOT_PAGE_SIZE; renderRoots(); });
  more.addEventListener("click", () => { limit += ROOT_PAGE_SIZE; renderRoots(); });
  const filters = content.querySelectorAll("[data-root-filter]");
  filters.forEach(button => button.addEventListener("click", () => {
    filter = button.dataset.rootFilter;
    limit = ROOT_PAGE_SIZE;
    filters.forEach(option => option.setAttribute("aria-pressed", String(option === button)));
    renderRoots();
  }));
  renderRoots();
  search.focus();
}

async function openRootInfo(id) {
  const corpus = state.corpus;
  const content = $("info-content");
  const current = content.firstElementChild;
  const index = await hebrewRootsFor(corpus);
  const root = index?.roots[id];
  if (!root || !current?.isConnected || $("info-modal").hidden || state.corpus !== corpus) return;
  $("info-heading").textContent = "HEBREW ROOT";
  content.innerHTML = `<p class="root-title"><bdi lang="he" dir="rtl">${escapeHtml(root.label)}</bdi> ${rootSearchKeyMarkup(root)}</p>
    ${root.gloss ? `<p>${escapeHtml(root.gloss)}</p>` : ""}
    <button type="button" class="primary-button" data-practice-root="${escapeHtml(id)}">${practisedRoots().has(id) ? "Review root lesson" : "Start root lesson"}</button>
    <p>Base words in this family</p><div class="lemma-form-links root-cards">${root.lemmas.map(lemma => `
      <button type="button" data-open-word-lemma="${Number(lemma.id)}"><b lang="he" dir="rtl">${escapeHtml(lemma.lemma)}</b>
      <small>${escapeHtml([lemma.romanization, lemma.gloss].filter(Boolean).join(" · "))}</small></button>`).join("")}</div>
    <p>${countNoun(root.lemmas.length, "base word")} matched in the ${escapeHtml(corpus.name)} corpus. Other words in this family may be absent.</p>
    <button type="button" class="inline-lemma-link" data-browse-roots>Browse all roots</button>
    <hr class="root-source-rule"><p class="root-source-note"><em>Root families come from the <a href="https://github.com/openscriptures/HebrewLexicon" target="_blank" rel="noopener">Open Scriptures data on GitHub</a> and are matched to the unfoldingWord Hebrew Bible.</em></p>`;
  $("info-close").focus();
}

async function viewLemmaWords(lemmaId) {
  closeInfo();
  state.recordLemmaId = Number(lemmaId);
  state.wordFilter = "all";
  state.recordTab = "words";
  $("alphabet-modal").hidden = false;
  document.body.classList.add("learning-records-open");
  showAlphabetOverview(true);
  await switchRecordTab("words");
  $("alphabet-heading").focus({ preventScroll: true });
}

function showAlphabetOverview(details = false) {
  stopAudio();
  state.progressRecordOpen = details;
  state.chartLetterIndex = null;
  $("alphabet-overview").hidden = false;
  $("letter-page-back").hidden = true;
  $("alphabet-modal").querySelector(".alphabet-panel").classList.remove("letter-detail");
  $("letter-page").hidden = true;
  $("alphabet-kicker").textContent = "Overview";
  $("alphabet-heading").textContent = "Your Progress";
  $("alphabet-close").setAttribute("aria-label", "Close letters chart");
  renderLevelProgressRings();
  const corpus = state.corpus;
  void loadLevelProgressData(corpus).then(() => {
    if (state.corpus === corpus) renderLevelProgressRings();
  });
  void switchRecordTab(state.recordTab, details);
  renderAlphabetChart();
}

function recordDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = number => String(number).padStart(2, "0");
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function openLetterPage(index) {
  const letter = state.letters[index];
  if (!letter) return;
  stopAudio();
  state.chartLetterIndex = index;
  trackActivity("letter_opened", {}, letter);
  $("alphabet-overview").hidden = true;
  $("letter-page").hidden = false;
  const panel = $("alphabet-modal").querySelector(".alphabet-panel");
  panel.classList.add("letter-detail");
  $("letter-page-back").hidden = false;
  $("alphabet-kicker").textContent = "Letters";
  const attrs = `dir="${escapeHtml(state.language.direction)}" lang="${escapeHtml(state.language.iso_code)}"`;
  const forms = lessonFormTypes(letter).sort((a, b) => letter.forms[a].sort_order - letter.forms[b].sort_order);
  const focusedForm = index === state.activeLetterIndex ? selectedLessonFormType(letter) : null;
  const heroForm = focusedForm && forms.includes(focusedForm) ? focusedForm : forms[0];
  const completedCount = forms.filter(type => isLessonComplete(letter, type)).length;
  $("alphabet-heading").innerHTML = `<span class="letter-hero-glyph" ${attrs} aria-hidden="true">${escapeHtml(letter.forms[heroForm].display_char)}</span>
    <span>${escapeHtml(letter.name)}</span>${modalAudioButton(letter.name_audio_path, `Hear the name ${letter.name}`)}`;
  $("alphabet-close").setAttribute("aria-label", "Close letter page");
  const historyDate = (value, fallback) => value
    ? `<time datetime="${escapeHtml(value)}" title="${escapeHtml(recordDate(value))}">${escapeHtml(new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }))}</time>`
    : fallback;
  $("letter-page").innerHTML = `
    <div class="letter-learning-summary">
      <p><strong>${completedCount} of ${forms.length}</strong> ${forms.length === 1 ? "form" : "forms"} completed</p>
      <button type="button" class="letter-focus-action" data-letter-focus>Show in text <span aria-hidden="true">↗</span></button>
    </div>
    <section class="letter-forms-section" aria-labelledby="letter-forms-heading">
      <h3 id="letter-forms-heading">Learn the forms ${formsInfoButton()}</h3>
      <div class="letter-page-forms">${forms.map(type => {
        const complete = isLessonComplete(letter, type);
        const focus = type === focusedForm;
        return `<div class="letter-page-form${complete ? " is-complete" : ""}${focus ? " is-focus" : ""}">
          <b class="record-glyph form-glyph" ${attrs}>${escapeHtml(letter.forms[type].display_char)}</b>
          <div class="letter-form-copy"><strong>${escapeHtml(formLabel(type, letter))}</strong>
            ${complete ? '<span><span class="form-complete-check" aria-hidden="true">✓</span> Completed</span>' : '<span class="sr-only">Not completed</span>'}${focus ? '<span class="sr-only">In focus</span>' : ''}</div>
          <button type="button" class="letter-form-action" data-letter-form="${escapeHtml(type)}" aria-label="${complete ? 'Review' : 'Learn'} ${escapeHtml(letter.name)} ${escapeHtml(formLabel(type, letter))}">${complete ? 'Review' : 'Learn'}</button>
        </div>`;
      }).join("")}</div>
    </section>
    <details class="letter-more">
      <summary>More about ${escapeHtml(letter.name)} <span aria-hidden="true">+</span></summary>
    <section class="letter-sound-section" aria-labelledby="letter-sounds-heading">
      <h3 id="letter-sounds-heading">Sound</h3>
      <div class="letter-sound-content">${letterSoundMarkup(letter, primaryLessonFormType(letter))}</div>
      ${audioRecordingNote(letter)}
    </section>
    <section class="letter-frequency-section" aria-labelledby="letter-frequency-heading">
      <h3 id="letter-frequency-heading">In the language</h3>
      <p class="letter-frequency-copy"><strong>${letter.rank} of ${state.letters.length}</strong> by frequency · <strong>${Number(letter.pct_of_corpus).toFixed(2)}%</strong> of letters in ${escapeHtml(state.corpus.name)}</p>
      <p class="letter-form-shares">Of this letter’s occurrences: ${forms.map(type => {
        const share = Number(letter.total_count) ? Number(letter.forms[type].count) / Number(letter.total_count) * 100 : 0;
        return `${escapeHtml(formLabel(type, letter))} ${share.toFixed(1)}%`;
      }).join(' · ')}</p>
    </section>
    <details class="letter-history">
      <summary>Learning history <span aria-hidden="true">+</span></summary>
      <div class="letter-record-list">${forms.map(type => {
        const record = state.learningRecords[lessonProgressKey(letter, type)];
        return `<div class="letter-record-entry"><h4><b class="record-glyph" ${attrs}>${escapeHtml(letter.forms[type].display_char)}</b> ${escapeHtml(formLabel(type, letter))}</h4>
          <dl><div><dt>Completed</dt><dd>${historyDate(record?.unlocked_at, isLessonComplete(letter, type) ? 'Date not recorded' : 'Not completed')}</dd></div>
          <div><dt>Last reviewed</dt><dd>${historyDate(record?.last_reviewed_at, 'Not reviewed')}</dd></div>
          <div><dt>Reviews</dt><dd>${Number(record?.review_count) || 0}</dd></div></dl></div>`;
      }).join('')}</div>
      <p class="letter-record-note">Dates use your local time. Reviews count completed review lessons.</p>
    </details>
    </details>`;
  panel.scrollTop = 0;
  $("letter-page-back").focus({ preventScroll: true });
}

function chartCharacter(letter) {
  if (state.language?.language_key === "greek") {
    return letter.forms?.[state.alphabetCase]?.display_char || letter.canonical_char;
  }
  return letter.forms?.isolated?.display_char
    || letter.forms?.standard?.display_char
    || letter.canonical_char;
}

function focusLetter(letterIndex, { manual = false } = {}) {
  clearLessonUi();
  state.focusMode = "letter";
  state.activeWord = null;
  state.activeLetterIndex = Math.max(0, Math.min(state.letters.length - 1, letterIndex));
  state.activeForm = null;
  state.activeOccurrence = 0;
  state.manualLessonSelection = manual;
  trackActivity("letter_focused");
  saveReader();
  showReader();
}

function moveLetter(offset) {
  const nextIndex = navigationTarget(offset);
  if (nextIndex < 0 || nextIndex >= state.letters.length) return;
  state.activeLetterIndex = nextIndex;
  state.activeOccurrence = 0;
  state.manualLessonSelection = false;
  state.activeForm = lessonFormTypes(currentLetter()).find(form => !isLessonComplete(currentLetter(), form)) || primaryLessonFormType(currentLetter());
  if (state.language.language_key === "greek") state.readerCase = state.activeForm;
  if (state.lesson) clearLessonUi();
  trackActivity("letter_focused");
  saveReader();
  renderReader();
}

function moveOccurrence(offset) {
  if (!state.currentOccurrenceCount) return;
  state.activeOccurrence = Math.max(0, Math.min(state.currentOccurrenceCount - 1, state.activeOccurrence + offset));
  renderReader();
  document.querySelector(`[data-occurrence="${state.activeOccurrence}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
}

function renderReader() {
  if (state.focusMode === "word" && state.activeWord) {
    renderWordFocus();
    return;
  }
  const current = currentLetter();
  if (!current) return;
  if (!state.activeForm || !current.forms?.[state.activeForm]) state.activeForm = state.language.language_key === "greek" ? state.readerCase : primaryLessonFormType(current);
  const formCounts = renderPassage(current);
  const cumulativePct = lessonCoverageIncluding(current, state.activeForm);
  $("reader-coverage-note").textContent =
    `Learn this and you’ll have unlocked ${formatPct(cumulativePct)}% of the corpus at the letter level.`;

  $("letter-rank").textContent = current.rank;
  $("letter-rank-total").textContent = `/ ${state.letters.length}`;
  renderCurrentLetter();
  $("letter-cumulative").textContent = formatPct(cumulativePct);
  for (const id of ["rank-info-button", "coverage-info-button"]) {
    $(id).setAttribute("aria-disabled", "true");
    $(id).tabIndex = -1;
  }
  const verb = introRequired() ? "Intro" : isLessonComplete(current, state.activeForm) ? "Review" : "Learn";
  $("start-lesson-verb").textContent = verb;
  $("start-lesson-status").textContent = "";
  $("start-lesson").classList.remove("complete", "word-go");
  $("start-lesson").disabled = false;
  $("start-lesson").dataset.mobileLabel = verb;
  $("start-lesson").setAttribute("aria-label", introRequired() ? `Start the introduction to ${INTRODUCTIONS[state.language.language_key].name}` : `Start the lesson for ${current.name}`);
  $("coverage-info-button").style.setProperty("--coverage-angle", `${cumulativePct * 3.6}deg`);
  $("rank-info-button").style.setProperty("--rank-share", `${current.rank / state.letters.length * 100}%`);
  $("letter-info-button").setAttribute("aria-label", `Show information about ${current.name}`);
  $("letter-info-button").classList.remove("word-focus");
  $("letter-forms").closest(".forms-wrap").hidden = false;
  applyScriptAttributes($("current-letter"));
  applyScriptAttributes($("passage-text"));
  applyScriptAttributes($("letter-forms"));
  renderForms(current, formCounts);
  $("form-info-bar").hidden = false;
  $("form-info-text").textContent = state.currentOccurrenceCount
    ? `${state.activeOccurrence + 1}/${state.currentOccurrenceCount} occurrences in this text`
    : "0 occurrences in this text";
  $("letter-back").hidden = state.activeOccurrence <= 0;
  $("letter-next").hidden = state.activeOccurrence >= state.currentOccurrenceCount - 1;
  $("letter-back").setAttribute("aria-label", "Previous occurrence");
  $("letter-next").setAttribute("aria-label", "Next occurrence");
  syncReaderCaseControl();
}

function normalizeWordForMatch(value) {
  return Array.from(String(value || "").normalize("NFKD"))
    .filter(character => /^\p{Letter}$/u.test(character))
    .join("")
    .toLocaleLowerCase(state.language?.locale || undefined)
    .replace(/ς/g, "σ");
}

function wordMatchesTarget(value, word) {
  return normalizeWordForMatch(value) === normalizeWordForMatch(word.normalized_word || word.display_word);
}

function renderWordFocus() {
  const word = state.activeWord;
  const tokens = extractWords(state.currentText.text);
  const matches = tokens.filter(token => wordMatchesTarget(token.text, word));
  const fragment = document.createDocumentFragment();
  if (state.activeOccurrence >= matches.length) state.activeOccurrence = Math.max(0, matches.length - 1);
  let cursor = 0;
  let occurrence = 0;
  for (const token of tokens) {
    fragment.appendChild(document.createTextNode(readerText(state.currentText.text.slice(cursor, token.index))));
    const span = document.createElement("button");
    span.type = "button";
    span.dataset.wordInfo = token.text;
    const isMatch = wordMatchesTarget(token.text, word);
    span.className = `text-word${isMatch ? " current-word" : ""}`;
    if (isMatch) {
      span.dataset.occurrence = occurrence;
      if (occurrence === state.activeOccurrence) span.classList.add("occurrence-focused");
      occurrence += 1;
    }
    span.textContent = readerText(token.text);
    fragment.appendChild(span);
    cursor = token.index + token.text.length;
  }
  fragment.appendChild(document.createTextNode(readerText(state.currentText.text.slice(cursor))));
  $("passage-text").replaceChildren(fragment);
  applyScriptAttributes($("passage-text"));
  $("letter-rank").textContent = word.rank;
  $("letter-rank-total").textContent = `/ ${distinctWordCount()}`;
  $("current-letter").textContent = word.display_word;
  const coverage = wordCoverageIncluding(word);
  $("letter-cumulative").textContent = formatPct(coverage);
  $("reader-coverage-note").textContent =
    `Learn this and you’ll have unlocked ${formatPct(coverage)}% of the corpus at the word level.`;
  $("rank-info-button").style.setProperty("--rank-share", `${word.rank / Math.max(1, distinctWordCount()) * 100}%`);
  $("coverage-info-button").style.setProperty("--coverage-angle", `${Math.min(100, Number(word.pct_of_corpus)) * 3.6}deg`);
  $("letter-info-button").setAttribute("aria-label", `Show information about ${word.display_word}`);
  $("letter-info-button").classList.add("word-focus");
  $("letter-forms").closest(".forms-wrap").hidden = true;
  $("form-info-bar").hidden = false;
  state.currentOccurrenceCount = matches.length;
  $("form-info-text").textContent = matches.length
    ? `${state.activeOccurrence + 1}/${matches.length} occurrences in this text`
    : "0 occurrences in this text";
  $("start-lesson").disabled = false;
  $("start-lesson").classList.add("word-go");
  const verb = isWordLearned(word) ? "Review" : "Learn";
  $("start-lesson-verb").textContent = verb;
  $("start-lesson").dataset.mobileLabel = verb;
  $("start-lesson").setAttribute("aria-label", `Start the word lesson for ${word.display_word}`);
  $("letter-back").hidden = state.activeOccurrence <= 0;
  $("letter-next").hidden = state.activeOccurrence >= matches.length - 1;
  $("letter-back").setAttribute("aria-label", "Previous occurrence");
  $("letter-next").setAttribute("aria-label", "Next occurrence");
}

function focusWord(wordOrId) {
  const word = typeof wordOrId === "object" ? wordOrId : state.words.find(item => Number(item.word_id) === Number(wordOrId));
  if (!word) return;
  clearLessonUi();
  state.focusMode = "word";
  state.activeWord = word;
  state.activeOccurrence = 0;
  showReader();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function focusNextLetter() {
  state.focusMode = "letter";
  state.activeWord = null;
  $("start-lesson").classList.remove("word-go");
  $("form-info-bar").hidden = true;
  continueToNextLetter({ start: false });
}

function autoSkipCompleted() {
  return Boolean(state.account?.authenticated && state.account.user?.auto_skip_completed);
}

function isLetterCompleteForNavigation(letter) {
  return lessonFormTypes(letter).every(formType => isLessonComplete(letter, formType));
}

function navigationTarget(offset) {
  const direction = offset < 0 ? -1 : 1;
  let index = state.activeLetterIndex + direction;

  const { counts } = countLetters(state.currentText?.text || "");
  while (index >= 0 && index < state.letters.length) {
    const letter = state.letters[index];
    if ((counts.get(letter.canonical_char) || 0) > 0 && !isLetterCompleteForNavigation(letter)) return index;
    index += direction;
  }
  return -1;
}

function renderPassage(current) {
  const characters = Array.from(state.currentText.text);
  const displayedCharacters = characters;
  const fragment = document.createDocumentFragment();
  const formCounts = {};
  const showVerseMarkers = state.currentText.sourceType === "book";
  let occurrence = 0;
  let wordButton = null;
  Object.keys(current.forms || {}).forEach((formType) => { formCounts[formType] = 0; });

  for (let index = 0; index < characters.length; index += 1) {
    const character = characters[index];
    const startsVerse = showVerseMarkers
      && /^\d$/.test(character)
      && (index === 0 || characters[index - 1] === "\n");
    if (startsVerse) {
      wordButton = null;
      let markerEnd = index + 1;
      while (markerEnd < characters.length && /^[\d-]$/.test(characters[markerEnd])) markerEnd += 1;
      const verseNumber = characters.slice(index, markerEnd).join("");
      const marker = document.createElement("sup");
      marker.className = "verse-marker";
      marker.textContent = verseNumber;
      marker.setAttribute("aria-label", `Verse ${verseNumber}`);
      fragment.appendChild(marker);
      index = markerEnd - 1;
      continue;
    }
    if (showVerseMarkers && character === "\n") { wordButton = null; continue; }
    if (/^\p{Mark}$/u.test(character) && wordButton?.lastChild) {
      wordButton.lastChild.textContent += character;
      wordButton.dataset.wordInfo += character;
      continue;
    }
    const canonical = canonicalCharacter(character);
    const span = document.createElement("span");
    span.className = "text-character";
    span.textContent = displayedCharacters[index];
    if (canonical === current.canonical_char) {
      const form = state.language.language_key === "greek"
        ? formTypeForCharacter(displayedCharacters, index, current)
        : formTypeForCharacter(characters, index, current);
      formCounts[form] = (formCounts[form] || 0) + 1;
      span.dataset.form = form;
      if (!state.activeForm || state.activeForm === form) {
        span.classList.add("current");
        span.dataset.occurrence = occurrence;
        if (occurrence === state.activeOccurrence) span.classList.add("occurrence-focused");
        occurrence += 1;
      } else span.classList.add(isLessonComplete(current, form) ? "covered" : "upcoming");
    } else if (canonical) {
      const letter = state.letterByChar.get(canonical);
      span.classList.add(isLessonComplete(letter, formTypeForCharacter(displayedCharacters, index, letter)) ? "covered" : "upcoming");
    } else {
      span.classList.add("neutral");
    }
    if (/^\p{Letter}$/u.test(character)) {
      if (!wordButton) {
        wordButton = document.createElement("button");
        wordButton.type = "button";
        wordButton.className = "text-word-info";
        wordButton.dataset.wordInfo = "";
        fragment.appendChild(wordButton);
      }
      wordButton.dataset.wordInfo += character;
      wordButton.appendChild(span);
    } else {
      wordButton = null;
      fragment.appendChild(span);
    }
  }
  $("passage-text").replaceChildren(fragment);
  state.currentOccurrenceCount = occurrence;
  if (state.activeOccurrence >= occurrence) state.activeOccurrence = Math.max(0, occurrence - 1);
  return formCounts;
}

function greekCharacterForForm(characters, index, formType) {
  const character = characters[index];
  if (formType === "uppercase") return character.toLocaleUpperCase("el-GR");
  // Preserve the word context when a capital Sigma becomes lowercase.
  if (character === "Σ") {
    const before = characters.slice(0, index).join("");
    const after = characters.slice(index + 1).join("");
    if (/\p{Cased}\p{Case_Ignorable}*$/u.test(before)
      && !/^\p{Case_Ignorable}*\p{Cased}/u.test(after)) return "ς";
  }
  return character.toLocaleLowerCase("el-GR");
}

function readerCharacter(character) {
  if (state.language?.language_key !== "greek") return character;
  return displayedGreekCase() === "uppercase"
    ? String(character).toLocaleUpperCase("el-GR")
    : String(character).toLocaleLowerCase("el-GR");
}

function readerText(text) {
  if (state.language?.language_key !== "greek") return text;
  return displayedGreekCase() === "uppercase"
    ? String(text).toLocaleUpperCase("el-GR")
    : String(text).toLocaleLowerCase("el-GR");
}

function displayedGreekCase() {
  if (state.language?.language_key === "greek" && state.lesson && state.lesson.stage !== "report") {
    const [formType] = activeLessonForm();
    return formType === "uppercase" ? "uppercase" : "lowercase";
  }
  return state.readerCase;
}

function syncReaderCaseControl() {
  const showReaderCase = state.language?.language_key === "greek";
  $("reader-case-control").hidden = true;
  document.querySelectorAll("[data-reader-case]").forEach((button) => {
    const selected = button.dataset.readerCase === displayedGreekCase();
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
    button.disabled = Boolean(state.lesson);
  });
}

function formTypeForCharacter(characters, index, current) {
  if (state.language.language_key === "arabic") {
    return contextualForm(characters, index);
  }
  const plainForm = state.formByChar.get(baseCharacter(characters[index])) || "standard";
  if (state.language.language_key === "hebrew") {
    let cluster = String(characters[index] || "").normalize("NFD");
    for (let cursor = index + 1; cursor < characters.length && /^\p{Mark}$/u.test(characters[cursor]); cursor++) cluster += characters[cursor];
    const dottedForm = plainForm === "final" ? "final_dagesh" : "dagesh";
    return cluster.includes("\u05bc") && current.forms?.[dottedForm] ? dottedForm : plainForm;
  }
  return state.formByChar.get(baseCharacter(characters[index])) || Object.keys(current.forms || {})[0] || "standard";
}

function renderForms(current, formCounts) {
  const allForms = Object.entries(current.forms || {}).filter(([, form]) => Number(form.count) > 0);
  const forms = allForms.sort(([, a], [, b]) => a.sort_order - b.sort_order);
  $("letter-forms").closest(".forms-wrap").hidden = forms.length <= 1;
  $("letter-forms").innerHTML = forms.map(([formType, form]) => {
    const selected = state.activeForm === formType;
    return `<button class="form-button${selected ? " selected" : ""}" type="button" ${state.lesson ? "disabled" : ""}
      data-form="${escapeHtml(formType)}" aria-pressed="${selected}">
      <b>${escapeHtml(form.display_char || current.canonical_char)}</b>
      <small>${escapeHtml(formLabel(formType))}</small>
    </button>`;
  }).join("") + formsInfoButton();
  document.querySelectorAll(".form-button").forEach((button) => {
    button.addEventListener("click", () => {
      state.activeForm = button.dataset.form;
      state.activeOccurrence = 0;
      saveReader();
      renderReader();
    });
  });
  const bar = $("form-info-bar");
  if (state.activeForm) {
    const count = formCounts[state.activeForm] || 0;
    $("form-info-text").textContent = `${count.toLocaleString()}/${Object.values(formCounts).reduce((sum, value) => sum + value, 0).toLocaleString()} occurrences of ${current.name} in this text are in the ${formLabel(state.activeForm).toLowerCase()} form.`;
    bar.hidden = false;
  } else {
    bar.hidden = true;
  }
}

function startLesson(letterIndex = state.activeLetterIndex, { skipIntroduction = false } = {}) {
  if (!skipIntroduction && introRequired()) { startIntroduction(); return; }
  if (!state.currentText || !state.letters.length) return;
  if (state.coach) finishGuide();
  state.activeLetterIndex = Math.max(0, Math.min(state.letters.length - 1, letterIndex));
  const current = currentLetter();
  state.manualLessonSelection = false;
  const formType = selectedLessonFormType(current);
  const source = lessonTextSource(current, formType);
  state.lesson = {
    formIndex: 0,
    stage: "intro",
    text: source.text,
    sourceNote: source.note,
    absent: !wordContainsForm(source.text, current, formType),
    forms: lessonForms(current, formType),
    phraseSelections: new Set(),
    completedStages: new Set(),
    rounds: { isolated: 0, word: 0 },
    usedTargets: new Set(),
    usedRegions: { isolated: new Set(), word: new Set() },
  };
  trackActivity("lesson_started", { form: state.lesson.forms[0][0], review: isLessonComplete(current, state.lesson.forms[0][0]), absent: state.lesson.absent });
  saveReader();
  showReader();
  window.scrollTo({ top: 0, behavior: "instant" });
  renderLesson();
}

function lessonTextSource(current, formType) {
  const selectedText = state.currentText?.text || "";
  if (state.language?.language_key !== "greek" || formType !== "uppercase") return { text: selectedText, note: "" };
  if (containsNativeForm(selectedText, current, formType)) return { text: selectedText, note: "" };
  const elsewhere = (state.chapters || []).find(chapter => chapter.content
    && chapter.text_id !== state.currentText?.textId
    && containsNativeForm(chapter.content, current, formType));
  if (elsewhere) return {
    text: elsewhere.content,
    note: `This uppercase example comes from ${elsewhere.title || "elsewhere in the selected book"}.`,
  };
  return {
    text: selectedText.toLocaleUpperCase("el-GR"),
    note: "No uppercase example was available in the loaded texts, so this practice copy is shown in uppercase.",
  };
}

function lessonText() {
  return state.lesson?.text ?? state.currentText?.text ?? "";
}

function lessonDisplayText(text) {
  return state.language?.language_key === "greek" && activeLessonForm()?.[0] === "uppercase"
    ? String(text)
    : readerText(text);
}

function containsNativeForm(text, current, formType) {
  const characters = Array.from(String(text || ""));
  return characters.some((character, index) => canonicalCharacter(character) === current.canonical_char
    && formTypeForCharacter(characters, index, current) === formType);
}

function returnToReader() {
  clearLessonUi();
  showReader();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function clearLessonUi() {
  resetLessonScroll();
  stopAudio();
  state.lesson = null;
  document.body.classList.remove("lesson-active");
  $("lesson-overlay").hidden = true;
  $("lesson-progress-dock").hidden = true;
  $("word-translation").hidden = true;
  $("lesson-remaining").hidden = true;
  $("lesson-instruction-row").hidden = true;
  $("lesson-instruction-row").replaceChildren();
  $("lesson-app").replaceChildren();
  $("start-lesson").disabled = false;
}

function primaryLessonFormType(letter) {
  const entries = Object.entries(letter.forms || {})
    .filter(([, form]) => Number(form.count) > 0)
    .sort(([, a], [, b]) => a.sort_order - b.sort_order);
  const primaryType = state.language?.language_key === "arabic"
    ? "isolated"
    : (state.language?.language_key === "greek" ? "lowercase" : "standard");
  return entries.find(([formType]) => formType === primaryType)?.[0] || entries[0]?.[0] || "standard";
}

function lessonFormTypes(letter) {
  const entries = Object.entries(letter.forms || {})
    .filter(([, form]) => Number(form.count) > 0)
    .sort(([, a], [, b]) => a.sort_order - b.sort_order);
  const primaryType = primaryLessonFormType(letter);
  const primary = entries.find(([formType]) => formType === primaryType) || entries[0]
    || ["standard", { display_char: letter.canonical_char, sort_order: 1 }];
  return [primary, ...entries.filter(([formType]) => formType !== primary[0])]
    .map(([formType]) => formType);
}

function selectedLessonFormType(letter) {
  if (state.activeForm && letter.forms?.[state.activeForm]) return state.activeForm;
  if (state.language?.language_key === "greek" && letter.forms?.[state.readerCase]) return state.readerCase;
  const primaryType = primaryLessonFormType(letter);
  if (!state.currentText) return primaryType;
  return lessonFormTypes(letter).find((formType) => textContainsForm(letter, formType)) || primaryType;
}

function lessonForms(letter, selectedFormType = selectedLessonFormType(letter)) {
  const formType = lessonFormTypes(letter).includes(selectedFormType)
    ? selectedFormType
    : primaryLessonFormType(letter);
  return [[formType, letter.forms?.[formType] || {
    display_char: letter.canonical_char,
    sort_order: 1,
  }]];
}

function activeLessonForm() {
  return state.lesson?.forms?.[state.lesson.formIndex] || ["standard", { display_char: currentLetter()?.canonical_char || "" }];
}

function renderLesson() {
  resetLessonScroll();
  if (!state.lesson || !currentLetter()) return;
  document.body.classList.add("lesson-active");
  document.documentElement.style.setProperty("--lesson-top", `${document.querySelector(".top-chrome").offsetHeight}px`);
  $("start-lesson").disabled = true;
  renderCurrentLetter();
  syncReaderCaseControl();
  renderLessonProgress();
  const renderers = {
    intro: renderLessonIntro,
    isolated: renderIsolatedActivity,
    word: renderWordActivity,
    phrase: renderPhraseActivity,
    report: renderLessonReport,
  };
  renderers[state.lesson.stage]?.();
}

function renderLessonProgress() {
  const stages = ["intro", "isolated", "word", "phrase", "report"];
  const labels = ["Intro", "Letter", "Word", "Sentence", "Done"];
  const index = stages.indexOf(state.lesson.stage);
  const track = $("lesson-progress-track");
  track.setAttribute("aria-label", "Lesson sections");
  track.innerHTML = labels.map((label, i) => {
    const rounds = state.lesson.rounds[stages[i]];
    const count = rounds === undefined ? "" : ` ${Math.min(rounds + (i === index ? 1 : 0), 3)}/3`;
    const segments = i === 1 || i === 2 ? 3 : 1;
    const bars = i === 4 ? "" : `<span class="lesson-segments" aria-hidden="true">${Array.from({ length: segments }, (_, j) => {
      const done = state.lesson.completedStages.has(stages[i]) || j < (rounds || 0);
      return `<b class="${done ? 'done' : i === index && i > 0 && j === (rounds || 0) ? 'active' : ''}"></b>`;
    }).join("")}</span>`;
    const unavailable = stages[i] === "report" && !state.lesson.completionRecorded;
    return `<button type="button" class="lesson-step ${state.lesson.completedStages.has(stages[i]) ? 'reached' : ''}" ${unavailable ? 'disabled' : ''} ${i === index ? 'aria-current="step"' : ''} data-stage="${stages[i]}"><i aria-hidden="true"></i><small>${label}${count}</small></button>${bars}`;
  }).join("");
  track.querySelectorAll("[data-stage]").forEach(button => button.addEventListener("click", () => {
    if (!state.lesson || state.lesson.busy) return;
    const stage = button.dataset.stage;
    if (stage === "report" && !state.lesson.completionRecorded) return;
    if (stage === state.lesson.stage || state.lesson.absent) return;
    state.lesson.stage = stage;
    if (stage in state.lesson.rounds) {
      state.lesson.rounds[stage] = 0;
      state.lesson.completedStages.delete(stage);
      state.lesson.usedRegions[stage].clear();
    }
    stopAudio();
    renderLesson();
  }));
  $("lesson-remaining").hidden = state.lesson.stage !== "phrase";
  $("lesson-progress-dock").hidden = false;
}

function letterPronunciation(current, formType) {
  const fallback = { sounds: current.sound_variants || [], lead: "Usually", note: "" };
  if (state.language?.language_key !== "hebrew") return fallback;
  const dotted = ["dagesh", "final_dagesh"].includes(formType);
  const pairs = {
    bet: ["v", "b"], kaf: ["x", "k"], pe: ["f", "p"],
    gimel: ["ɣ", "g"], dalet: ["ð", "d"], tav: ["θ", "t"],
  };
  const historical = {
    gimel: "ɣ is a voiced fricative, often written gh. Many modern readers use g for both forms.",
    dalet: "ð is th as in this. Many modern readers use d for both forms.",
    tav: "θ is th as in thin. Many modern readers use t for both forms.",
  };
  if (current.letter_key === "vav") return dotted
    ? { sounds: ["u", "ww"], lead: "Depending on the word:", note: "Shuruq is the vowel u (oo in food). A consonantal dagesh instead marks doubled w in traditional reading. Read the surrounding vowel points to distinguish them." }
    : { sounds: ["w", "o"], lead: "Depending on the word:", note: "As a consonant, Vav is w. With holam, Vav can mark the vowel o. Neither form has an internal dot." };
  if (current.letter_key === "he") return dotted
    ? { sounds: ["h"], lead: "Usually", note: "Mappiq marks a pronounced h, especially at the end of a word; it does not double He." }
    : { ...fallback, note: "He is h as a consonant; at the end of a word, an undotted He can instead mark a vowel and be silent." };
  if (current.letter_key === "alef") return dotted
    ? { sounds: ["ʔ"], lead: "Consonantal", note: "The rare internal dot draws attention to the pronounced Alef: a glottal stop, the catch between the syllables of uh-oh." }
    : { ...fallback, note: "Alef can be a glottal stop or be silent, depending on the word." };
  if (pairs[current.letter_key]) {
    const [soft, hard] = pairs[current.letter_key];
    const note = dotted
      ? "Dagesh gives the stop sound. A strong dagesh also marks a doubled consonant in traditional reading."
      : historical[current.letter_key] || ({ bet: "Without dagesh, Bet is v as in vine.", kaf: "Without dagesh, Kaf is x (kh), as in Bach or loch.", pe: "Without dagesh, Pe is f as in fine." })[current.letter_key];
    return { sounds: [dotted ? hard : soft], lead: historical[current.letter_key] ? "In traditional Biblical reading:" : "Usually", note };
  }
  return { ...fallback, note: dotted
    ? "Dagesh marks a doubled consonant: hold the sound longer in traditional reading. Many modern readers do not pronounce the doubling."
    : Number(current.forms?.dagesh?.count) > 0 ? "Without dagesh, this consonant is not marked for doubling." : "" };
}

function letterSoundMarkup(current, formType) {
  const pronunciation = letterPronunciation(current, formType);
  const sounds = pronunciation.sounds || [];
  return `<div class="letter-pronunciation"><span>${sounds.length ? escapeHtml(pronunciation.lead) : "Sound not available"}</span>
    ${sounds.map(sound => {
      const phoneme = soundPhoneme(current, sound);
      return `<bdi class="sound-variant">${escapeHtml(sound)}${phoneme !== sound ? ` <span class="phonetic-notation">/${escapeHtml(phoneme)}/</span>` : ""}</bdi>`;
    }).join('<span class="sound-divider">or</span>')}</div>
    ${pronunciation.note ? `<p class="letter-pronunciation-note">${escapeHtml(pronunciation.note)}</p>` : ""}`;
}

function soundPhoneme(letter, sound) {
  if (state.language?.language_key !== "arabic") return sound;
  const perLetter = {
    alif: { aa: "aː" }, ha_heavy: { h: "ħ", "7": "ħ" }, kha: { kh: "x", "5": "x" },
    tha: { th: "θ" }, jim: { j: "dʒ" }, dhal: { dh: "ð", th: "ð" },
    shin: { sh: "ʃ" }, sad: { s: "sˤ", "9": "sˤ" }, dad: { d: "dˤ" },
    ta_heavy: { t: "tˤ", "6": "tˤ" }, za_heavy: { z: "zˤ", dh: "zˤ" },
    ayn: { a: "ʕ", "3": "ʕ" }, ghayn: { gh: "ɣ" },
    qaf: { q: "q", k: "k", "8": "q" },
    waw: { oo: "uː", w: "w", u: "u", o: "o" },
    ya: { ee: "iː", y: "j", i: "i" }, hamza: { "'": "ʔ" },
  };
  return perLetter[letter.letter_key]?.[sound] || sound;
}

function letterDetailMarkup(current, formType, context) {
  const form = current.forms?.[formType] || {};
  const isPrimary = formType === primaryLessonFormType(current);
  const scriptAttrs = `dir="${escapeHtml(state.language.direction)}" lang="${escapeHtml(state.language.iso_code)}"`;
  const audio = (path, label) => lessonDetailAudio(path, label, context);
  const forms = Object.entries(current.forms || {})
    .filter(([, value]) => Number(value.count) > 0)
    .sort(([, a], [, b]) => a.sort_order - b.sort_order);
  const total = Number(current.total_count) || 0;
  const formShare = value => total ? (Number(value.count) || 0) / total * 100 : 0;
  const formsMarkup = forms.map(([type, value]) => `<span class="lesson-form-stat">
    <b ${scriptAttrs}>${escapeHtml(value.display_char)}</b>
    <span>(${escapeHtml(formLabel(type).toLowerCase())})</span> <span>${formShare(value).toFixed(1)}%</span></span>`).join("");
  const coverage = formatPct(lessonCoverageIncluding(current, formType));
  return `<div class="lesson-name-row"><strong class="lesson-letter-name">${escapeHtml(current.name)}</strong>
      ${audio(current.name_audio_path, `Hear the name ${current.name}`)}</div>
    ${isPrimary ? "" : `<p class="lesson-written">${escapeHtml(formIntroduction(formType, current.name))}</p>`}
    <div class="lesson-glyph" ${scriptAttrs}>${escapeHtml(form.display_char || current.canonical_char)}</div>
    <div class="lesson-facts">
      <p class="lesson-stat"><span class="lesson-stat-label">Rank by frequency</span><strong>${current.rank}/${state.letters.length}</strong></p>
      <p class="lesson-stat"><span class="lesson-stat-label">In the ${escapeHtml(state.corpus.name)} <sup>*</sup></span><strong>${coverage}%</strong></p>
    ${forms.length > 1 ? `<div class="lesson-stat"><span class="lesson-stat-label">Written forms</span><div class="lesson-written-forms">${formsMarkup}</div></div>` : ""}
    </div>
    <p class="detail-section-label">SOUND</p>${letterSoundMarkup(current, formType)}
    ${corpusCreditMarkup()}`;
}

function lessonDetailAudio(path, label, context) {
  if (context === "modal") return modalAudioButton(path, label);
  if (!path) return "";
  return `<button class="lesson-audio-button" type="button" data-lesson-audio="${escapeHtml(path)}" aria-label="${escapeHtml(label)}">${audioPlayIcon()}</button>`;
}

function renderLessonIntro() {
  const current = currentLetter();
  const [formType] = activeLessonForm();
  $("lesson-instruction-row").hidden = true;
  renderPassage(current);
  $("lesson-app").innerHTML = `
    <section class="lesson-intro-card">
      <p class="lesson-card-level">LETTER</p>
      ${letterDetailMarkup(current, formType, "lesson")}
      ${state.lesson.sourceNote ? `<p class="lesson-source-note">${escapeHtml(state.lesson.sourceNote)}</p>` : ""}
      ${state.lesson.absent ? "<p>This form doesn’t appear in the text you have selected.</p>" : ""}
      <button class="lesson-primary-button" type="button" ${state.lesson.absent ? "data-continue-after-report" : "data-lesson-next"}>${state.lesson.absent ? "OK" : "FIND IT"}</button>
    </section>`;
  $("lesson-overlay").hidden = false;
}

function formIntroduction(formType, letterName) {
  if (["dagesh", "final_dagesh"].includes(formType)) return formLabel(formType);
  const copy = {
    initial: "At the beginning of a word",
    medial: "In the middle of a word",
    final: "At the end of a word",
    uppercase: "As an uppercase letter",
    lowercase: "As a lowercase letter",
  };
  return copy[formType] || `${letterName} also looks like this:`;
}

function renderIsolatedActivity() {
  const current = currentLetter();
  const [formType] = activeLessonForm();
  showLessonInstruction(`Which highlighted letter is ${current.name.toLocaleLowerCase()} (${formLabel(formType).toLowerCase()})?`);
  const activity = isolatedWordActivity(current, formType);
  renderPassageChoices(activity?.choices || [], "isolated");
}

function isolatedWordActivity(current, formType) {
  const units = textLetterUnits(formType);
  const choices = nearbyLessonChoices(units,
    unit => unit.canonical === current.canonical_char
      && (state.language.language_key === "greek"
        ? wordContainsForm(unit.displayText || unit.text, current, formType)
        : unit.formType === formType),
    unit => unit.canonical !== current.canonical_char || (state.language.language_key === "hebrew" && unit.formType !== formType), "isolated");
  if (!choices.length) return null;
  return { start: choices[0].start, end: choices.at(-1).end, choices };
}

// Prefer consecutive choices within a sentence; skip extra targets only when needed.
function nearbyLessonChoices(items, isTarget, isDistractor, stage) {
  const text = lessonText();
  const regions = Array.from(text.matchAll(/[^.!?;\n\u037e\u05c3]+[.!?;\u037e\u05c3]?/gu));
  const candidates = [];
  const identity = item => stage === "isolated"
    ? `${item.canonical || item.text}${state.language?.language_key === "hebrew" ? `:${item.formType}` : ""}`
    : item.text.normalize("NFC");
  const distinct = group => new Set(group.map(identity)).size === group.length;
  const uniqueDistractors = group => {
    const seen = new Set();
    return group.filter(item => {
      if (!isDistractor(item) || seen.has(identity(item))) return false;
      seen.add(identity(item));
      return true;
    });
  };
  for (const region of regions) {
    const local = items.filter(item => item.start >= region.index && item.end <= region.index + region[0].length);
    for (let i = 0; i + 4 <= local.length; i++) {
      const group = local.slice(i, i + 4);
      if (distinct(group) && group.filter(isTarget).length === 1 && group.every(item => isTarget(item) || isDistractor(item))) {
        candidates.push({ region: region.index, choices: group, consecutive: true });
      }
    }
    for (const target of local.filter(isTarget)) {
      const nearby = uniqueDistractors([...local].sort((a, b) => Math.abs(a.start - target.start) - Math.abs(b.start - target.start))).slice(0, 3);
      if (nearby.length === 3) candidates.push({ region: region.index, choices: [...nearby, target], consecutive: false });
    }
  }
  const used = state.lesson?.usedRegions?.[stage];
  const fresh = candidates.filter(candidate => !used?.has(candidate.region));
  const pool = fresh.length ? fresh : candidates;
  const consecutive = pool.filter(candidate => candidate.consecutive);
  const selected = shuffleChoices(consecutive.length ? consecutive : pool)[0];
  if (selected) {
    used?.add(selected.region);
    return selected.choices.map(item => ({ ...item, correct: isTarget(item) })).sort((a, b) => a.start - b.start);
  }
  // Very short pasted texts may not have four suitable choices in a sentence.
  const target = pickLessonTarget(items.filter(isTarget));
  if (!target) return [];
  return [...uniqueDistractors([...items].sort((a, b) => Math.abs(a.start - target.start) - Math.abs(b.start - target.start))).slice(0, 3), target]
    .map(item => ({ ...item, correct: isTarget(item) })).sort((a, b) => a.start - b.start);
}

function shuffleChoices(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function pickLessonTarget(targets) {
  const unused = targets.filter(item => !state.lesson?.usedTargets?.has(item.start ?? item.index));
  const target = shuffleChoices(unused.length ? unused : targets)[0];
  if (target) state.lesson?.usedTargets?.add(target.start ?? target.index);
  return target;
}

let answerAudioContext = null;

function audioPlayIcon() {
  return '<svg class="audio-play-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7 4.5a1 1 0 0 1 1.5-.86l12 7.5a1 1 0 0 1 0 1.72l-12 7.5A1 1 0 0 1 7 19.5z"/></svg>';
}

function positiveHaptic(celebration = false) {
  // Optional enhancement: iOS browsers do not expose the Vibration API.
  // Keep feedback brief, with a distinct three-pulse celebration.
  if (typeof navigator.vibrate !== "function") return;
  try { navigator.vibrate(celebration ? [30, 60, 40, 60, 60] : 25); } catch {}
}

function playAnswerSound(correct) {
  if (correct) positiveHaptic();
  return playTones(correct ? [659.25, 880] : [220, 164.81]);
}

async function playTones(frequencies, spacing = 0.09) {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    if (!answerAudioContext || answerAudioContext.state === "closed") {
      answerAudioContext = new AudioContext();
    }
    const context = answerAudioContext;
    if (context.state !== "running") await context.resume();
    const start = context.currentTime;
    frequencies.forEach((frequency, index) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const at = start + index * spacing;
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.12, at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.001, at + 0.22);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
      oscillator.start(at);
      oscillator.stop(at + 0.24);
    });
  } catch {
    // Audio availability must never interrupt an answer or lesson progress.
  }
}

function answerRoundChoice(button, stage) {
  const lesson = state.lesson;
  if (!lesson || lesson.stage !== stage || lesson.busy || button.disabled) return;
  trackActivity("answer_submitted", { stage, round: lesson.rounds[stage] + 1, correct: button.dataset.correct === "true" });
  if (button.dataset.correct !== "true") {
    button.disabled = true;
    playAnswerSound(false);
    button.classList.add("incorrect");
    registerWrongAttempt(stage);
    setTimeout(() => { button.classList.remove("incorrect"); button.disabled = false; }, 500);
    return;
  }
  lesson.busy = true;
  playAnswerSound(true);
  button.classList.add("correct");
  button.setAttribute("aria-pressed", "true");
  setTimeout(() => {
    if (state.lesson !== lesson) return;
    lesson.busy = false;
    lesson.rounds[stage] += 1;
    if (lesson.rounds[stage] === 3) advanceLesson();
    else renderLesson();
  }, 700);
}

function answerIsolatedChoice(button) { answerRoundChoice(button, "isolated"); }

function renderWordActivity() {
  const current = currentLetter();
  const [formType] = activeLessonForm();
  const choices = wordChoices(current, formType);
  showLessonInstruction(`Which highlighted word contains ${current.name.toLocaleLowerCase()} (${formLabel(formType).toLowerCase()})?`);
  renderPassageChoices(choices, "word");
}

function extractWords(text = state.currentText.text) {
  return Array.from(String(text || "").matchAll(/[\p{Letter}\p{Mark}]+/gu), (match) => ({ text: match[0], index: match.index }));
}

function wordChoices(current, formType) {
  const words = extractWords(lessonText());
  return nearbyLessonChoices(words.map(word => ({ ...word, start: word.index, end: word.index + word.text.length })),
    word => wordContainsForm(word.text, current, formType),
    word => state.language.language_key === "hebrew" ? !wordContainsForm(word.text, current, formType) : !wordContainsLetter(word.text, current), "word");
}

function answerWordChoice(button) { answerRoundChoice(button, "word"); }

function renderPhraseActivity() {
  const current = currentLetter();
  const [formType] = activeLessonForm();
  const phrase = phraseWords(current, formType);
  state.lesson.phraseSelections = new Set();
  const targetCount = phrase.filter((word) => word.correct).length;
  showLessonInstruction(`Which highlighted words contain ${current.name.toLocaleLowerCase()} (${formLabel(formType).toLowerCase()})?`);
  $("lesson-remaining").textContent = `${targetCount} to find`;
  renderPhrasePassage(phrase);
}

function phraseWords(current, formType) {
  const text = lessonText();
  const phrases = Array.from(text.matchAll(/[^.!?;\n\u037e\u05c3]+[.!?;\u037e\u05c3]?/gu));
  const candidates = phrases.filter(match => wordContainsForm(match[0], current, formType));
  const selected = shuffleChoices(candidates)[0];
  if (!selected) return [];
  return extractWords(selected[0]).map(word => ({ ...word,
    start: selected.index + word.index, end: selected.index + word.index + word.text.length,
    correct: wordContainsForm(word.text, current, formType),
  }));
}

function answerPhraseWord(button) {
  const lesson = state.lesson;
  if (!lesson || lesson.busy || button.disabled) return;
  trackActivity("answer_submitted", { stage: "phrase", correct: button.dataset.correct === "true" });
  if (button.dataset.correct !== "true") {
    button.disabled = true;
    playAnswerSound(false);
    button.classList.add("incorrect");
    registerWrongAttempt("phrase");
    setTimeout(() => { button.classList.remove("incorrect"); button.disabled = false; }, 500);
    return;
  }
  playAnswerSound(true);
  button.classList.add("correct");
  button.disabled = true;
  lesson.phraseSelections.add(button.dataset.phraseWord);
  const remaining = $("passage-text").querySelectorAll('[data-phrase-word][data-correct="true"]').length - lesson.phraseSelections.size;
  $("lesson-remaining").textContent = remaining ? `${remaining} more to find` : "You found them all!";
  if (!remaining) {
    lesson.busy = true;
    setTimeout(() => { if (state.lesson === lesson) { lesson.busy = false; advanceLesson(); } }, 700);
  }
}

function advanceLesson() {
  if (!state.lesson) return;
  trackActivity("section_completed", { stage: state.lesson.stage });
  state.lesson.completedStages.add(state.lesson.stage);
  const sequence = ["intro", "isolated", "word", "phrase"];
  const missing = sequence.filter(stage => !state.lesson.completedStages.has(stage));
  if (!missing.length && letterLessonReady()) {
    completeCurrentLesson();
    state.lesson.stage = "report";
  } else {
    state.lesson.stage = missing[0] || "isolated";
  }
  stopAudio();
  renderLesson();
}

function renderLessonReport() {
  const current = currentLetter();
  const progress = completedLessonCoverage();
  const nextIndex = nextUnlearnedLetterIndex();
  const nextLetter = nextIndex >= 0 ? state.letters[nextIndex] : null;
  $("lesson-instruction-row").hidden = true;
  $("lesson-progress-dock").hidden = true;
  renderPassage(current);
  $("lesson-app").innerHTML = `
    <section class="lesson-report-card">
      <h2 tabindex="-1">Congratulations!</h2>
      <span class="celebration-mark" aria-hidden="true">★</span>
      ${state.lesson.completedBefore ? '<div class="hebrew-family-unlocks" data-hebrew-unlocks><p role="status">Checking for new roots and base words…</p></div>' : ""}
      ${levelProgressMarkup("lesson-level-progress")}
      <p class="sr-only">You’ve unlocked ${formatPct(progress)}% of ${escapeHtml(state.language.name)} at the letter level.</p>
      <button class="lesson-primary-button" type="button" data-continue-after-report aria-label="${nextLetter ? 'Next letter' : 'Back to your text'}"><span aria-hidden="true">→</span></button>
    </section>`;
  renderLessonLevelProgress();
  const unlockSummary = $("lesson-app").querySelector("[data-hebrew-unlocks]");
  if (unlockSummary) void showHebrewUnlocks(unlockSummary, state.lesson);
  $("lesson-overlay").hidden = false;
  if (state.lesson.completedStages.has("phrase") && !state.lesson.celebrated) {
    state.lesson.celebrated = true;
    playTones([523.25, 659.25, 783.99, 1046.5], 0.14);
    showLessonConfetti();
  }
}

function showLessonConfetti(container = $("lesson-app")) {
  positiveHaptic(true);
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const confetti = document.createElement("div");
  confetti.className = "lesson-confetti";
  confetti.setAttribute("aria-hidden", "true");
  const colors = ["#c3a14e", "#49016f", "#eee7d9", "#e8dbef"];
  for (let index = 0; index < 60; index++) {
    const piece = document.createElement("i");
    piece.style.left = `${Math.random() * 100}%`;
    piece.style.backgroundColor = colors[index % colors.length];
    piece.style.setProperty("--drift", `${Math.random() * 160 - 80}px`);
    piece.style.setProperty("--spin", `${Math.random() * 720 - 360}deg`);
    piece.style.animationDelay = `${Math.random() * 0.45}s`;
    piece.style.animationDuration = `${1.8 + Math.random() * 0.7}s`;
    confetti.appendChild(piece);
  }
  container.appendChild(confetti);
  setTimeout(() => confetti.remove(), 3100);
}

function showLessonInstruction(instruction, supportingCopy) {
  $("lesson-overlay").hidden = true;
  $("lesson-instruction-row").innerHTML = `<div class="lesson-instruction-main"><p>${escapeHtml(instruction)}</p>${supportingCopy ? `<small>${escapeHtml(supportingCopy)}</small>` : ""}</div>`;
  $("lesson-instruction-row").hidden = false;
}

function handleLessonChoice(event) {
  const targetWord = event.target.closest("[data-target-word]");
  if (targetWord) { answerTargetWord(targetWord); return; }
  if (!state.lesson) {
    const word = event.target.closest("[data-word-info]");
    if (word && !state.introduction && !state.coach) void openWordInformation(word.dataset.wordInfo, word);
    return;
  }
  const isolatedChoice = event.target.closest("[data-isolated-choice]");
  if (isolatedChoice) answerIsolatedChoice(isolatedChoice);
  const wordChoice = event.target.closest("[data-word-choice]");
  if (wordChoice) answerWordChoice(wordChoice);
  const phraseWord = event.target.closest("[data-phrase-word]");
  if (phraseWord) answerPhraseWord(phraseWord);
}

function textLetterUnits(formType = displayedGreekCase()) {
  const text = lessonText();
  const characters = Array.from(text);
  const units = [];
  let offset = 0;
  for (let index = 0; index < characters.length; index += 1) {
    const character = characters[index];
    const start = offset;
    offset += character.length;
    if (/^\p{Mark}$/u.test(character)) {
      if (units.length && units.at(-1).end === start) {
        units.at(-1).text += character;
        if (units.at(-1).displayText) units.at(-1).displayText += character;
        units.at(-1).end = offset;
      }
      continue;
    }
    const canonical = canonicalCharacter(character);
    if (!canonical) continue;
    units.push({
      text: character,
      displayText: state.language.language_key === "greek"
        ? (formType === "uppercase" ? character : greekCharacterForForm(characters, index, formType))
        : null,
      start,
      end: offset,
      canonical,
      formType: formTypeForCharacter(characters, index, state.letterByChar.get(canonical)),
    });
  }
  return units;
}

function renderPassageChoices(choices, type) {
  const text = lessonText();
  const fragment = document.createDocumentFragment();
  let cursor = 0;
  for (const choice of choices) {
    appendLessonContext(fragment, text.slice(cursor, choice.start));
    const button = document.createElement("button");
    button.type = "button";
    button.className = `passage-choice passage-${type}-choice`;
    button.dataset.correct = String(choice.correct);
    button.setAttribute("aria-pressed", "false");
    if (type === "isolated") button.dataset.isolatedChoice = "";
    else button.dataset.wordChoice = "";
    button.textContent = type === "isolated"
      ? isolatedChoiceText(choice, text.slice(choice.start, choice.end))
      : lessonDisplayText(text.slice(choice.start, choice.end));
    fragment.appendChild(button);
    cursor = choice.end;
  }
  appendLessonContext(fragment, text.slice(cursor));
  $("passage-text").replaceChildren(fragment);
  applyScriptAttributes($("passage-text"));
  scrollLessonChoiceIntoView();
}

function renderIsolatedWordPassage(activity) {
  const text = lessonText();
  const fragment = document.createDocumentFragment();
  if (!activity) {
    appendLessonContext(fragment, text);
    $("passage-text").replaceChildren(fragment);
    return;
  }
  appendLessonContext(fragment, text.slice(0, activity.start));
  const word = document.createElement("mark");
  word.className = "lesson-letter-word";
  let cursor = activity.start;
  activity.choices.forEach((choice) => {
    word.appendChild(document.createTextNode(lessonDisplayText(text.slice(cursor, choice.start))));
    const button = document.createElement("button");
    button.type = "button";
    button.className = "passage-letter-choice";
    button.dataset.isolatedChoice = "";
    button.dataset.correct = String(choice.correct);
    button.setAttribute("aria-pressed", "false");
    const choiceText = isolatedChoiceText(choice, text.slice(choice.start, choice.end));
    button.setAttribute("aria-label", `Letter ${choiceText}`);
    button.textContent = choiceText;
    word.appendChild(button);
    cursor = choice.end;
  });
  word.appendChild(document.createTextNode(lessonDisplayText(text.slice(cursor, activity.end))));
  fragment.appendChild(word);
  appendLessonContext(fragment, text.slice(activity.end));
  $("passage-text").replaceChildren(fragment);
  applyScriptAttributes($("passage-text"));
  scrollLessonChoiceIntoView();
}

function isolatedChoiceText(choice, rawText) {
  if (choice.displayText) return choice.displayText;
  if (state.language?.language_key === "greek" && activeLessonForm()?.[0] === "uppercase") return rawText;
  if (state.language?.language_key !== "arabic" || !choice.correct) return readerText(rawText);
  const form = state.letterByChar.get(choice.canonical)?.forms?.[choice.formType];
  if (!form?.display_char) return rawText;
  const marks = Array.from(rawText).filter((character) => /^\p{Mark}$/u.test(character)).join("");
  return `${form.display_char}${marks}`;
}

function renderPhrasePassage(words) {
  const text = lessonText();
  const fragment = document.createDocumentFragment();
  if (!words.length) {
    appendLessonContext(fragment, text);
    $("passage-text").replaceChildren(fragment);
    return;
  }
  const phraseStart = words[0].start;
  const phraseEnd = words.at(-1).end;
  appendLessonContext(fragment, text.slice(0, phraseStart));
  const phrase = document.createElement("mark");
  phrase.className = "lesson-phrase-highlight";
  let cursor = phraseStart;
  words.forEach((word, index) => {
    phrase.appendChild(document.createTextNode(lessonDisplayText(text.slice(cursor, word.start))));
    const button = document.createElement("button");
    button.type = "button";
    button.className = "passage-choice phrase-word";
    button.dataset.phraseWord = String(index);
    button.dataset.correct = String(word.correct);
    button.textContent = lessonDisplayText(word.text);
    phrase.appendChild(button);
    cursor = word.end;
  });
  phrase.appendChild(document.createTextNode(lessonDisplayText(text.slice(cursor, phraseEnd))));
  fragment.appendChild(phrase);
  appendLessonContext(fragment, text.slice(phraseEnd));
  $("passage-text").replaceChildren(fragment);
  applyScriptAttributes($("passage-text"));
  scrollLessonChoiceIntoView();
}

function appendLessonContext(fragment, text) {
  if (!text) return;
  const span = document.createElement("span");
  span.className = "lesson-context";
  span.textContent = lessonDisplayText(text);
  fragment.appendChild(span);
}

function lessonScrollBounds() {
  if (!state.lesson || !["isolated", "word", "phrase", "word-find", "root-find"].includes(state.lesson.stage)) return null;
  const choices = [...$("passage-text").querySelectorAll(".passage-choice, .passage-letter-choice")];
  if (!choices.length) return null;
  const rects = choices.flatMap(choice => [...choice.getClientRects()]);
  const top = Math.max(document.querySelector(".top-chrome").getBoundingClientRect().bottom,
    $("lesson-instruction-row").getBoundingClientRect().bottom) + 16;
  const bottom = Math.min(innerHeight, $("lesson-progress-dock").getBoundingClientRect().top) - 16;
  const first = Math.min(...rects.map(rect => rect.top)) + scrollY;
  const last = Math.max(...rects.map(rect => rect.bottom)) + scrollY;
  // Short activities remain fully visible; long sentences can scroll end to end.
  const edges = [first - top, last - bottom];
  return { min: Math.max(0, Math.min(...edges)), max: Math.max(0, Math.max(...edges)) };
}

const lessonScroll = { timer: null, frame: null, hintTimer: null, touching: false };

function resetLessonScroll() {
  clearTimeout(lessonScroll.timer);
  clearTimeout(lessonScroll.hintTimer);
  cancelAnimationFrame(lessonScroll.frame);
  lessonScroll.frame = null;
  clearLessonScrollHint();
}

function clearLessonScrollHint() {
  const hint = $("lesson-instruction-row").querySelector(".lesson-scroll-hint");
  if (hint?.dataset.transientHint) hint.remove();
  else if (hint) {
    hint.textContent = hint.dataset.originalText;
    hint.classList.remove("lesson-scroll-hint");
  }
  $("passage-text").classList.remove("lesson-scroll-cue");
}

function interruptLessonScroll(event) {
  if (event.type === "keydown" && !["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) return;
  cancelAnimationFrame(lessonScroll.frame);
  lessonScroll.frame = null;
  clearTimeout(lessonScroll.timer);
}

function showLessonScrollHint() {
  const instruction = $("lesson-instruction-row").querySelector(".lesson-instruction-main");
  if (!instruction) return;
  let hint = instruction.querySelector("small");
  if (!hint) {
    hint = document.createElement("small");
    hint.dataset.transientHint = "true";
    hint.setAttribute("role", "status");
    instruction.append(hint);
  }
  if (!hint.classList.contains("lesson-scroll-hint")) hint.dataset.originalText = hint.textContent;
  hint.textContent = state.lesson.stage === "isolated"
    ? "Tap one of the highlighted letters to answer."
    : "Tap the highlighted words to answer.";
  hint.classList.add("lesson-scroll-hint");
  $("passage-text").classList.add("lesson-scroll-cue");
  clearTimeout(lessonScroll.hintTimer);
  lessonScroll.hintTimer = setTimeout(clearLessonScrollHint, 3200);
}

function constrainLessonScroll() {
  if (lessonScroll.frame !== null || lessonScroll.touching) return;
  clearTimeout(lessonScroll.timer);
  // Let the gesture settle before gently guiding the reader back.
  lessonScroll.timer = setTimeout(() => {
    const bounds = lessonScrollBounds();
    if (!bounds) return;
    const start = scrollY;
    const maxScroll = Math.max(0, document.documentElement.scrollHeight - innerHeight);
    const target = Math.min(maxScroll, Math.max(bounds.min, Math.min(bounds.max, start)));
    if (Math.abs(target - start) <= 2) return;
    showLessonScrollHint();
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    if (motion.matches) {
      window.scrollTo({ top: target, behavior: "instant" });
      return;
    }
    const started = performance.now();
    const animate = now => {
      if (!lessonScrollBounds()) { lessonScroll.frame = null; return; }
      if (motion.matches) {
        window.scrollTo({ top: target, behavior: "instant" });
        lessonScroll.frame = null;
        return;
      }
      const progress = Math.min(1, (now - started) / 480);
      const eased = 1 - Math.pow(1 - progress, 3);
      window.scrollTo({ top: start + (target - start) * eased, behavior: "instant" });
      if (progress < 1) lessonScroll.frame = requestAnimationFrame(animate);
      else lessonScroll.frame = null;
    };
    lessonScroll.frame = requestAnimationFrame(animate);
  }, 140);
}

function scrollLessonChoiceIntoView() {
  window.requestAnimationFrame(() => {
    const bounds = lessonScrollBounds();
    if (bounds) window.scrollTo({ top: (bounds.min + bounds.max) / 2, behavior: "instant" });
  });
}

function renderCurrentLetter() {
  const letter = currentLetter();
  const type = state.lesson ? activeLessonForm()[0] : selectedLessonFormType(letter);
  $("current-letter").textContent = letter.forms?.[type]?.display_char || letter.canonical_char;
  const forms = Object.entries(letter.forms || {}).sort(([, a], [, b]) => a.sort_order - b.sort_order);
}

function nextLessonTarget({ inText = false, includeCurrent = false } = {}) {
  const current = currentLetter();
  const selected = selectedLessonFormType(current);
  if (state.skippedText !== state.currentText) {
    state.skippedText = state.currentText;
    state.skippedForms = new Set();
  }
  if (state.lesson?.absent) state.skippedForms.add(lessonProgressKey(current, selected));
  const available = (letter, form) => !isLessonComplete(letter, form) && !state.skippedForms.has(lessonProgressKey(letter, form));
  const candidates = [];
  state.letters.forEach((letter, index) => {
    lessonFormTypes(letter).forEach(formType => {
      if (!available(letter, formType) || (!includeCurrent && index === state.activeLetterIndex && formType === selected)) return;
      const formCount = Number(letter.forms?.[formType]?.count) || 0;
      const totalCount = Number(letter.total_count) || Object.values(letter.forms || {})
        .reduce((sum, form) => sum + (Number(form.count) || 0), 0);
      const frequency = (Number(letter.pct_of_corpus) || 0) * (totalCount ? formCount / totalCount : 0);
      candidates.push({ index, formType, frequency, rank: Number(letter.rank) || Number.MAX_SAFE_INTEGER,
        sortOrder: Number(letter.forms?.[formType]?.sort_order) || Number.MAX_SAFE_INTEGER });
    });
  });
  candidates.sort((a, b) => b.frequency - a.frequency || a.rank - b.rank || a.sortOrder - b.sortOrder || a.index - b.index);
  const target = candidates.find(({ index, formType }) => !inText || textContainsForm(state.letters[index], formType));
  return target ? { index: target.index, formType: target.formType } : null;
}

function availableUnlockedWords() {
  return state.newlyUnlockedWords.filter(word => !isWordLearned(word));
}

async function continueAfterLesson() {
  if (state.unlockLoading) {
    const current = state.lesson;
    const button = $("lesson-app").querySelector("[data-continue-after-report]");
    if (button) {
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
    }
    await state.unlockLoading;
    if (state.lesson !== current) return;
  }
  if (availableUnlockedWords().length) {
    state.unlockedWordsVisible = 50;
    renderUnlockedWords();
    return;
  }
  continueToNextLetter();
}

function continueToNextLetter({ start = true } = {}) {
  const target = nextLessonTarget({ inText: true });
  clearLessonUi();
  state.focusMode = "letter";
  state.activeWord = null;
  state.activeOccurrence = 0;
  if (target) {
    state.activeLetterIndex = target.index;
    state.activeForm = target.formType;
    if (state.language.language_key === "greek") state.readerCase = target.formType;
    if (start) {
      startLesson(target.index, { skipIntroduction: true });
      return;
    }
  }
  saveReader();
  showReader();
}

function renderUnlockedWords() {
  const words = availableUnlockedWords().sort((a, b) => a.rank - b.rank);
  const visible = words.slice(0, state.unlockedWordsVisible);
  const coverage = words.reduce((sum, word) => sum + Number(word.pct_of_corpus || 0), 0);
  $("lesson-instruction-row").hidden = true;
  $("lesson-progress-dock").hidden = true;
  $("lesson-app").innerHTML = `<section class="lesson-report-card unlocked-words-card">
    <h2>You can now read ${words.length.toLocaleString()} new ${words.length === 1 ? "word" : "words"}.</h2>
    <p>${words.length === 1 ? "It comprises" : "They comprise"} <strong>${formatPct(coverage)}%</strong> of the ${escapeHtml(state.corpus.name)}.</p>
    ${words.length > visible.length ? `<p>Showing the ${visible.length.toLocaleString()} most frequent.</p>` : ""}
    <div class="unlocked-word-list">${visible.map(word => `<div class="unlocked-word-row">
      <div><div class="record-word-heading"><b dir="${escapeHtml(state.language.direction)}">${escapeHtml(word.display_word)}</b>
      ${word.display_transliteration ? `<small>(${escapeHtml(word.display_transliteration)})</small>` : ""}</div>
      <span>${countNoun(word.total_count, "occurrence")} · ${formatPct(word.pct_of_corpus)}%</span></div>
      <button class="unlocked-word-learn" type="button" data-start-word="${word.word_id}">${isWordLearned(word) ? "Review" : "Learn"}</button>
    </div>`).join("")}</div>
    ${visible.length < words.length ? '<button class="lesson-primary-button secondary" type="button" data-show-more-words>Show more</button>' : ""}
    <button class="lesson-primary-button" type="button" data-next-letter>Next letter</button>
  </section>`;
  $("lesson-overlay").hidden = false;
}

async function startWordLesson(wordId) {
  const word = state.words.find(item => Number(item.word_id) === Number(wordId));
  if (!word) return;
  focusWord(word);
  const lesson = { wordMode: true, word, stage: "word-intro", findRound: 0, verses: [], busy: false, loadingExample: true };
  state.lesson = lesson;
  updateBreadcrumb("read");
  renderWordLevelLesson();
  try {
    const localExample = !state.currentText?.textId ? selectedTextWordExample(word) : null;
    const textParam = state.currentText?.textId ? `&text_id=${encodeURIComponent(state.currentText.textId)}` : "";
    lesson.verses = localExample ? [localExample] : state.currentText?.textId
      ? await fetchJSON(`/api/verses?word_id=${word.word_id}${textParam}&limit=10`) : [];
    if (!lesson.verses.length) {
      lesson.externalVerse = true;
      lesson.verses = await fetchJSON(`/api/verses?word_id=${word.word_id}&limit=10`);
    }
  } catch { lesson.verses = []; }
  lesson.loadingExample = false;
  if (state.lesson === lesson) $("lesson-app").querySelector("[data-word-next]")?.removeAttribute("disabled");
}

function selectedTextWordExample(word) {
  const content = state.currentText?.text || "";
  const matches = extractWords(content).filter(token => wordMatchesTarget(token.text, word));
  if (!matches.length) return null;
  return {
    content,
    verse_number: "",
    chapter_number: state.currentText?.chapterNumber || "",
    book_title: state.currentText?.bookTitle || state.currentText?.title || "Selected text",
    book_native_title: state.currentText?.title || "Selected text",
    occurrence_count: matches.length,
    english_translation: null,
  };
}

function renderWordLevelLesson() {
  const lesson = state.lesson;
  if (!lesson?.wordMode) return;
  resetLessonScroll();
  document.body.classList.add("lesson-active");
  document.documentElement.style.setProperty("--lesson-top", `${document.querySelector(".top-chrome").offsetHeight}px`);
  $("word-translation").hidden = true;
  $("start-lesson").disabled = true;
  const { word, family } = lesson;
  $("reader-toolbar").hidden = Boolean(family);
  if (word) {
    $("letter-rank").textContent = word.rank;
    $("letter-rank-total").textContent = `/ ${distinctWordCount()}`;
    $("current-letter").textContent = word.display_word;
    $("letter-cumulative").textContent = formatPct(wordCoverageIncluding(word));
  }
  renderStudyProgress(family ? "Base word" : "Word", ["word-intro", "word-find", "word-gloss", "word-report"].indexOf(lesson.stage), lesson.findRound, 3);
  if (lesson.stage === "word-intro") {
    $("lesson-instruction-row").hidden = true;
    $("lesson-app").innerHTML = `<section class="lesson-intro-card ${family ? "root-lesson-intro base-word-intro" : "word-intro-card"}"><p class="lesson-card-level">${family ? "BASE WORD" : "WORD"}</p>
      ${family ? baseWordLessonIntro(family) : `${wordDetailMarkup(word)}
      <button type="button" class="inline-lemma-link" data-word-info="${escapeHtml(word.display_word)}" data-word-id="${word.word_id}">Word info</button>`}
      <button class="lesson-primary-button" type="button" data-word-next ${lesson.loadingExample ? "disabled" : ""}>FIND IT</button></section>`;
  } else if (lesson.stage === "word-find") renderWordFindRound();
  else if (lesson.stage === "word-gloss") renderWordGlossRound();
  else if (family) renderBaseWordLessonReport(lesson);
  else renderWordLevelReport();
  $("lesson-overlay").hidden = lesson.stage === "word-find" && Boolean(lesson.verses.length);
  $("lesson-overlay").scrollTop = 0;
  if (family && lesson.stage === "word-intro") $("lesson-app").querySelector("h2").focus();
}

function renderStudyProgress(name, activeIndex, findRound, findRounds, meaningLabel = "Meaning") {
  $("lesson-progress-dock").hidden = false;
  const track = $("lesson-progress-track");
  track.setAttribute("aria-label", `${name} lesson sections`);
  track.innerHTML = ["Intro", "Find it", meaningLabel, "Done"].map((label, index) => {
    const complete = index < activeIndex;
    const roundSegments = index === 1 ? findRounds : 1;
    const doneRounds = index === 1 ? (complete ? findRounds : findRound) : Number(complete);
    const counter = index === 1 ? ` ${Math.min(findRound + 1, findRounds)}/${findRounds}` : "";
    const segments = Array.from({ length: roundSegments }, (_, segment) =>
      `<b class="${segment < doneRounds ? "done" : index === activeIndex && segment === doneRounds ? "active" : ""}"></b>`).join("");
    return `<span class="lesson-step${complete ? " reached" : ""}" ${index === activeIndex ? 'aria-current="step"' : ""}><i aria-hidden="true"></i><small>${label}${counter}</small></span>${index < 3 ? `<span class="lesson-segments" aria-hidden="true">${segments}</span>` : ""}`;
  }).join("");
}

function renderWordFindRound() {
  const lesson = state.lesson, { word, family } = lesson;
  lesson.findSelections = new Set();
  const verse = lesson.verses[lesson.findRound % Math.max(1, lesson.verses.length)];
  $("lesson-instruction-row").hidden = false;
  showLessonInstruction(family ? `Tap every form of ${family.label} in the highlighted text.`
    : `Which highlighted ${Number(verse?.occurrence_count || 1) === 1 ? "word is" : "words are"} ${word.display_word}?`);
  if (!family) showLessonWordInfo(lesson.lastInfoWord || word.display_word);
  if (!verse) {
    $("lesson-app").innerHTML = `<section class="lesson-intro-card"><p>No verse example is available yet.</p><button data-word-next class="lesson-primary-button">Continue</button></section>`;
    return;
  }
  renderStudyVerse(verse, family ? lesson.familyMatches : token => wordMatchesTarget(token, word), {
    useSelectedText: family ? verse.text_id === state.currentText?.textId : !lesson.externalVerse,
    note: lesson.externalVerse ? "This word is not in your selected text. Here is an example from elsewhere in the corpus." : "",
  });
}

function renderStudyVerse(verse, matches, { useSelectedText = false, note = "" } = {}) {
  const selectedText = state.currentText?.text || "";
  const verseStart = selectedText.indexOf(verse.content);
  const inSelectedText = useSelectedText && verseStart >= 0;
  const text = inSelectedText ? selectedText : verse.content;
  const start = inSelectedText ? verseStart : 0;
  const end = start + verse.content.length;
  const tokens = extractWords(text);
  const fragment = document.createDocumentFragment();
  if (note) {
    const element = document.createElement("p");
    element.className = "fallback-verse-note";
    element.textContent = note;
    fragment.appendChild(element);
  }
  if (!inSelectedText) {
    const reference = document.createElement("p");
    reference.className = "verse-reference";
    reference.textContent = `${verse.book_native_title || verse.book_title || ""} ${verse.chapter_number || ""}:${verse.verse_number || ""}`;
    fragment.appendChild(reference);
  }
  let cursor = 0;
  for (const [index, token] of tokens.entries()) {
    if (token.index < start || token.index >= end) continue;
    appendLessonContext(fragment, text.slice(cursor, token.index));
    const button = document.createElement("button");
    button.type = "button";
    button.className = "passage-choice phrase-word";
    button.dataset.targetWord = "";
    button.dataset.correct = String(matches(token.text));
    button.dataset.token = String(index);
    button.textContent = token.text;
    fragment.appendChild(button);
    cursor = token.index + token.text.length;
  }
  appendLessonContext(fragment, text.slice(cursor));
  $("passage-text").replaceChildren(fragment);
  applyScriptAttributes($("passage-text"));
  $("lesson-app").replaceChildren();
  $("word-translation").innerHTML = verse.english_translation
    ? `<div class="verse-translation"><strong>${escapeHtml((verse.book_title || "").toUpperCase())} ${verse.chapter_number || ""}:${escapeHtml(verse.verse_number || "")}</strong><p>${escapeHtml(verse.english_translation)}</p><small>${escapeHtml(verse.translation_source || "")}</small></div>`
    : '<p class="translation-unavailable">English translation unavailable.</p>';
  $("word-translation").hidden = false;
  scrollLessonChoiceIntoView();
}

function answerTargetWord(button) {
  const lesson = state.lesson;
  if (lesson?.stage === "root-find") { answerRootVerseWord(button); return; }
  if (!lesson?.wordMode || lesson.busy) return;
  lesson.lastInfoWord = button.textContent;
  if (!lesson.family) showLessonWordInfo(lesson.lastInfoWord);
  if (button.dataset.correct !== "true") { button.classList.add("incorrect"); playAnswerSound(false); registerWrongAttempt("word-find"); return; }
  button.classList.add("correct"); button.disabled = true; playAnswerSound(true);
  lesson.findSelections.add(button.dataset.token);
  const required = $("passage-text").querySelectorAll('[data-target-word][data-correct="true"]').length;
  if (lesson.findSelections.size < required) return;
  lesson.busy = true;
  setTimeout(() => {
    if (state.lesson !== lesson) return;
    lesson.busy = false;
    lesson.findRound += 1;
    if (lesson.findRound >= 3) lesson.stage = "word-gloss";
    renderWordLevelLesson();
  }, 600);
}

function toggleVerseTranslation(button) {
  const translation = button.nextElementSibling;
  if (!translation?.classList.contains("verse-translation")) return;
  translation.hidden = !translation.hidden;
  button.setAttribute("aria-expanded", String(!translation.hidden));
  button.textContent = translation.hidden ? "Show English translation" : "Hide English translation";
}

function renderWordGlossRound() {
  const { word, family } = state.lesson;
  const answer = family ? { gloss: family.gloss, display_word: family.label } : word;
  const seen = new Set([String(answer.gloss || "").toLocaleLowerCase()]);
  const candidates = state.words.filter(item => item.gloss && (family
    ? Number(item.lemma_id) !== family.id
    : item.word_id !== word.word_id && item.strong_number !== word.strong_number))
    .sort((a, b) => Math.abs(b.rank - (word?.rank || 1)) - Math.abs(a.rank - (word?.rank || 1)));
  const distractors = candidates.filter(item => {
    const gloss = String(item.gloss).toLocaleLowerCase();
    if (seen.has(gloss)) return false;
    seen.add(gloss);
    return true;
  }).slice(0, 3);
  if (!answer.gloss || distractors.length < 3) {
    $("lesson-instruction-row").hidden = true;
    $("lesson-app").innerHTML = `<section class="lesson-intro-card"><h2>Meaning</h2><p>A reviewed gloss has not been added for this word yet.</p><button data-word-next class="lesson-primary-button">Continue</button></section>`;
    return;
  }
  showLessonInstruction(`What’s a possible translation of ${answer.display_word}?`);
  const options = shuffleChoices([answer, ...distractors]);
  $("lesson-app").innerHTML = `<section class="gloss-options">${options.map(item => `<button type="button" data-gloss-choice data-correct="${item === answer}">${escapeHtml(item.gloss)}</button>`).join("")}</section>`;
  if (word) showLessonWordInfo(word.display_word, word.word_id);
}

function answerGlossChoice(button) {
  if (button.dataset.correct !== "true") { button.classList.add("incorrect"); playAnswerSound(false); registerWrongAttempt("word-gloss"); return; }
  playAnswerSound(true); state.lesson.stage = "word-report"; renderWordLevelLesson();
}

function showLessonWordInfo(text, wordId) {
  const container = $("lesson-instruction-row").querySelector(".lesson-instruction-main");
  if (!container) return;
  const button = container.querySelector("[data-word-info]") || document.createElement("button");
  button.type = "button";
  button.className = "show-me-button";
  button.textContent = "Word info";
  button.dataset.wordInfo = text;
  button.dataset.wordId = wordId || "";
  if (!button.isConnected) container.appendChild(button);
}

function registerWrongAttempt(stage) {
  if (!state.lesson) return;
  state.lesson.wrongAttempts ||= {};
  state.lesson.wrongAttempts[stage] = (state.lesson.wrongAttempts[stage] || 0) + 1;
  if (state.lesson.wrongAttempts[stage] < 3 || $("lesson-instruction-row").querySelector("[data-show-me]")) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "show-me-button";
  button.dataset.showMe = "";
  button.textContent = "Show me";
  button.setAttribute("aria-label", "Show the correct answer");
  button.setAttribute("aria-pressed", "false");
  $("lesson-instruction-row").querySelector(".lesson-instruction-main")?.appendChild(button);
}

function advanceWordLesson() {
  if (state.lesson.stage === "word-intro") state.lesson.stage = "word-find";
  else if (state.lesson.stage === "word-find") state.lesson.stage = "word-gloss";
  else if (state.lesson.stage === "word-gloss") state.lesson.stage = "word-report";
  renderWordLevelLesson();
}

function renderWordLevelReport() {
  const word = state.lesson.word;
  if (!state.lesson.completionRecorded) {
    state.lesson.completionRecorded = true;
    state.learnedWords.add(wordProgressKey(word));
    state.wordLessonsSinceLetter += 1;
    saveWordProgress(state.language.language_key);
    if (state.account?.authenticated) {
      apiJSON("/api/word-progress", { method: "POST", body: {
        language_key: state.language.language_key,
        corpus_key: state.corpus.corpus_key,
        normalized_word: word.normalized_word,
      }}).catch(error => console.warn("Word progress could not be saved", error));
    }
  }
  $("lesson-instruction-row").hidden = true;
  $("lesson-progress-dock").hidden = true;
  $("lesson-app").innerHTML = `<section class="lesson-report-card word-report-card"><h2>Congratulations!</h2><span class="celebration-mark" aria-hidden="true">★</span>${levelProgressMarkup("lesson-level-progress")}
    <button type="button" class="inline-lemma-link" data-word-info="${escapeHtml(word.display_word)}" data-word-id="${word.word_id}">Word info</button>
    <button class="lesson-primary-button" type="button" data-continue-after-report aria-label="Next"><span aria-hidden="true">→</span></button></section>`;
  renderLessonLevelProgress();
  if (!state.lesson.celebrated) {
    state.lesson.celebrated = true;
    playTones([523.25, 659.25, 783.99, 1046.5], 0.14);
    showLessonConfetti();
  }
}

function returnToWordInText() {
  const word = state.lesson?.word;
  clearLessonUi();
  if (word) {
    state.focusMode = "word";
    state.activeWord = word;
  }
  showReader();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function nextUnlearnedLetterIndex() {
  const { counts } = countLetters(state.currentText?.text || "");
  for (let index = state.activeLetterIndex + 1; index < state.letters.length; index += 1) {
    const letter = state.letters[index];
    if (!isLessonComplete(letter, selectedLessonFormType(letter)) && (counts.get(letter.canonical_char) || 0)) return index;
  }
  for (let index = 0; index <= state.activeLetterIndex; index += 1) {
    const letter = state.letters[index];
    if (!isLessonComplete(letter, selectedLessonFormType(letter)) && (counts.get(letter.canonical_char) || 0)) return index;
  }
  return -1;
}

function textContainsForm(current, formType) {
  return wordContainsForm(state.currentText?.text || "", current, formType);
}

function wordContainsLetter(word, current) {
  return Array.from(word).some((character) => canonicalCharacter(character) === current.canonical_char);
}

function wordContainsForm(word, current, formType) {
  // Lowercase Greek lessons normalize casing so standard and final Sigma are
  // judged as displayed. Uppercase lessons prefer genuine capitals.
  const displayed = state.language?.language_key === "greek"
    ? (formType === "uppercase" ? word : word.toLocaleLowerCase("el-GR"))
    : word;
  const characters = Array.from(displayed);
  return characters.some((character, index) => canonicalCharacter(character) === current.canonical_char
    && formTypeForCharacter(characters, index, current) === formType);
}

function contextualForm(characters, index) {
  const current = state.letterByChar.get(canonicalCharacter(characters[index]));
  if (!current) return "isolated";
  const adjacent = (direction) => {
    for (let cursor = index + direction; cursor >= 0 && cursor < characters.length; cursor += direction) {
      if (/^\p{Mark}$/u.test(characters[cursor])) continue;
      return state.letterByChar.get(canonicalCharacter(characters[cursor])) || null;
    }
    return null;
  };
  const previous = adjacent(-1);
  const next = adjacent(1);
  const joinsPrevious = Boolean(previous?.joins_to_next && current.joins_to_previous);
  const joinsNext = Boolean(current.joins_to_next && next?.joins_to_previous);
  if (joinsPrevious && joinsNext) return "medial";
  if (joinsPrevious) return "final";
  if (joinsNext) return "initial";
  return "isolated";
}

function countLetters(text) {
  const counts = new Map();
  let total = 0;
  Array.from(text).forEach((character) => {
    const canonical = canonicalCharacter(character);
    if (!canonical) return;
    counts.set(canonical, (counts.get(canonical) || 0) + 1);
    total += 1;
  });
  return { counts, total };
}

function baseCharacter(character) {
  return Array.from(String(character || "").normalize("NFD"))
    .find((item) => !/^\p{Mark}$/u.test(item)) || "";
}

function canonicalCharacter(character) {
  if (state.language?.language_key === "arabic") {
    for (const normalized of Array.from(String(character || "").normalize("NFKC"))) {
      if (/^\p{Mark}$/u.test(normalized)) continue;
      const canonical = ALEF_VARIANTS.has(normalized)
        ? "ا"
        : (ARABIC_ALIASES[normalized] || normalized);
      if (state.letterByChar.has(canonical)) return canonical;
    }
    return null;
  }
  let base = baseCharacter(character);
  if (!base) return null;
  return state.canonicalByChar.get(base)
    || state.canonicalByChar.get(base.toLocaleLowerCase(state.language?.locale || undefined))
    || null;
}

function corpusCreditMarkup() {
  const description = state.corpus?.description;
  const credit = description || `Corpus source: ${state.corpus?.name || state.language?.name || "selected corpus"}.`;
  return `<p class="corpus-source-note"><span aria-hidden="true">*</span> ${escapeHtml(credit)}</p>`;
}

function wordDetailMarkup(word, compact = false) {
  const language = state.language;
  const scriptAttrs = `dir="${escapeHtml(language.direction)}" lang="${escapeHtml(language.iso_code)}"`;
  const frequency = `<div class="lesson-facts"><p class="lesson-stat"><span class="lesson-stat-label">Rank by frequency</span><strong>${Number(word.rank).toLocaleString()}/${distinctWordCount().toLocaleString()}</strong></p>
      <p class="lesson-stat"><span class="lesson-stat-label">In the ${escapeHtml(state.corpus.name)} <sup>*</sup></span><strong>${formatPct(word.pct_of_corpus)}%</strong></p></div>
    <p>It occurs ${countNoun(word.total_count, "time")} in ${countNoun(word.verse_count, "verse")} in ${countNoun(word.chapter_count, "chapter")} in ${countNoun(word.book_count, "book")}.</p>`;
  return `<div class="lesson-glyph word-with-audio" ${scriptAttrs}><span>${escapeHtml(word.display_word)}</span>
      ${word.display_transliteration ? `<small class="word-detail-pronunciation" lang="en">(${escapeHtml(word.display_transliteration)})</small>` : ""}
      <button class="lesson-audio-button" type="button" data-word-speech="${escapeHtml(word.display_word)}" aria-label="Hear ${escapeHtml(word.display_word)}" title="Hear this word">${audioPlayIcon()}</button></div>
    <p class="word-audio-source">Word pronunciation uses your device’s ${escapeHtml(language.name)} voice.</p>
    ${compact ? "" : frequency}
    ${word.gloss ? `<p class="word-gloss"><span class="lesson-stat-label">Meaning</span><strong>${escapeHtml(word.gloss)}</strong></p>` : ""}
    ${word.lemma ? `<div class="word-lemma-detail"><span class="lesson-stat-label">Base word</span><button class="inline-lemma-link" type="button" data-open-word-lemma="${word.lemma_id}"><strong ${scriptAttrs}>${escapeHtml(word.lemma)}</strong>${word.lemma_transliteration ? ` (${escapeHtml(word.lemma_transliteration)})` : ""}</button></div>` : ""}
    ${state.corpus?.corpus_key === HEBREW_ROOT_CORPUS ? '<div data-word-detail-root></div>' : ""}
    ${compact ? `<details class="word-extra"><summary>Where it appears</summary>${frequency}${corpusCreditMarkup()}</details>` : corpusCreditMarkup()}`;
}

async function morphologyFor(language, field, value) {
  if (!["hebrew", "greek"].includes(language.language_key)) return {};
  const query = new URLSearchParams({ language: language.language_key, [field]: value });
  try { return await fetchJSON(`/api/morphology?${query}`); } catch { return {}; }
}

async function openWordInformation(text, trigger, wordId = 0) {
  const { language, corpus } = state;
  const normalized = normalizeWordForMatch(text);
  if (!language || !corpus || !normalized) return;
  state.infoReturnFocus = trigger;
  $("info-heading").textContent = "WORD INFORMATION";
  $("info-content").innerHTML = `<div class="word-with-audio word-information-heading">
    <button type="button" class="lesson-audio-button" data-word-speech="${escapeHtml(text)}" aria-label="Hear ${escapeHtml(text)}">${audioPlayIcon()}</button>
    <bdi lang="${escapeHtml(language.iso_code)}" dir="${escapeHtml(language.direction)}"><strong>${escapeHtml(text)}</strong></bdi>
  </div><div class="word-information-details"></div>`;
  const details = $("info-content").querySelector(".word-information-details");
  $("info-modal").hidden = false;
  $("info-close").focus();
  const cached = wordId ? state.words.find(item => Number(item.word_id) === wordId) : null;
  const query = new URLSearchParams({ corpus_id: corpus.corpus_id, word: text, limit: 1 });
  const [morphology, result, rootIndex] = await Promise.all([
    morphologyFor(language, "word", text),
    cached ? { words: [cached] } : fetchJSON(`/api/words?${query}`).catch(() => ({})),
    hebrewRootsFor(corpus),
  ]);
  if (!details.isConnected || $("info-modal").hidden || state.language !== language || state.corpus !== corpus) return;
  const word = result.words?.[0];
  const labels = morphology[normalized] || [];
  if (word?.display_transliteration) {
    details.previousElementSibling.insertAdjacentHTML("beforeend", `<small dir="ltr">(${escapeHtml(word.display_transliteration)})</small>`);
  }
  details.innerHTML = `${word?.gloss ? `<p><strong>Meaning:</strong> ${escapeHtml(word.gloss)}</p>` : ""}
    ${wordRootMarkup(rootIndex, normalized)}
    ${word?.lemma_id && word.lemma ? `<p><strong>Base word:</strong> <button type="button" class="inline-lemma-link" data-open-word-lemma="${word.lemma_id}" dir="${escapeHtml(language.direction)}">${escapeHtml(word.lemma)}</button></p>` : ""}
    ${labels.length ? `<details class="word-extra"><summary>How the word is used</summary><ul>${labels.map(label => `<li>${escapeHtml(label)}</li>`).join("")}</ul></details>` : ""}
    ${!word?.gloss && !labels.length && !word?.lemma_id ? "<p>No dictionary details are available for this word yet.</p>" : ""}`;
}

function openInfo(kind) {
  const current = currentLetter();
  const word = state.focusMode === "word" ? state.activeWord : null;
  if ((!current && !word) || !state.corpus) return;
  if (state.coach) finishGuide();
  const corpus = state.corpus;
  if (word && kind === "letter") kind = "word";
  const headings = { letter: "LETTER", word: "WORD", text: "IN THIS TEXT", rank: "RANK INFORMATION", coverage: "COVERAGE INFORMATION" };
  $("info-heading").textContent = headings[kind] || "INFORMATION";
  const corpusSize = Number(corpus.book_count)
    ? `${countNoun(corpus.book_count, "book")} and ${countNoun(corpus.chapter_count, "chapter")}`
    : countNoun(corpus.article_count, "article");
  const corpusContext = `<p class="corpus-source-note"><em>The ${escapeHtml(corpus.name)} is ${escapeHtml(lowercaseFirst(corpus.description))}</em></p>`;
  const scriptAttrs = `dir="${escapeHtml(state.language.direction)}" lang="${escapeHtml(state.language.iso_code)}"`;

  if (kind === "word") {
    $("info-content").innerHTML = `<div class="word-detail-content">${wordDetailMarkup(word, true)}</div>`;
    const rootDetail = $("info-content").querySelector("[data-word-detail-root]");
    if (rootDetail) {
      const normalized = normalizeWordForMatch(word.normalized_word || word.display_word);
      void hebrewRootsFor(corpus).then(index => {
        if (rootDetail.isConnected && !$("info-modal").hidden && state.corpus === corpus) {
          rootDetail.innerHTML = wordRootMarkup(index, normalized);
        }
      });
    }
  } else if (kind === "letter") {
    $("info-content").innerHTML = letterDetailMarkup(current, selectedLessonFormType(current), "modal");
  } else if (kind === "rank") {
    if (word) {
      $("info-content").innerHTML = `<p>Of the ${countNoun(distinctWordCount(), "distinct word", "distinct words")} in the ${escapeHtml(corpus.name)}, <strong ${scriptAttrs}>${escapeHtml(word.display_word)}</strong> is ranked ${word.rank} by frequency.</p>${corpusContext}`;
    } else {
    $("info-content").innerHTML = `
      <p>The letter <strong>${escapeHtml(current.name)}</strong> is ranked ${current.rank}/${state.letters.length}
      by frequency in the ${escapeHtml(corpus.name)} corpus.</p>${corpusContext}
      <p>It contains ${Number(corpus.total_letter_occurrences).toLocaleString()} letters, of which
      ${Number(current.total_count).toLocaleString()} ${Number(current.total_count) === 1 ? "is" : "are"} <strong>${escapeHtml(current.name)}</strong>.</p>`;
    }
  } else if (kind === "coverage") {
    $("info-content").innerHTML = word
      ? `<p><strong ${scriptAttrs}>${escapeHtml(word.display_word)}</strong> comprises ${formatPct(word.pct_of_corpus)}% of the ${escapeHtml(corpus.name)}. Including this word, your coverage is ${formatPct(wordCoverageIncluding(word))}% at the word level.</p>${corpusContext}`
      : `<p>The letters ranked 1 to ${current.rank} unlock ${formatPct(current.cumulative_pct)}% of the ${escapeHtml(corpus.name)} corpus at the letter level.</p>`;
  }
  state.infoReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  $("info-modal").hidden = false;
  $("info-close").focus();
}

function closeInfo() {
  const wasOpen = !$("info-modal").hidden;
  stopAudio();
  $("info-modal").hidden = true;
  if (wasOpen) state.infoReturnFocus?.focus();
  state.infoReturnFocus = null;
}

function modalAudioButton(path, label) {
  if (!path) return "";
  return `<button class="modal-audio-button" type="button" data-modal-audio="${escapeHtml(path)}"
    aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">${audioPlayIcon()}</button>`;
}

function exampleAudioPath(letter) {
  return letter.example_audio_path || "";
}

function audioRecordingNote(letter) {
  const missing = letter.example && !exampleAudioPath(letter)
    ? "Example recording not available yet. " : "";
  return `<p class="audio-recording-note">${missing}<a href="audio-sources.html#letter-${Number(letter.letter_id)}" target="_blank" rel="noopener">Human recordings & sources</a></p>`;
}

function playAudio(path, button) {
  if (!path) return;
  const letter = state.chartLetterIndex == null ? currentLetter() : state.letters[state.chartLetterIndex];
  trackActivity("audio_played", { audio_kind: path === letter?.name_audio_path ? "name" : path === exampleAudioPath(letter || {}) ? "example" : "other" }, letter);
  stopAudio();
  const audio = new Audio(path);
  state.audio = audio;
  button?.classList.add("is-playing");
  const clear = () => {
    button?.classList.remove("is-playing");
    if (state.audio === audio) state.audio = null;
  };
  audio.addEventListener("ended", clear, { once: true });
  const failed = () => {
    if (state.audio !== audio) return;
    clear();
    if (button) {
      button.title = "Recording could not play. Try again.";
      button.setAttribute("aria-label", button.title);
    }
  };
  audio.addEventListener("error", failed, { once: true });
  audio.play().catch(failed);
}

function speakWord(word, button) {
  if (!word || !("speechSynthesis" in window)) return;
  stopAudio();
  const utterance = new SpeechSynthesisUtterance(word);
  const requestedLocale = state.language?.locale || ({ arabic: "ar", greek: "el", hebrew: "he" })[state.language?.language_key] || "";
  utterance.lang = requestedLocale;
  const voices = window.speechSynthesis.getVoices();
  utterance.voice = voices.find(voice => voice.lang.toLocaleLowerCase() === requestedLocale.toLocaleLowerCase())
    || voices.find(voice => voice.lang.toLocaleLowerCase().startsWith(requestedLocale.split("-")[0].toLocaleLowerCase()))
    || null;
  button?.classList.add("is-playing");
  const clear = () => button?.classList.remove("is-playing");
  utterance.addEventListener("end", clear, { once: true });
  utterance.addEventListener("error", clear, { once: true });
  trackActivity("audio_played", { audio_kind: "word" });
  window.speechSynthesis.resume();
  window.speechSynthesis.speak(utterance);
}

function stopAudio() {
  if (state.audio) {
    state.audio.pause();
    state.audio = null;
  }
  window.speechSynthesis?.cancel();
  document.querySelectorAll(".modal-audio-button.is-playing, .lesson-audio-button.is-playing").forEach((button) => button.classList.remove("is-playing"));
}

function countNoun(value, singular, plural = `${singular}s`) {
  const count = Number(value || 0);
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`;
}

function currentLetter() {
  return state.letters[state.activeLetterIndex];
}

function applyScriptAttributes(element) {
  element.dir = state.language.direction;
  element.lang = state.language.iso_code;
}

function showMessage(id, message) {
  $(id).textContent = message;
  $(id).hidden = false;
}

function hideMessage(id) {
  $(id).hidden = true;
}

function readerStorageKey() {
  const userId = state.account?.authenticated ? state.account.user?.user_id : null;
  return userId ? `learnScriptReader:${userId}` : null;
}

function saveReader() {
  try {
    const value = JSON.stringify({
      version: READER_VERSION,
      ownerId: state.account?.user?.user_id || null,
      currentText: state.currentText,
      activeLetterIndex: state.activeLetterIndex,
      activeForm: state.activeForm,
    });
    sessionStorage.setItem("learnScriptReader", value);
    const persistentKey = readerStorageKey();
    if (persistentKey) localStorage.setItem(persistentKey, value);
  } catch {}
}

function lessonProgressKey(letter, formType = primaryLessonFormType(letter)) {
  const letterKey = String(letter?.letter_key ?? letter?.letter_id ?? letter?.canonical_char ?? "");
  return letterKey && formType ? `${letterKey}:${formType}` : "";
}

function isLessonComplete(letter = currentLetter(), formType = selectedLessonFormType(letter)) {
  return state.completedLessons.has(lessonProgressKey(letter, formType));
}

function isAnyLessonComplete(letter = currentLetter()) {
  return lessonFormTypes(letter).some((formType) => isLessonComplete(letter, formType));
}

function readLessonProgress() {
  try {
    const parsed = JSON.parse(readCookie(LESSON_PROGRESS_COOKIE) || "null");
    if (parsed?.version === 1 && parsed.byLanguage) {
      // Old cookies were also written by signed-in users, so ownership is unknown.
      localStorage.setItem("learnScriptLegacyLessonProgressV1", JSON.stringify(parsed));
    }
    return parsed?.version === 2 && parsed.owner === "guest" && parsed.byLanguage
      ? parsed : { version: 2, owner: "guest", byLanguage: {} };
  } catch {
    return { version: 2, owner: "guest", byLanguage: {} };
  }
}

function completedLessonsForLanguage(languageKey) {
  if (state.account?.authenticated) {
    try { return new Set(JSON.parse(localStorage.getItem(`learnScriptLettersV2:${state.account.user.user_id}:${languageKey}`) || "[]").map(String)); }
    catch { return new Set(); }
  }
  const stored = readLessonProgress().byLanguage[languageKey];
  return new Set(Array.isArray(stored) ? stored.map(String) : []);
}

function wordProgressStorageKey(languageKey, owner = state.account?.authenticated ? state.account.user.user_id : "guest") {
  return `learnScriptWordsV3:${owner}:${languageKey}`;
}

function storedWordProgress(languageKey, owner) {
  try { return new Set(JSON.parse(localStorage.getItem(wordProgressStorageKey(languageKey, owner)) || "[]").map(String)); }
  catch { return new Set(); }
}

function saveWordProgress(languageKey) {
  try { localStorage.setItem(wordProgressStorageKey(languageKey), JSON.stringify([...state.learnedWords])); } catch {}
}

async function importGuestWordProgress(account) {
  for (const language of state.languages) {
    if (state.account !== account) return;
    const owner = account.user.user_id, languageKey = language.language_key;
    const words = storedWordProgress(languageKey, owner);
    const guest = storedWordProgress(languageKey, "guest");
    if (!words.size && !guest.size) continue;
    guest.forEach(key => words.add(key));
    // Claim locally before network requests so retries stay bound to this account.
    try {
      localStorage.setItem(wordProgressStorageKey(languageKey, owner), JSON.stringify([...words]));
      localStorage.removeItem(wordProgressStorageKey(languageKey, "guest"));
    } catch { continue; }
    try {
      const remote = await apiJSON(`/api/word-progress?language=${encodeURIComponent(languageKey)}`);
      const known = new Set(remote.completed.map(row => `${row.corpus_key}:${row.normalized_word}`));
      for (const key of words) {
        if (state.account !== account) return;
        if (known.has(key)) continue;
        const separator = key.indexOf(":");
        if (separator < 1) continue;
        await apiJSON("/api/word-progress", { method: "POST", body: {
          language_key: languageKey, corpus_key: key.slice(0, separator), normalized_word: key.slice(separator + 1),
        }});
      }
    } catch (error) { console.warn("Guest word progress could not be saved", error); }
  }
}

function readLearningRecords(languageKey) {
  try {
    const records = JSON.parse(localStorage.getItem(`learnScriptRecordsV1:${languageKey}`) || "{}");
    return records && typeof records === "object" && !Array.isArray(records) ? records : {};
  } catch { return {}; }
}

function letterLessonReady(lesson = state.lesson) {
  return Boolean(lesson && !lesson.wordMode && !lesson.absent
    && ["intro", "isolated", "word", "phrase"].every(stage => lesson.completedStages?.has(stage))
    && lesson.rounds?.isolated >= 3 && lesson.rounds?.word >= 3);
}

function completeCurrentLesson() {
  const current = currentLetter();
  const languageKey = state.language?.language_key;
  const [formType] = activeLessonForm();
  const key = lessonProgressKey(current, formType);
  if (!current || !languageKey || !key || !letterLessonReady() || state.lesson.completionRecorded) return;
  state.lesson.completionRecorded = true;
  const wasComplete = state.completedLessons.has(key);
  trackActivity(wasComplete ? "review_completed" : "lesson_completed", { form: formType });
  const previous = state.learningRecords[key];
  const now = new Date().toISOString();
  state.learningRecords[key] = {
    unlocked_at: previous?.unlocked_at || (wasComplete ? null : now),
    last_reviewed_at: wasComplete ? now : null,
    review_count: (Number(previous?.review_count) || 0) + (wasComplete ? 1 : 0),
  };
  const knownBefore = knownCanonicalLetters();
  const completedBefore = new Set(state.completedLessons);
  state.completedLessons.add(key);
  const knownAfter = knownCanonicalLetters();
  if (languageKey === "hebrew" && !wasComplete) {
    if (state.corpus?.corpus_key === HEBREW_ROOT_CORPUS) {
      state.lesson.completedBefore = completedBefore;
      state.lesson.completedAfter = new Set(state.completedLessons);
    }
    state.unlockLoading = loadNewlyUnlockedHebrewWords(completedBefore);
  } else if (knownAfter.size !== knownBefore.size) {
    state.unlockLoading = loadNewlyUnlockedWords(knownBefore, knownAfter);
  }
  state.wordLessonsSinceLetter = 0;
  if (state.account?.authenticated) {
    try { localStorage.setItem(`learnScriptLettersV2:${state.account.user.user_id}:${languageKey}`, JSON.stringify([...state.completedLessons])); } catch {}
    const records = state.learningRecords;
    apiJSON("/api/progress", {
      method: "POST",
      body: { language_key: languageKey, letter_key: current.letter_key, form_type: formType },
    }).then(payload => {
      if (payload.record) records[key] = payload.record;
    }).catch((error) => console.warn("Account progress could not be saved", error));
  } else {
    const progress = readLessonProgress();
    progress.byLanguage[languageKey] = Array.from(state.completedLessons);
    writeCookie(LESSON_PROGRESS_COOKIE, JSON.stringify(progress));
    try { localStorage.setItem(`learnScriptRecordsV1:${languageKey}`, JSON.stringify(state.learningRecords)); } catch {}
  }
}

function knownCanonicalLetters(completed = state.completedLessons) {
  return new Set(state.letters.filter(letter => lessonFormTypes(letter)
    .some(form => completed.has(lessonProgressKey(letter, form)))).map(letter => letter.canonical_char));
}

function unlockedCorpusWords() {
  return state.words.filter(word => isWordUnlocked(word));
}

function isWordUnlocked(word, completed = state.completedLessons) {
  if (state.language?.language_key !== "hebrew") {
    const known = knownCanonicalLetters();
    return (word.letters || []).every(letter => known.has(letter));
  }
  const characters = Array.from(word.display_word || "");
  let letters = 0;
  for (let index = 0; index < characters.length; index++) {
    const canonical = canonicalCharacter(characters[index]);
    if (!canonical) continue;
    letters++;
    const letter = state.letterByChar.get(canonical);
    if (!completed.has(lessonProgressKey(letter, formTypeForCharacter(characters, index, letter)))) return false;
  }
  return letters > 0;
}

async function loadNewlyUnlockedHebrewWords(completedBefore) {
  const corpus = state.corpus;
  try {
    await loadAllWords();
    if (state.corpus !== corpus) return;
    const unlocked = new Map(availableUnlockedWords().map(word => [Number(word.word_id), word]));
    for (const word of state.words) {
      if (isWordUnlocked(word) && !isWordUnlocked(word, completedBefore) && !isWordLearned(word)) unlocked.set(Number(word.word_id), word);
    }
    state.newlyUnlockedWords = [...unlocked.values()];
  } catch (error) {
    console.warn("Unlocked words could not be loaded", error);
  } finally {
    if (state.corpus === corpus) state.unlockLoading = null;
  }
}

async function loadNewlyUnlockedWords(before, after) {
  const corpus = state.corpus;
  const load = letters => letters.size
    ? fetchJSON(`/api/words?corpus_id=${encodeURIComponent(corpus.corpus_id)}&known_letters=${encodeURIComponent([...letters].join(","))}&limit=100000`)
    : Promise.resolve({ words: [] });
  try {
    const [previous, current] = await Promise.all([load(before), load(after)]);
    if (state.corpus !== corpus) return;
    const previousIds = new Set(previous.words.map(word => Number(word.word_id)));
    const existing = new Map(state.words.map(word => [Number(word.word_id), word]));
    current.words.forEach(word => existing.set(Number(word.word_id), word));
    state.words = [...existing.values()];
    state.wordCorpus = current.corpus;
    const unlocked = new Map(availableUnlockedWords().map(word => [Number(word.word_id), word]));
    for (const word of current.words) {
      if (!previousIds.has(Number(word.word_id)) && !isWordLearned(word)) unlocked.set(Number(word.word_id), word);
    }
    state.newlyUnlockedWords = [...unlocked.values()];
  } catch (error) {
    console.warn("Unlocked words could not be loaded", error);
  } finally {
    if (state.corpus === corpus) state.unlockLoading = null;
  }
}

function distinctWordCount() {
  return Number(state.wordCorpus?.distinct_word_count || state.words.length);
}

function wordLevelCoverage() {
  return state.words.reduce((sum, word) => sum + (isWordLearned(word) ? Number(word.pct_of_corpus) : 0), 0);
}

function lemmaLevelCoverage() {
  const learnedLemmaIds = new Set(state.words.filter(isWordLearned).map(word => Number(word.lemma_id)).filter(Boolean));
  if (state.corpus?.corpus_key === HEBREW_ROOT_CORPUS) learnedBaseWords().forEach(id => learnedLemmaIds.add(id));
  if (!learnedLemmaIds.size) return 0;
  const total = state.words.reduce((sum, word) => learnedLemmaIds.has(Number(word.lemma_id)) ? sum + Number(word.pct_of_corpus || 0) : sum, 0);
  return Math.max(0, Math.min(100, total));
}

function wordCoverageIncluding(word) {
  return Math.min(100, wordLevelCoverage() + (isWordLearned(word) ? 0 : Number(word?.pct_of_corpus || 0)));
}

function wordProgressKey(word) {
  return `${state.corpus?.corpus_key || "corpus"}:${word?.normalized_word || ""}`;
}

function isWordLearned(word) {
  return state.learnedWords.has(wordProgressKey(word));
}

function completedLessonCoverage() {
  const total = state.letters.reduce((sum, letter) => {
    const covered = lessonFormTypes(letter).reduce((count, formType) =>
      count + (isLessonComplete(letter, formType) ? Number(letter.forms?.[formType]?.count || 0) : 0), 0);
    const share = Number(letter.total_count) ? Math.min(1, covered / Number(letter.total_count)) : 0;
    return sum + (Number(letter.pct_of_corpus) || 0) * share;
  }, 0);
  return Math.max(0, Math.min(100, total));
}

function lessonCoverageIncluding(letter, formType) {
  const alreadyComplete = isLessonComplete(letter, formType);
  const added = alreadyComplete ? 0 : Number(letter?.forms?.[formType]?.count || 0);
  const letterTotal = Number(letter?.total_count) || 0;
  const addedCoverage = letterTotal ? (Number(letter.pct_of_corpus) || 0) * added / letterTotal : 0;
  return Math.max(0, Math.min(100, completedLessonCoverage() + addedCoverage));
}

function readCookie(name) {
  const prefix = `${name}=`;
  const item = document.cookie.split("; ").find((cookie) => cookie.startsWith(prefix));
  if (!item) return "";
  try {
    return decodeURIComponent(item.slice(prefix.length));
  } catch {
    return "";
  }
}

function writeCookie(name, value) {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${COOKIE_MAX_AGE}; SameSite=Lax${secure}`;
}

function startFirstRunGuide(view) {
  if (readCookie(GUIDE_COOKIE)) return;
  const index = COACH_STEPS.findIndex((step) => step.view === view);
  state.coach = { step: Math.max(0, index), target: null, raised: null };
  renderGuide();
}

function restartGuide() {
  if (state.coach) finishGuide();
  if (state.lesson) returnToReader();
  if (!$("info-modal").hidden) closeInfo();
  if (!$("alphabet-modal").hidden) closeAlphabetChart();
  const view = document.body.dataset.view || "script";
  const index = COACH_STEPS.findIndex((step, stepIndex) => step.view === view && canVisitGuideStep(stepIndex));
  state.coach = { step: Math.max(0, index), target: null, raised: null };
  renderGuide();
}

function syncGuideToView(view) {
  if (!state.coach) return;
  const current = COACH_STEPS[state.coach.step];
  if (current?.view === view) {
    renderGuide();
    return;
  }
  const next = COACH_STEPS.findIndex((step, index) => index >= state.coach.step && step.view === view);
  if (next >= 0) {
    state.coach.step = next;
    renderGuide();
  } else if (current?.view !== view) {
    finishGuide();
  }
}

function advanceGuide() {
  if (!state.coach) return;
  if (COACH_STEPS[state.coach.step]?.last) {
    const hasIntro = Boolean(INTRODUCTIONS[state.language?.language_key]);
    finishGuide();
    if (hasIntro) startIntroduction();
    return;
  }
  state.coach.step += 1;
  renderGuide();
}

function canVisitGuideStep(index) {
  const step = COACH_STEPS[index];
  if (!step) return false;
  if (step.view === "script") return true;
  if (step.view === "text") return Boolean(state.language);
  return Boolean(state.currentText);
}

function visitGuideStep(index) {
  if (!state.coach || !canVisitGuideStep(index)) return;
  state.coach.step = index;
  const view = COACH_STEPS[index].view;
  if (view === "script") setView("script");
  else if (view === "text") setView("text");
  else showReader();
  renderGuide();
}

function clearGuideTarget() {
  const target = state.coach?.target;
  target?.classList.remove("coach-spotlight", "coach-positioned");
  state.coach?.raised?.classList.remove("coach-raised");
  if (state.coach) {
    state.coach.target = null;
    state.coach.raised = null;
  }
}

function renderGuide() {
  if (!state.coach) return;
  clearGuideTarget();
  const step = COACH_STEPS[state.coach.step];
  if (!step || document.body.dataset.view !== step.view) return;
  if (step.lessonStage && state.lesson?.stage !== step.lessonStage) return;
  const target = document.querySelector(step.target);
  if (!target) return;
  state.coach.target = target;
  target.classList.add("coach-spotlight");
  if (window.getComputedStyle(target).position === "static") target.classList.add("coach-positioned");
  const chrome = target.closest(".top-chrome, .site-footer");
  if (chrome) {
    chrome.classList.add("coach-raised");
    state.coach.raised = chrome;
  }
  $("coach-title").textContent = step.title;
  $("coach-dots").innerHTML = COACH_STEPS.map((_, index) => {
    const current = index === state.coach.step;
    const available = canVisitGuideStep(index);
    return `<button type="button" class="${index <= state.coach.step ? "active" : ""}" data-coach-step="${index}"
      aria-label="Go to Quick Start step ${index + 1}" aria-current="${current ? "step" : "false"}" ${available ? "" : "disabled"}></button>`;
  }).join("");
  $("coach-next").hidden = Boolean(step.waitForAction);
  $("coach-next").innerHTML = step.last ? 'Got it <span aria-hidden="true">✓</span>' : 'Next <span aria-hidden="true">→</span>';
  $("coach-overlay").hidden = false;
  $("coach-card").hidden = false;
  document.body.classList.add("coach-active");
  window.requestAnimationFrame(positionCoachCard);
}

function positionCoachCard() {
  if (!state.coach?.target || $("coach-card").hidden) return;
  const targetRect = state.coach.target.getBoundingClientRect();
  const card = $("coach-card");
  const gap = 16;
  const pageGap = 12;
  const cardRect = card.getBoundingClientRect();
  const below = window.innerHeight - targetRect.bottom >= cardRect.height + gap + pageGap;
  const above = targetRect.top >= cardRect.height + gap + pageGap;
  let top = below ? targetRect.bottom + gap : (above ? targetRect.top - cardRect.height - gap : pageGap);
  const left = Math.max(pageGap, Math.min(window.innerWidth - cardRect.width - pageGap,
    targetRect.left + (targetRect.width - cardRect.width) / 2));
  top = Math.max(pageGap, top);
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
}

function finishGuide() {
  if (!state.coach) return;
  clearGuideTarget();
  state.coach = null;
  $("coach-overlay").hidden = true;
  $("coach-card").hidden = true;
  document.body.classList.remove("coach-active");
  writeCookie(GUIDE_COOKIE, "complete");
}

function readerTextReference(text) {
  if (text?.savedTextId) return { text_kind: "saved", text_reference: String(text.savedTextId) };
  if (text?.sourceType === "book" && text.textId) return { text_kind: "book", text_reference: String(text.textId) };
  return { text_kind: null, text_reference: null };
}

function saveReaderPosition() {
  const ownerId = state.account?.user?.user_id;
  if (!ownerId || !state.currentText) return;
  const reference = readerTextReference(state.currentText);
  state.readerPositionWrite = Promise.resolve(state.readerPositionWrite).then(() => {
    if (state.account?.user?.user_id === ownerId) {
      return apiJSON("/api/reader-position", { method: "POST", body: reference });
    }
  }).catch(error => console.warn("Reader position could not be saved", error));
}

async function resumeAccountReader() {
  const local = readSavedReader(true);
  const remote = await apiJSON("/api/reader-position").catch(() => null);
  const remoteText = remote?.currentText;
  let saved = local;
  if (remoteText) {
    const localReference = readerTextReference(local?.currentText);
    const remoteReference = readerTextReference(remoteText);
    saved = localReference.text_kind === remoteReference.text_kind
      && localReference.text_reference === remoteReference.text_reference
      ? { ...local, currentText: remoteText }
      : { currentText: remoteText };
  }
  if (!saved?.currentText?.languageKey) return false;
  await selectLanguage(saved.currentText.languageKey, false);
  if (!restoreReader(saved)) return false;
  if (!remoteText && readerTextReference(saved.currentText).text_kind) saveReaderPosition();
  startResumedLesson();
  return true;
}

function startResumedLesson() {
  if (introRequired()) startIntroduction();
  else if (!isLessonComplete(currentLetter(), state.activeForm) && textContainsForm(currentLetter(), state.activeForm)) {
    startLesson(state.activeLetterIndex, { skipIntroduction: true });
  }
}

function readSavedReader(persistent = false) {
  try {
    const key = persistent ? readerStorageKey() : "learnScriptReader";
    if (!key) return null;
    const value = persistent ? localStorage.getItem(key) : sessionStorage.getItem(key);
    const saved = JSON.parse(value || "null");
    if (!persistent && saved?.ownerId && saved.ownerId !== state.account?.user?.user_id) return null;
    return saved?.version === READER_VERSION ? saved : null;
  } catch {
    return null;
  }
}

function restoreReader(saved = readSavedReader()) {
  if (!saved?.currentText?.text || saved.currentText.languageKey !== state.language?.language_key) return false;
  state.currentText = saved.currentText;
  state.activeLetterIndex = Math.max(0, Math.min(state.letters.length - 1, saved.activeLetterIndex || 0));
  state.activeForm = saved.activeForm || primaryLessonFormType(currentLetter());
  if (!saved.activeForm || isLessonComplete(currentLetter(), state.activeForm)) {
    const target = nextLessonTarget({ inText: true, includeCurrent: true });
    if (target) {
      state.activeLetterIndex = target.index;
      state.activeForm = target.formType;
    }
  }
  if (state.language.language_key === "greek") state.readerCase = state.activeForm;
  showReader();
  return true;
}

function formLabel(value, letter = currentLetter()) {
  if (state.language?.language_key === "hebrew") {
    const hasDotForms = Number(letter?.forms?.dagesh?.count) > 0;
    const dotName = ({ he: "dot (mappiq)", vav: "dot (shuruq/dagesh)", alef: "dot (mappiq)" })[letter?.letter_key] || "dagesh";
    if (value === "dagesh") return `With ${dotName}`;
    if (value === "final_dagesh") return `Final with ${dotName}`;
    if (value === "standard" && hasDotForms) return dotName === "dagesh" ? "Without dagesh" : "Without dot";
    if (value === "final" && Number(letter?.forms?.final_dagesh?.count) > 0) return "Final without dagesh";
  }
  return ({ lowercase: "Lowercase", uppercase: "Uppercase", standard: "Standard", final: "Final", isolated: "Isolated", initial: "Initial", medial: "Medial" })[value]
    || `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}

function formatPct(value) {
  const number = Number(value) || 0;
  if (Math.abs(number - 100) < 0.000001) return "100";
  if (number >= 10) return number.toFixed(1);
  if (number >= 1) return number.toFixed(2);
  return number.toFixed(3);
}

function lowercaseFirst(value) {
  const text = String(value || "");
  return text ? `${text.charAt(0).toLowerCase()}${text.slice(1)}` : text;
}

function formatList(values) {
  const items = values.map((value) => `<span class="sound-variant">${escapeHtml(value)}</span>`);
  return formatHtmlList(items);
}

function formatSoundVariants(values) {
  return values.map(value => `<span class="sound-variant">${escapeHtml(value)}</span>`).join(" or ");
}

function formatHtmlList(items) {
  if (items.length < 2) return items[0] || "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
}

function escapeHtml(value) {
  const element = document.createElement("div");
  element.textContent = String(value ?? "");
  return element.innerHTML;
}

boot();
