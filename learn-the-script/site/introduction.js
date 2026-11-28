"use strict";

const FORM_EXPLANATIONS = {
  greek: '<p>Biblical Greek has 2 cases:<br><strong>Lowercase</strong> is how letters ordinarily appear.<br><strong>Uppercase</strong> is used at the beginning of sentences and proper names.</p><p>1 letter in Biblical Greek has more than one lowercase form:<br><strong>Standard</strong> is the ordinary form.<br><strong>Final</strong> is used at the end of a word.</p>',
  hebrew: '<p>5 Hebrew letters have a separate <strong>final</strong> form used at the end of a word.</p><p>Forms <strong>with dagesh</strong> and <strong>without dagesh</strong> are separate lessons. A final form with dagesh is also separate where it occurs in the corpus. Each form has its own progress dot.</p><p>The same dot can represent <strong>mappiq</strong> (notably on he) or <strong>shuruq</strong> (on vav). These dotted forms are labelled separately; shin and sin dots are not dagesh.</p>',
  arabic: '<p>Arabic letters can take isolated, initial, medial and final forms according to their position and connections within a word.</p>',
};
const INTRODUCTIONS = {
  hebrew: { name: 'Biblical Hebrew', sections: ['The Script', 'The Letters', 'The Words'], steps: [
    { section: 0, text: 'Tap the first word of your chosen text.', highlight: 'words', exercise: true },
    { section: 0, text: 'It’s an abjad, meaning the letters in gold here represent consonants.', highlight: 'consonants' },
    { section: 0, text: 'The dots and dashes in gold here represent vowels.', highlight: 'vowels', fallback: 'בָּרָא' },
    { section: 0, text: 'The elements in gold here are punctuation marks.', highlight: 'punctuation', fallback: '־ ׃ ׀', note: 'Maqqef (־) joins words; sof pasuq (׃) ends a verse; paseq (׀) indicates a pause.' },
    { section: 1, text: 'There are 22 letters in the Hebrew alphabet.', alphabet: true },
    { section: 1, text: '5 letters have separate final forms.', pairs: [['כ','ך','Kaf'],['מ','ם','Mem'],['נ','ן','Nun'],['פ','ף','Pe'],['צ','ץ','Tsadi']], forms: true },
    { section: 1, text: 'A dot (dagesh) changes the pronunciation of 6 letters.', pairs: [['ב','בּ','Bet'],['ג','גּ','Gimel'],['ד','דּ','Dalet'],['כ','כּ','Kaf'],['פ','פּ','Pe'],['ת','תּ','Tav']], note: 'Learn forms with and without dagesh in separate lessons. Dagesh can also mark a doubled consonant; mappiq and shuruq use the same dot.', forms: true },
    { section: 2, text: 'Many Hebrew words are built from 3 letter roots. For example:', examples: [['מ־ל־ך','(m-l-k)','represents the idea of ruling.']] },
    { section: 2, text: 'From the root, we get the headwords in a dictionary (lemma). For example, from מ-ל-ך (m-l-k):', examples: [['מֶלֶךְ','melekh','king'],['מַלְכָּה','malkah','queen'],['מַלְכוּת','malkhut','reign or kingdom']] },
    { section: 2, text: 'From the lemma, we get the various forms of the word. For example:', examples: [['מְלָכִים','melakhim','kings'],['מְלָכוֹת','melakhot','queens'],['מַלְכַּת','malkat','queen of']] },
    { section: 2, text: 'Words that would be separated by gaps in English are often joined together in Hebrew. For example:', joined: true, examples: [['וּמַלְכַּת־שְׁבָא','umalkat-sheva','And the queen of Sheba.']] },
  ]},
  greek: { name: 'Biblical Greek', sections: ['The Script', 'The Letters'], steps: [
    { section: 0, text: 'Tap the first word of your chosen text.', highlight: 'words', exercise: true },
    { section: 0, text: "It’s an alphabet, meaning the letters in gold here represent consonants and vowels.", highlight: 'letters' },
    { section: 0, text: 'The elements in gold here were added to help with pronunciation.', highlight: 'marks', fallback: 'ἄ ἁ ῶ' },
    { section: 0, text: "The elements in gold here are punctuation marks.", highlight: 'punctuation', fallback: '· ; , .', note: 'A raised dot (·) marks a pause; a semicolon (;) marks a question; commas and full stops work much like English.' },
    { section: 1, text: 'There are 24 letters in the Greek alphabet.', alphabet: true },
    { section: 1, text: '1 letter has 2 different forms.', pairs: [['σ','ς','Sigma']], forms: true },
    { section: 1, text: 'There are also uppercase versions of the letters.', uppercase: true, forms: true },
  ]},
};

function formsInfoButton() { return '<button type="button" class="forms-info" data-forms-info aria-label="Explain letter forms">i</button>'; }
function formProgressDots(letter, focused) {
  const forms = Object.entries(letter.forms || {}).filter(([,value]) => Number(value.count) > 0);
  if (!forms.length) return '';
  return '<span class="form-progress-dots">' + forms.sort(([,a],[,b]) => a.sort_order-b.sort_order).map(([form]) => {
    const status = isLessonComplete(letter, form) ? 'completed' : focused && selectedLessonFormType(letter) === form ? 'active' : 'uncovered';
    return `<i class="${status}" role="img" aria-label="${escapeHtml(formLabel(form, letter))}: ${status}" title="${escapeHtml(formLabel(form, letter))}: ${status}"></i>`;
  }).join('') + '</span>';
}
function introStorageKey(owner = state.account?.authenticated ? state.account.user.user_id : 'guest') {
  return `learnScriptIntroV1:${owner}:${state.language.language_key}`;
}
function readIntroProgress(owner) {
  try { const p = JSON.parse(localStorage.getItem(introStorageKey(owner)) || '{}'); return { completed: Array.isArray(p.completed) ? p.completed.filter(Number.isInteger) : [], done: p.done === true }; } catch { return { completed: [], done: false }; }
}
function mergeIntroProgress(remote) {
  if (!remote) return;
  const local = readIntroProgress();
  local.completed = [...new Set([...local.completed, ...remote.completed])]; local.done ||= remote.done;
  try { localStorage.setItem(introStorageKey(), JSON.stringify(local)); } catch {}
  if (state.account?.authenticated && (local.completed.some(i => !remote.completed.includes(i)) || (local.done && !remote.done))) persistIntroProgress(local);
}
function persistIntroProgress(progress) {
  try { localStorage.setItem(introStorageKey(), JSON.stringify(progress)); } catch {}
  if (state.account?.authenticated) apiJSON('/api/introduction-progress', { method: 'POST', body: { language_key: state.language.language_key, ...progress } }).catch(() => {
    // Keep lesson feedback unchanged; the next completed step retries cumulative progress.
  });
}
function introRequired() { return Boolean(INTRODUCTIONS[state.language?.language_key] && !readIntroProgress().done); }
function startIntroduction() {
  if (!state.currentText || !INTRODUCTIONS[state.language?.language_key]) return;
  if (state.coach) finishGuide();
  if (state.introduction) closeIntroduction(false);
  clearLessonUi();
  const progress = readIntroProgress(), config = INTRODUCTIONS[state.language.language_key];
  state.introduction = { index: progress.done ? 0 : config.steps.findIndex((_,i) => !progress.completed.includes(i)), progress, sessionCompleted: progress.done ? [] : [...progress.completed], targets: null, hits: 0 };
  updateBreadcrumb('read');
  if (state.introduction.index < 0) state.introduction.index = config.steps.length;
  document.body.classList.add('introduction-active');
  document.body.classList.toggle('intro-review', progress.done);
  const title = document.createElement('div'); title.id = 'intro-title'; title.innerHTML = `<strong>INTRO</strong><span>To ${config.name}</span>`;
  document.querySelector('.site-header, header').append(title);
  const panel = document.createElement('section'); panel.id = 'introduction-panel'; panel.setAttribute('aria-label', `${config.name} introduction`);
  $('letter-reader').before(panel);
  const dock = document.createElement('div'); dock.id = 'intro-dock'; $('site-footer').before(dock);
  renderIntroduction();
}
function closeIntroduction(render = true) {
  state.introduction = null;
  document.body.classList.remove('introduction-active', 'intro-standalone', 'intro-review');
  ['intro-title','introduction-panel','intro-dock'].forEach(id => document.getElementById(id)?.remove());
  if (render) { saveReader(); showReader(); $('start-lesson').focus(); }
}
function introAdvance() {
  const intro = state.introduction;
  intro.sessionCompleted = [...new Set([...intro.sessionCompleted, intro.index])];
  intro.progress.completed = [...new Set([...intro.progress.completed, intro.index])];
  persistIntroProgress(intro.progress);
  intro.index++;
  const steps = INTRODUCTIONS[state.language.language_key].steps;
  if (intro.index === steps.length) {
    const unfinished = steps.findIndex((_, index) => !intro.sessionCompleted.includes(index));
    if (unfinished >= 0) intro.index = unfinished;
  }
  intro.targets = null;
  intro.hits = 0;
  renderIntroduction();
}
function renderIntroduction() {
  const intro = state.introduction, config = INTRODUCTIONS[state.language.language_key], step = config.steps[intro.index];
  document.body.classList.toggle('intro-standalone', !step || step.section > 0);
  const nav = config.sections.map((name, section) => {
    const steps = config.steps.map((item, index) => ({ ...item, index })).filter(item => item.section === section);
    const completed = steps.every(item => intro.sessionCompleted.includes(item.index));
    const active = step?.section === section;
    return `<div class="intro-progress-section ${completed ? 'completed' : active ? 'active' : ''}">
      <button type="button" class="intro-section-dot" data-intro-step="${steps[0].index}" aria-label="${name}"></button>
      <span class="intro-section-name">${name.replace('The ', '')} ${steps.filter(item => intro.sessionCompleted.includes(item.index)).length}/${steps.length}</span>
      <div class="intro-section-segments">${steps.map((item, position) => {
        const done = intro.sessionCompleted.includes(item.index), current = item.index === intro.index;
        const label = `${section + 1}${String.fromCharCode(97 + position)}. ${name}: ${done ? 'completed' : current ? 'current' : 'not completed'}`;
        return `<button type="button" class="intro-progress-segment ${done ? 'completed' : current && intro.index > 0 ? 'active' : ''}" data-intro-step="${item.index}" aria-current="${current ? 'step' : 'false'}" aria-label="${label}" title="${label}"></button>`;
      }).join('')}</div>
    </div>`;
  }).join('');
  const conclusion = state.account?.authenticated
    ? 'You’ve completed the introduction. Now let’s start finding those letters in your chosen text.'
    : 'Sign in or create an account to save your progress.';
  $('introduction-panel').innerHTML = `<div class="intro-explanation-body${step ? '' : ' intro-conclusion'}"><h2 id="intro-instruction" tabindex="-1">${step ? escapeHtml(step.text) : 'Congratulations!'} ${step?.forms ? formsInfoButton() : ''}</h2>${step?.note ? `<p class="intro-teaching-note">${escapeHtml(step.note)}</p>` : ''}${step ? '' : `<span class="celebration-mark" aria-hidden="true">★</span><p class="intro-conclusion-copy">${conclusion}</p><button type="button" class="intro-conclusion-action" data-intro-next>${state.account?.authenticated ? 'Next' : 'Sign in'}</button>`}<p id="intro-feedback" role="status"></p><div id="intro-demo"></div></div>`;
  $('intro-dock').innerHTML = `<div class="intro-actions">${step && !step.exercise ? '<button type="button" data-intro-next>Next</button>' : ''}</div><nav class="intro-progress-strip" aria-label="Introduction sections" ${step ? '' : 'hidden'}>${nav}<button type="button" data-intro-step="${config.steps.length}" class="intro-section-dot intro-finish-dot ${!step ? 'active' : intro.sessionCompleted.length === config.steps.length ? 'completed' : ''}" aria-label="Conclusion${!step ? ', current' : ''}" ${intro.sessionCompleted.length === config.steps.length ? '' : 'disabled'}></button></nav><span class="sr-only" role="status">${intro.sessionCompleted.length} of ${config.steps.length} introduction steps completed</span>`;
  if (!step && !intro.celebrated) { intro.celebrated = true; showLessonConfetti($('introduction-panel')); }
  renderIntroText(step || {});
  if (step?.alphabet || step?.uppercase) {
    const letters = [...state.letters].sort((a,b)=>a.sort_order-b.sort_order);
    $('intro-demo').innerHTML = `<div class="alphabet-grid intro-alphabet" dir="${state.language.direction}">${letters.map(l=>`<div class="alphabet-cell"><small>${l.sort_order}</small>${step.uppercase ? `<span class="intro-morph"><b>${escapeHtml(l.canonical_char)}</b><b>${escapeHtml(l.canonical_char.toLocaleUpperCase('el'))}</b></span>` : `<b>${escapeHtml(l.canonical_char)}</b>`}<span>${escapeHtml(l.name)}</span></div>`).join('')}</div>`;
  }
  if (step?.pairs) $('intro-demo').innerHTML = `<div class="alphabet-grid intro-alphabet" dir="${state.language.direction}">${step.pairs.map(([a,b,name])=> {
    const letter = state.letters.find(l => l.canonical_char === a);
    return `<div class="alphabet-cell"><small>${letter?.sort_order || ''}</small><span class="intro-morph" aria-hidden="true"><b>${a}</b><b>${b}</b></span><span class="sr-only">${a} → ${b}</span><span>${name}</span></div>`;
  }).join('')}</div>`;
  if (step?.examples) $('intro-demo').innerHTML = step.examples.map(([word,trans,meaning])=>`<p class="intro-example"><b dir="rtl" lang="he">${word}</b><span>(${trans.replace(/^\(|\)$/g, '')}) ${meaning}</span></p>`).join('');
  if (step?.joined) $('intro-demo').innerHTML += '<div class="intro-joined" dir="rtl" lang="he"><span>וּ<small lang="en">and</small></span><span>מַלְכַּת<small lang="en">queen of</small></span><span>־</span><span>שְׁבָא<small lang="en">Sheba</small></span></div>';
  document.querySelectorAll('#intro-demo .intro-alphabet, #intro-demo .intro-word, #intro-feedback .intro-example').forEach(applyScriptAttributes);
  $('intro-instruction').focus({preventScroll:true});
  window.scrollTo({top:0,behavior:'instant'});
}
function introHighlight(char, mode) {
  const hebrew = state.language.language_key === 'hebrew';
  if (mode === 'consonants') return /[א-ת]/u.test(char);
  if (mode === 'vowels') return /[\u05B0-\u05BB\u05C7]/u.test(char);
  if (mode === 'marks') return /[\u0300\u0301\u0313\u0314\u0342\u0345\u0308]/u.test(char);
  if (mode === 'letters') return /\p{Letter}/u.test(char);
  if (mode === 'punctuation') return hebrew ? /[־׃׀׆]/u.test(char) : /[.,;·;·:!?]/u.test(char);
  return false;
}
function renderIntroText(step) {
  const text = state.currentText.text.normalize('NFD');
  let matches = 0;
  // Browsers shape a base plus combining marks as one glyph and can ignore
  // colours on mark-only spans. Paint whole graphemes, then overlay the
  // complementary glyphs, preserving the font's diacritic placement.
  const markup = value => (value.match(/[^\p{Mark}]\p{Mark}*|\p{Mark}+/gu) || []).map(cluster => {
    const characters = Array.from(cluster);
    const active = characters.filter(char => introHighlight(char, step.highlight));
    matches += active.length;
    if (!active.length) return escapeHtml(cluster);
    if (!/\p{Mark}/u.test(cluster)) return `<span class="intro-gold">${escapeHtml(cluster)}</span>`;
    const baseActive = introHighlight(characters[0], step.highlight);
    const overlay = baseActive ? characters.filter(char => introHighlight(char, step.highlight)).join('') : characters.filter(char => !introHighlight(char, step.highlight)).join('');
    return `<span class="intro-cluster"><span class="${baseActive ? '' : 'intro-gold'}">${escapeHtml(cluster)}</span><span aria-hidden="true" class="intro-glyph-overlay ${baseActive ? 'intro-gold' : ''}">${escapeHtml(overlay)}</span></span>`;
  }).join('');
  if (step.highlight === 'words') {
    const words = [...text.matchAll(/[\p{Letter}\p{Mark}]+(?:־[\p{Letter}\p{Mark}]+)*/gu)].slice(0, 7);
    if (words.length < 3) {
      $('intro-feedback').textContent = 'This text has fewer than three words. Practise with this example, then return to your selected text.';
      renderIntroWordExercise(state.language.language_key === 'hebrew' ? ['בְּרֵאשִׁית','בָּרָא','אֱלֹהִים'] : ['Ἐν','ἀρχῇ','ἦν']);
      $('passage-text').innerHTML = markup(text); return;
    }
    let cursor = 0;
    const exercise = words.map((match, i) => {
      const gap = escapeHtml(text.slice(cursor, match.index));
      cursor = match.index + match[0].length;
      return gap + `<button type="button" class="intro-word passage-choice passage-word-choice" aria-pressed="false" data-intro-word="${i+1}">${escapeHtml(match[0])}</button>`;
    }).join('');
    $('passage-text').innerHTML = `<span class="intro-word-box">${exercise}</span>` + escapeHtml(text.slice(cursor));
    setIntroTargets(words.length);
  } else {
    $('passage-text').innerHTML = markup(text);
    if (step.fallback && !matches) $('intro-feedback').innerHTML = `No examples occur in this text. Example: <span class="intro-example" dir="${state.language.direction}">${markup(step.fallback.normalize('NFD'))}</span>`;
  }
}
function renderIntroWordExercise(words) { $('intro-demo').innerHTML = `<div class="intro-word-box" dir="${state.language.direction}">${words.map((word,i)=>`<button class="intro-word passage-choice passage-word-choice" aria-pressed="false" data-intro-word="${i+1}">${word}</button>`).join('')}</div>`; setIntroTargets(words.length); }
function setIntroTargets(length) {
  const intro = state.introduction;
  if (!intro.targets) { intro.wordCount = length; intro.targets = [1]; }
  if (intro.hits === 1 && intro.targets.length === 1) {
    const second = 2 + Math.floor(Math.random()*(intro.wordCount-2));
    intro.targets.push(second, second+1+Math.floor(Math.random()*(intro.wordCount-second)));
  }
  const n=intro.targets[intro.hits], ordinal = n%100>=11 && n%100<=13 ? 'th' : ({1:'st',2:'nd',3:'rd'}[n%10] || 'th');
  let prompt = document.getElementById('intro-prompt'); if(!prompt) { prompt=document.createElement('p'); prompt.id='intro-prompt'; prompt.setAttribute('role','status'); $('intro-instruction').after(prompt); }
  prompt.textContent = `Tap the ${n}${ordinal} word.`;
}
document.addEventListener('click', event => {
  if (event.target.closest('[data-forms-info]')) {
    state.infoReturnFocus = event.target.closest('button'); $('info-heading').textContent = 'LETTER FORMS'; $('info-content').innerHTML = FORM_EXPLANATIONS[state.language.language_key]; $('info-modal').hidden = false; $('info-close').focus(); return;
  }
  if (!state.introduction) return;
  const button=event.target.closest('[data-intro-step]');
  if(button) { state.introduction.index=Number(button.dataset.introStep); state.introduction.targets=null; state.introduction.hits=0; state.introduction.busy=false; renderIntroduction(); }
  const word=event.target.closest('[data-intro-word]');
  if(word) {
    const intro=state.introduction;
    if (intro.busy || word.disabled) return;
    if(Number(word.dataset.introWord)!==intro.targets[intro.hits]) {
      word.disabled = true;
      playAnswerSound(false);
      word.classList.add('incorrect');
      setTimeout(() => { word.classList.remove('incorrect'); word.disabled = false; }, 500);
      return;
    }
    intro.busy = true;
    playAnswerSound(true);
    word.classList.add('correct');
    word.setAttribute('aria-pressed', 'true');
    $('intro-feedback').textContent = '';
    const index = intro.index;
    setTimeout(() => {
      if (state.introduction !== intro || intro.index !== index || !intro.busy) return;
      intro.busy = false;
      intro.hits++;
      if (intro.hits === 3) introAdvance();
      else {
        word.disabled = true;
        setIntroTargets(0);
      }
    }, 700);
  }
  if(event.target.closest('[data-intro-next]')) {
    const intro=state.introduction, config=INTRODUCTIONS[state.language.language_key];
    if(intro.index<config.steps.length) introAdvance();
    else {
      intro.progress.done=true; persistIntroProgress(intro.progress);
      if (!state.account?.authenticated) { openAccountModal(); return; }
      const {counts}=countLetters(state.currentText.text);
      const index=state.letters.findIndex(l => counts.get(l.canonical_char)>0 && lessonFormTypes(l).some(f=>!isLessonComplete(l,f)));
      if(index>=0) { state.activeLetterIndex=index; state.activeForm=lessonFormTypes(currentLetter()).find(f=>!isLessonComplete(currentLetter(),f)); if(state.language.language_key==='greek') state.readerCase=state.activeForm; }
      closeIntroduction();
      startLesson(state.activeLetterIndex, { skipIntroduction: true });
    }
  }
});

// Keep keyboard focus inside the existing information dialog, including when
// it is opened over the alphabet detail page.
document.addEventListener('keydown', event => {
  const modal = document.getElementById('info-modal');
  if (event.key !== 'Tab' || !modal || modal.hidden) return;
  const controls = [...modal.querySelectorAll('button:not(:disabled), a[href], [tabindex="0"]')].filter(el => el.getClientRects().length);
  const first = controls[0], last = controls.at(-1);
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});
