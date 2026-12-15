/**
 * main.js — wires up the GutenTag UI.
 * Requires window.GutenDB (js/db.js), window.GutenChat (js/chat.js),
 * window.GutenTutor (js/tutor.js) and window.GutenSpeech (js/speech.js).
 */
(function () {
  "use strict";
  const DB = window.GutenDB;
  const Chat = window.GutenChat;
  const Tutor = window.GutenTutor;
  const Flash = window.GutenFlashcards; // Flashcards tab (js/flashcards.js)
  const Speech = window.GutenSpeech; // spoken answers (js/speech.js)

  Flash.init(); // cache the section DOM + set the signed-out default

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  /* ================================================================
     Theme (light / dark) — persisted in IndexedDB, cached in DOM early
     ================================================================ */
  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    if (DB) DB.Settings.set("theme", theme);
    try { localStorage.setItem("dl-theme", theme); } catch (_) { /* ok */ }
  }

  (function initTheme() {
    let saved = null;
    try { saved = localStorage.getItem("dl-theme"); } catch (_) { /* ok */ }
    if (!saved) {
      saved = window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    document.documentElement.setAttribute("data-theme", saved);
    if (DB) DB.Settings.set("theme", saved); // sync to IndexedDB on boot
  })();

  $("#themeToggle").addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
  });

  /* ================================================================
     Year in footer
     ================================================================ */
  $("#year").textContent = new Date().getFullYear();

  /* ================================================================
     Mobile nav
     ================================================================ */
  const nav = $("#mainNav");
  const burger = $("#navBurger");
  burger.addEventListener("click", () => {
    nav.classList.toggle("open");
    burger.setAttribute("aria-expanded", String(nav.classList.contains("open")));
  });
  nav.addEventListener("click", (e) => {
    if (e.target.closest("a") || e.target.closest("button")) nav.classList.remove("open");
  });

  /* ================================================================
     Shared chat helpers
     ================================================================ */
  function addBubble(logEl, text, kind) {
    const div = document.createElement("div");
    div.className = "bubble bubble-" + kind;
    /* Tutor answers get a speaker button (js/speech.js) so the learner can
       hear the German. Every other bubble stays plain text. */
    if (kind === "bot" && logEl === tutorLog && Speech) {
      div.classList.add("has-speak");
      const body = document.createElement("span");
      body.className = "bubble-text";
      body.textContent = text;
      div.appendChild(body);
      const speakBtn = document.createElement("button");
      speakBtn.type = "button";
      speakBtn.className = "bubble-speak";
      speakBtn.textContent = "🔊";
      speakBtn.title = "Play this answer in German";
      speakBtn.setAttribute("aria-label", "Play this answer in German");
      speakBtn.setAttribute("aria-pressed", "false");
      speakBtn.addEventListener("click", () => Speech.toggle(text, speakBtn));
      div.appendChild(speakBtn);
    } else {
      div.textContent = text;
    }
    logEl.appendChild(div);
    logEl.scrollTop = logEl.scrollHeight;
    return div;
  }

  function addTypingIndicator(logEl) {
    const div = document.createElement("div");
    div.className = "bubble bubble-bot";
    div.innerHTML = '<span class="typing-dots"><i></i><i></i><i></i></span>';
    logEl.appendChild(div);
    logEl.scrollTop = logEl.scrollHeight;
    return div;
  }

  function formMsg(el, text, ok) {
    el.textContent = text;
    el.classList.toggle("ok", !!ok);
    el.classList.toggle("err", !ok);
  }

  /* ================================================================
     Newsletter (Visit section)
     ================================================================ */
  const newsletterForm = $("#newsletterForm");
  newsletterForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const msgEl = $("#newsletterMsg");
    const email = $("#newsEmail").value.trim();
    if (!DB) { formMsg(msgEl, "Storage unavailable.", false); return; }
    try {
      const result = await DB.Subscribers.subscribe(email);
      formMsg(
        msgEl,
        result.already
          ? "You're already on the list — danke!!"
          : "Danke! You're subscribed to the monthly newsletter. 📬",
        true
      );
      newsletterForm.reset();
    } catch (err) {
      formMsg(msgEl, err.message, false);
    }
  });

  /*
     Tutor section state — declared before the auth section below because
     the session-restore code calls refreshAuthState(), which renders the
     tutor history into the My Tutor section.
   */
  const panel = $("#tutor");
  const tutorLog = $("#tutorLog");
  const tutorForm = $("#tutorForm");
  const tutorInput = $("#tutorInput");
  const topicSelect = $("#tutorTopicSelect");
  let tutorLevel = "A1"; // always taken from the user's record (plan-seeded)
  let tutorBusy = false;
  let tutorMessages = [];
  let tutorLoaded = false;
  let userTopics = []; // the user's own topic pack (copied at signup)
  let currentTopicId = null; // topic whose history is open (null = general chat)
  let voiceBefore = ""; // composer text before voice input started
  let suppressVoiceRestore = false; // true when Send cancels the mic on purpose

  /* ================================================================
     Auth modal (signup / signin)
     ================================================================ */
  const modal = $("#authModal");
  const signupForm = $("#signupForm");
  const signinForm = $("#signinForm");
  const successBox = $("#authSuccess");
  let currentUser = null;

  async function openAuth(tab) {
    modal.hidden = false;
    let which = tab;
    if (!which) {
      // No explicit choice (header button): existing accounts mean Sign In,
      // otherwise the visitor can only start with Sign Up.
      let hasAccounts = false;
      if (DB && DB.Users && DB.Users.count) {
        try { hasAccounts = (await DB.Users.count()) > 0; } catch (_) { /* default to signup */ }
      }
      which = hasAccounts ? "signin" : "signup";
    }
    showTab(which);
    refreshAuthState();
    (which === "signin" ? $("#siEmail") : $("#sgName")).focus();
  }
  function closeAuth() {
    modal.hidden = true;
    successBox.hidden = true;
    signupForm.hidden = false;
    signinForm.hidden = true;
  }

  function showTab(which) {
    const isSignup = which === "signup";
    $("#tabSignup").classList.toggle("is-active", isSignup);
    $("#tabSignin").classList.toggle("is-active", !isSignup);
    $("#tabSignup").setAttribute("aria-selected", String(isSignup));
    $("#tabSignin").setAttribute("aria-selected", String(!isSignup));
    signupForm.hidden = !isSignup;
    signinForm.hidden = isSignup;
    $("#authTitle").hidden = !isSignup; // h2 lives in signup form
    $("#authSuccess").hidden = true;
  }

  function refreshAuthState() {
    $("#signOutBtn").hidden = !currentUser;
    /* Hero: signed-out visitors see marketing CTAs; signed-in members see
       My Tutor (chat + flashcards tabs) up front. */
    $$(".hero-guest").forEach((el) => (el.hidden = !!currentUser));
    $$(".hero-member").forEach((el) => (el.hidden = !currentUser));
    if (currentUser) {
      $("#heroMemberEyebrow").textContent =
        "🎓 Willkommen zurück, " + currentUser.name + "! Your tools are unlocked:";
    }
    const authBtn = $("#authOpenBtn");
    authBtn.textContent = currentUser ? "Sign Out" : "Sign In / Sign Up";
    const navUser = $("#navUser");
    navUser.hidden = !currentUser;
    navUser.textContent = currentUser ? "Hi, " + currentUser.name + "!" : "";
    $("#tutorNavLink").hidden = !currentUser;
    $("#tutor").hidden = !currentUser; // My Tutor section appears when signed in
    if (currentUser) {
      const tier = DB && currentUser.plan ? DB.PLANS[currentUser.plan] : null;
      $("#signinMsg").textContent = "Angemeldet als " + currentUser.name +
        (tier ? " (" + tier.label + " " + tier.range + ")." : ".");
      $("#signinMsg").className = "form-msg ok";
      loadTutorHistory();
      syncTutorLevelFromUser(); // start each tutor session at the user's level
      if (Flash) {
        Flash.setSignedIn(currentUser);
        Flash.refresh(); // rebuild the user's flashcard deck
      }
    } else {
      tutorLoaded = false;
      userTopics = [];
      currentTopicId = null;
      topicSelect.innerHTML = '<option value="">— Wähle ein Thema (choose a topic) —</option>';
      if (Flash) Flash.setSignedIn(null); // clear the deck + show the signed-out hint
    }
  }

  function signOut() {
    if (Speech) Speech.stop(); // never keep reading after the learner leaves
    if (Speech && Speech.input) Speech.input.cancel();
    currentUser = null;
    sessionStorage.removeItem("dl-user"); // session-only: gone when the browser closes
    refreshAuthState();
    closeAuth();
    window.scrollTo({ top: 0, behavior: "smooth" });
    formMsg($("#signinMsg"), "Signed out. Bis bald! 👋", true);
  }

  function showSuccess(title, text) {
    signupForm.hidden = true;
    signinForm.hidden = true;
    $$(".auth-tabs, .modal-close").forEach((el) => (el.hidden = false));
    successBox.hidden = false;
    $("#authSuccessTitle").textContent = title;
    $("#authSuccessText").textContent = text;
  }

  $("#authOpenBtn").addEventListener("click", () => {
    if (currentUser) {
      signOut();
    } else {
      openAuth();
    }
  });
  $$(".plan-cta, [data-signup]").forEach((btn) =>
    btn.addEventListener("click", () => openAuth("signup"))
  );
  $("[data-signin]").addEventListener("click", () => openAuth("signin"));
  $("#authClose").addEventListener("click", closeAuth);
  modal.addEventListener("click", (e) => { if (e.target === modal) closeAuth(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !modal.hidden) closeAuth(); });

  $$(".auth-tab").forEach((tab) => tab.addEventListener("click", () => showTab(tab.dataset.authTab)));

  /* Signup */
  signupForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const msgEl = $("#signupMsg");
    if (!DB) { formMsg(msgEl, "Storage unavailable.", false); return; }
    try {
      const user = await DB.Users.create({
        name: $("#sgName").value,
        email: $("#sgEmail").value,
        password: $("#sgPass").value,
        plan: $("#sgPlan").value,
      });
      currentUser = user;
      sessionStorage.setItem("dl-user", JSON.stringify(user)); // cleared on browser close
      // Copy the plan's topic pack onto the new user profile right away so
      // My Tutor immediately offers selectable topics.
      if (DB.UserTopics) await DB.UserTopics.ensure(user.email);
      const tier = DB.PLANS[user.plan];
      showSuccess(
        "Vollständig! 🎉",
        "Welcome to GutenTag, " + user.name + "! Your " + tier.label + " (" + tier.range + ") plan is set and your tutor will answer at German level " + user.tutorLevel + ". Check the Visit section for trial times!"
      );
      refreshAuthState();
    } catch (err) {
      formMsg(msgEl, err.message, false);
    }
  });

  /* Sign in */
  signinForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const msgEl = $("#signinMsg");
    if (!DB) { formMsg(msgEl, "Storage unavailable.", false); return; }
    try {
      currentUser = await DB.Users.authenticate($("#siEmail").value, $("#siPass").value);
      sessionStorage.setItem("dl-user", JSON.stringify(currentUser)); // cleared on browser close
      showSuccess("Willkommen zurück! 👋", "Schön, dich wiederzusehen, " + currentUser.name + "! Ready to practice? Open the My Tutor section above. Viel Erfolg!");
      refreshAuthState(); // sync header button + nav immediately (was missing → header said "Sign In / Sign Up" and clicking it signed you out)
    } catch (err) {
      formMsg(msgEl, err.message, false);
    }
  });

  /* Sign out (modal button) */
  $("#signOutBtn").addEventListener("click", signOut);

  /* Restore session */
  try {
    const saved = sessionStorage.getItem("dl-user"); // browser-close sign-out: sessionStorage is wiped by the browser
    if (saved) currentUser = JSON.parse(saved);
    if (currentUser) refreshAuthState();
  } catch (_) { /* ignore corrupt session */ }

  $("#authSuccessClose").addEventListener("click", () => {
    closeAuth();
    const tutor = $("#tutor");
    if (tutor && currentUser) {
      try { history.replaceState(null, "", "#tutor"); } catch (_) { /* ok */ }
      tutor.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });

  /* ================================================================
     Service bot (Visit section) — via js/chat.js + DB persistence
     ================================================================ */
  const chatLog = $("#chatLog");
  const chatForm = $("#chatForm");
  const chatInput = $("#chatInput");
  let chatBusy = false;

  (async function restoreServiceChat() {
    if (!DB) return;
    const saved = await DB.ChatSessions.load("service");
    saved.forEach((m) => addBubble(chatLog, m.content ?? m.text, m.role));
    if (!saved.length) {
      addBubble(
        chatLog,
        "🥨 I'm Klaus. Ask me anything about GutenTag — lessons, prices, hours, or our team.",
        "bot"
      );
    }
  })();

  chatForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = chatInput.value.trim();
    if (!q || chatBusy) return;
    chatBusy = true;
    chatInput.value = "";

    addBubble(chatLog, q, "user");
    const typing = addTypingIndicator(chatLog);

    const history = Array.from(chatLog.querySelectorAll(".bubble:not(.bubble-error)"))
      .slice(0, -1)
      .map((b) => ({
        role: b.classList.contains("bubble-user") ? "user" : "assistant",
        content: b.textContent,
      }));

    const answer = await Chat.ask(q, history);
    typing.remove();
    addBubble(chatLog, answer.text, "bot");
    if (DB) DB.ChatSessions.save("service", history.concat({ role: "assistant", content: answer.text }).slice(-40));
    chatBusy = false;
    chatInput.focus();
  });

  /* Clear service-chat history */
  $("#chatClear").addEventListener("click", async () => {
    chatLog.innerHTML = "";
    addBubble(
      chatLog,
      "🥨 I'm Klaus. Ask me anything about GutenTag — lessons, prices, hours, or our team.",
      "bot"
    );
    if (DB) await DB.ChatSessions.clear("service");
    chatInput.focus();
  });

  /* ================================================================
     Tutor section (My Tutor) — via js/tutor.js; per-topic history lives
     on the user profile (DB.UserTopics), the no-topic chat is session-only
     ================================================================ */
  function loadTutorHistory() {
    if (tutorLoaded) return;
    tutorLoaded = true;
    tutorMessages = []; // fresh start — there is no general tutor table anymore
    tutorLog.innerHTML = "";
    addBubble(tutorLog, "Guten Tag! 🇩🇪 Ich bin Herr Grün, dein Deutschlehrer. Wie geht es dir heute?", "bot");
  }

  /* Start (or restore) a tutor session at the user's current level — which
     is seeded from their lesson plan at signup. There is no level picker in
     the UI; the displayed hint simply reflects the user's stored level. */
  async function syncTutorLevelFromUser() {
    if (!DB || !currentUser) return;
    const user = await DB.Users.findByEmail(currentUser.email);
    const level = user?.tutorLevel ?? currentUser.tutorLevel; // DB wins over the cached session
    if (!level) return;
    tutorLevel = level;
    /* Display the level the way the user picked it: the plan tier's CEFR
       range — A1–A2 (Beginner), A2–B1 (Intermediate), B1–C1 (Advanced) —
       falling back to the raw stored level when no plan is known. */
    const tier = DB.PLANS?.[user?.plan ?? currentUser.plan] ?? null;
    $("#tutorLevelLabel").textContent = tier ? tier.range + " (" + tier.label + ")" : level;
    await loadUserTopics();
  }

  /* Topics come from the copy of the plan's range pack stored on the user
     profile (see js/db.js → UserTopics). The select lists them with ✓ for      visited ones; the chip starts practicing the selected topic and the
     tutor messages for that topic are kept in its history. */
  function findTopic(id) {
    return userTopics.find((t) => Number(t.id) === Number(id)) || null;
  }

  function renderTopicSelect() {
    topicSelect.innerHTML = "";
    topicSelect.append(new Option("— Wähle ein Thema (choose a topic) —", ""));
    for (const t of userTopics) {
      const opt = new Option((t.visited ? "✓ " : "") + t.topic, String(t.id));
      opt.selected = Number(t.id) === Number(currentTopicId);
      topicSelect.append(opt);
    }
  }

  /* View-only starter bubble for a freshly chosen topic (not persisted). */
  function addTopicStarter(t) {
    addBubble(tutorLog, "🎯 " + t.topic + " — schreib deinen ersten Satz auf Deutsch, ich helfe dir! (write your first sentence in German, I'll help!)", "bot");
  }

  function markSelectComplete(id) {
    const opt = topicSelect.querySelector('option[value="' + id + '"]');
    if (opt && !opt.text.startsWith("✓ ")) opt.text = "✓ " + opt.text;
  }

  /* Render the conversation for the current selection: the selected topic's
     history, a fresh starter bubble when it's empty, or the general chat. */
  async function showTopicView() {
    const t = findTopic(currentTopicId);
    tutorLog.innerHTML = "";
    if (t) {
      (t.history || []).forEach((m) => addBubble(tutorLog, m.text, m.role));
      if (!t.history || !t.history.length) addTopicStarter(t);
    } else if (!tutorLoaded) {
      await loadTutorHistory(); // loads + renders the general session
    } else {
      tutorMessages.forEach((m) => addBubble(tutorLog, m.text, m.role));
      if (!tutorMessages.length) {
        addBubble(tutorLog, "Guten Tag! 🇩🇪 Ich bin Herr Grün, dein Deutschlehrer. Wie geht es dir heute?", "bot");
      }
    }
  }

  /* Load the user's own topic list (seeds legacy profiles on the way) and
     open the first incomplete topic by default. Once loaded, point the
     Flashcards tab at the same selected topic — both tabs are driven by
     the shared dropdown above them. */
  async function loadUserTopics() {
    if (!DB || !currentUser) return;
    userTopics = (await DB.UserTopics.ensure(currentUser.email)) || [];
    if (!currentTopicId) {
      const next = userTopics.find((t) => !t.visited) || userTopics[0] || null;
      if (next) currentTopicId = next.id;
    }
    renderTopicSelect();
    await showTopicView();
    if (Flash && currentTopicId) Flash.setTopic(currentTopicId);
  }

  tutorForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    /* If the mic is open, stop it but keep the text the learner already
       sees in the composer, then send that text. */
    if (Speech && Speech.input && Speech.input.isActive()) {
      suppressVoiceRestore = true;
      Speech.input.cancel();
      suppressVoiceRestore = false;
    }
    const q = tutorInput.value.trim();
    if (!q || tutorBusy) return;
    tutorBusy = true;
    tutorInput.value = "";

    addBubble(tutorLog, q, "user");
    const activeTopic = findTopic(currentTopicId);
    const prior = activeTopic ? (activeTopic.history || []) : tutorMessages;
    const typing = addTypingIndicator(tutorLog);

    const history = prior
      .map((m) => ({ role: m.role, content: m.text }));

    /* The student's most-misspelled words for the selected topic (kept on
       the topic in IndexedDB with a miss count — see js/db.js →
       Flashcards). Passed to the tutor so it reenforces exactly the words
       the student keeps getting wrong. Only words with a `misses` count
       greater than 1 take part in the reinforcement process (the count
       is decremented when the student later types the word correctly —
       see js/db.js → Flashcards.creditWords). Worst offenders first, max 5. */
    let weakWords = null;
    if (activeTopic && DB) {
      try {
        const cards = await DB.Flashcards.list(currentUser.email, activeTopic.id);
        weakWords = cards
          .filter((c) => c.active && (c.misses || 1) > 1) // words missed more than once only
          .sort((a, b) => (b.misses || 0) - (a.misses || 0))
          .slice(0, 5);
      } catch (_) { /* reinforcement is best-effort */ }
    }

    const answer = await Tutor.reply(
      q,
      tutorLevel,
      history,
      activeTopic ? activeTopic.topic : null,
      weakWords && weakWords.length ? weakWords : null
    );
    typing.remove();
    addBubble(tutorLog, answer.text, "bot");
    const turn = [
      { role: "user", text: q },
      { role: "assistant", text: answer.text },
    ];
    if (activeTopic && DB) {
      /* Persist onto the topic itself: history stays with the topic and the
         topic counts as practiced. */
      const updated = await DB.UserTopics.saveTurn(currentUser.email, activeTopic.id, turn);
      if (updated) {
        activeTopic.history = updated.history || [];
        activeTopic.visited = true;
      }
      markSelectComplete(activeTopic.id);
      /* Reinforcement on success: a flashcard word spelled CORRECTLY in
         the message just sent is decremented — exact spelling required
         (case-insensitive; "heiße" counts, "heisse" does not), never
         below 1, and only for words missed more than once
         (js/db.js → Flashcards.creditWords). Runs in the background —
         it must never hold up the chat. */
      if (Flash) {
        Flash.onMessage(currentUser.email, activeTopic.id, q)
          .catch((err) => console.warn("[flashcards] reinforcement failed:", err));
      }
      /* Once the live ChatGPT tutor reply is in, harvest the misspelled
         German words from this turn into the user's flashcard deck
         (stored per user + topic; see js/db.js → Flashcards). Runs in
         the background — it must never hold up the chat. */
      if (Flash) {
        Flash.onTurn(currentUser.email, activeTopic.id, activeTopic.topic, {
          text: answer.text,
          source: answer.source,
          studentText: q,
          level: tutorLevel,
        }).catch((err) => console.warn("[flashcards] harvest failed:", err));
      }
    } else {
      tutorMessages.push({ role: "user", text: q });
      tutorMessages.push({ role: "assistant", text: answer.text });
      tutorMessages = tutorMessages.slice(-40);
    }
    tutorBusy = false;
    if (Speech && Speech.input) Speech.input.markIdle();
    tutorInput.focus();
  });

  /* Insert a German special character into the composer at the cursor
     (or at the end when the field is not focused). These sit in the same
     .chip row as before, next to the Clear button. */
  function insertCharacter(char) {
    const start = tutorInput.selectionStart ?? tutorInput.value.length;
    const end = tutorInput.selectionEnd ?? start;
    tutorInput.value =
      tutorInput.value.slice(0, start) + char + tutorInput.value.slice(end);
    const nextPos = start + char.length;
    tutorInput.focus();
    tutorInput.setSelectionRange(nextPos, nextPos);
  }
  $$(".tutor-quickrow .chip-insert").forEach((chip) =>
    chip.addEventListener("click", () => insertCharacter(chip.dataset.insert))
  );

  /* ================================================================
     Tutor voice (js/speech.js): output mute/speed, voice input,
     confidence hints and one short status line
     ================================================================ */
  const muteBtn = $("#tutorMute");
  const slowerBtn = $("#tutorSlower");
  const fasterBtn = $("#tutorFaster");
  const rateWordEl = $("#tutorRateWord");
  const soundMsgEl = $("#tutorSoundMsg");
  const tutorMic = $("#tutorMic");
  const tutorInputLang = $("#tutorInputLang");
  const tutorVoiceNote = $("#tutorVoiceNote");
  const tutorInputStatus = $("#tutorInputStatus");
  let soundMsgTimer = null;
  let voiceStatusTimer = null;
  let warnedNoVoice = false;
  const voiceSupported = !!(Speech && Speech.input && Speech.input.supported());

  function soundMessage(text) {
    soundMsgEl.textContent = text;
    clearTimeout(soundMsgTimer);
    soundMsgTimer = setTimeout(() => { soundMsgEl.textContent = ""; }, 5000);
  }

  function voiceStatus(text, opts) {
    if (!tutorInputStatus) return;
    opts = opts || {};
    tutorInputStatus.textContent = text || "";
    tutorInputStatus.classList.toggle("is-error", !!opts.error);
    clearTimeout(voiceStatusTimer);
    if (text && !opts.sticky) {
      voiceStatusTimer = setTimeout(() => {
        tutorInputStatus.textContent = "";
        tutorInputStatus.classList.remove("is-error");
      }, 6000);
    }
  }

  function restoreVoiceComposer() {
    tutorInput.value = voiceBefore;
    tutorInput.classList.remove("is-interim");
  }

  function fillVoiceComposer(text) {
    const base = voiceBefore.trim();
    const max = tutorInput.maxLength > 0 ? tutorInput.maxLength : 500;
    tutorInput.value = (base ? base + " " + text : text).slice(0, max);
  }

  function focusTutorSend() {
    const sendBtn = tutorForm.querySelector('button[type="submit"]');
    if (sendBtn) sendBtn.focus();
  }

  function submitTutorForm() {
    if (tutorBusy) return;
    if (typeof tutorForm.requestSubmit === "function") tutorForm.requestSubmit();
    else tutorForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  }

  function renderInputLang() {
    if (!Speech || !Speech.getInputLang || !tutorInputLang) return;
    const lang = Speech.getInputLang();
    const isDe = /^de/i.test(lang);
    const label = isDe ? "German" : "English";
    const other = isDe ? "English" : "German";
    tutorInputLang.textContent = "🎙️ Input: " + (isDe ? "DE" : "EN");
    tutorInputLang.title = "Voice input language: " + label + " — click to switch to " + other;
    tutorInputLang.setAttribute("aria-label", "Voice input language: " + label + ". Switch to " + other + ".");
  }

  function renderVoiceState(state) {
    if (!tutorMic) return;
    const listening = state === "listening";
    const requesting = state === "requesting";
    tutorMic.classList.toggle("is-listening", listening);
    tutorMic.classList.toggle("is-requesting", requesting);
    tutorMic.setAttribute("aria-pressed", String(listening || requesting));
    let label = "Speak your German";
    if (requesting) label = "Waiting for microphone permission";
    else if (listening) label = "Stop listening";
    else if (state === "processing") label = "Turning speech into text";
    tutorMic.textContent = listening ? "⏹" : "🎤";
    tutorMic.title = label;
    tutorMic.setAttribute("aria-label", label);
    if (requesting) voiceStatus("Allow the microphone…", { sticky: true });
    else if (listening) voiceStatus("Listening… Tap ⏹ to stop.", { sticky: true });
    else if (state === "processing") voiceStatus("Turning speech into text…", { sticky: true });
    else tutorInput.classList.remove("is-interim");
  }

  function handleVoiceCommand(cmd) {
    Speech.input.markIdle();
    tutorInput.classList.remove("is-interim");
    restoreVoiceComposer();
    if (cmd === "stop") {
      voiceStatus("");
      tutorInput.focus();
      return;
    }
    if (cmd === "send") {
      if (!tutorInput.value.trim()) {
        voiceStatus("Nothing to send yet. Type or speak a sentence first.", {});
        tutorInput.focus();
        return;
      }
      if (tutorBusy) {
        voiceStatus("The tutor is still answering. Please wait.", {});
        return;
      }
      voiceStatus("Sending…", {});
      submitTutorForm();
      return;
    }
    if (cmd === "again") {
      const bubbles = tutorLog.querySelectorAll(".bubble-bot.has-speak");
      const last = bubbles[bubbles.length - 1];
      const body = last && last.querySelector(".bubble-text");
      const btn = last && last.querySelector(".bubble-speak");
      if (last && body) Speech.speak(body.textContent, btn);
      else voiceStatus("No tutor answer to repeat yet.", {});
      tutorInput.focus();
      return;
    }
    if (cmd === "slower") {
      Speech.stepRate(-1);
      renderSoundControls();
      voiceStatus("Slower speed: " + Speech.rateWord() + ".", {});
      tutorInput.focus();
    }
  }

  function handleVoiceFinal(result) {
    tutorInput.classList.remove("is-interim");
    const cmd = Speech.rules.detectCommand(result.text);
    if (cmd) {
      handleVoiceCommand(cmd);
      return;
    }
    fillVoiceComposer(result.text);
    if (result.band === "review") {
      voiceStatus("I heard that — please check it before sending.", {});
      focusTutorSend();
      return;
    }
    if (Speech.getSettings().autoSend) {
      Speech.input.markIdle();
      voiceStatus("Voice text added. Sending…", {});
      submitTutorForm();
      return;
    }
    voiceStatus("Voice text added. Press Send when ready.", {});
    focusTutorSend();
  }

  function renderSoundControls() {
    if (!Speech) return;
    const on = Speech.isEnabled();
    muteBtn.textContent = on ? "🔊 Voice: ON" : "🔇 Voice: OFF";
    muteBtn.setAttribute("aria-pressed", String(on));
    muteBtn.title = on ? "Turn the tutor's voice off" : "Turn the tutor's voice on";
    rateWordEl.textContent = Speech.rateWord() + " speed";
  }

  if (Speech) {
    Speech.setStatusHandler(soundMessage);
    Speech.onVoicesReady((hasVoice, count) => {
      renderSoundControls();
      /* Chrome fills its voice list late, so wait for a non-empty list. */
      if (count > 0 && !hasVoice && !warnedNoVoice) {
        warnedNoVoice = true;
        soundMessage("No German voice installed — answers can't be read aloud.");
      }
    });

    /* Voice input: mic button, interim composer text, mic status line. */
    if (voiceSupported) {
      tutorMic.disabled = true; // wait for saved settings before listening
      Speech.input.setHandlers({
        onState: renderVoiceState,
        onInterim: (text) => {
          const base = voiceBefore.trim();
          const max = tutorInput.maxLength > 0 ? tutorInput.maxLength : 500;
          tutorInput.value = (base ? base + " " + text : text).slice(0, max);
          tutorInput.classList.add("is-interim");
        },
        onFinal: handleVoiceFinal,
        onError: (info) => {
          restoreVoiceComposer();
          const soft = info && (info.code === "no-speech" || info.code === "low-confidence" || info.code === "aborted");
          voiceStatus(
            (info && info.message) || "Voice input failed. Try again or type it.",
            { error: !soft }
          );
          tutorInput.focus();
        },
        onCancel: () => {
          if (suppressVoiceRestore) {
            tutorInput.classList.remove("is-interim");
          } else {
            restoreVoiceComposer();
            voiceStatus("");
            tutorInput.focus();
          }
        },
      });
      tutorMic.addEventListener("click", () => {
        if (tutorMic.disabled) return;
        const state = Speech.input.getState();
        if (state === "requesting" || state === "listening" || state === "processing") {
          Speech.input.stop();
          return;
        }
        voiceBefore = tutorInput.value;
        tutorInput.classList.remove("is-interim");
        Speech.input.start();
      });
      tutorInputLang.addEventListener("click", () => {
        if (!Speech || !Speech.input) return;
        if (Speech.input.isActive()) Speech.input.cancel();
        const next = /^de/i.test(Speech.getInputLang()) ? "en-US" : "de-DE";
        Speech.setInputLang(next);
        renderInputLang();
        voiceStatus("Voice input language: " + (/^de/i.test(next) ? "German." : "English."), {});
        tutorInput.focus();
      });
      tutorInput.addEventListener("input", () => {
        if (Speech.input.getState() === "review") Speech.input.markIdle();
        tutorInput.classList.remove("is-interim");
      });
    } else {
      tutorMic.hidden = true;
      tutorInputLang.hidden = true;
      tutorVoiceNote.hidden = true;
      voiceStatus("Voice input needs Chrome, Edge, or Safari. You can keep typing.", { sticky: true });
    }

    Speech.init().then(() => {
      renderSoundControls();
      renderInputLang();
      if (voiceSupported) tutorMic.disabled = false;
    });

    muteBtn.addEventListener("click", () => {
      Speech.setEnabled(!Speech.isEnabled());
      renderSoundControls();
    });
    slowerBtn.addEventListener("click", () => {
      Speech.stepRate(-1);
      renderSoundControls();
    });
    fasterBtn.addEventListener("click", () => {
      Speech.stepRate(1);
      renderSoundControls();
    });
    /* Hide output controls when speech synthesis is missing. Input
       language stays available if speech recognition exists. */
    if (typeof window.speechSynthesis === "undefined") {
      [muteBtn, slowerBtn, fasterBtn, rateWordEl].forEach((el) => { if (el) el.hidden = true; });
    }
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        Speech.stop();
        if (Speech.input) Speech.input.cancel();
      }
    });
  } else {
    $$(".tutor-soundrow").forEach((el) => (el.hidden = true));
    if (tutorMic) tutorMic.hidden = true;
    if (tutorInputLang) tutorInputLang.hidden = true;
    if (tutorVoiceNote) tutorVoiceNote.hidden = true;
  }

  /* Clear history: per-topic when a topic is selected, else the general chat */
  $("#tutorClear").addEventListener("click", async () => {
    if (Speech) Speech.stop();
    if (Speech && Speech.input) Speech.input.cancel();
    const activeTopic = findTopic(currentTopicId);
    tutorLog.innerHTML = "";
    if (activeTopic && DB && currentUser) {
      const updated = await DB.UserTopics.clearHistory(currentUser.email, activeTopic.id);
      activeTopic.history = updated?.history ?? [];
      activeTopic.visited = updated ? updated.visited : activeTopic.visited; // clears to false
      renderTopicSelect(); // drop the ✓ from the option
      addTopicStarter(activeTopic);
    } else {
      tutorMessages = [];
      addBubble(tutorLog, "Guten Tag! 🇩🇪 Ich bin Herr Grün, dein Deutschlehrer. Wie geht es dir heute?", "bot");
    }
    tutorInput.focus();
  });

  /* Switching topics opens that topic's (saved) conversation, and points
     the Flashcards tab at the same topic — one shared dropdown above the
     Chat and Flashcards tabs drives both. */
  topicSelect.addEventListener("change", async () => {
    if (Speech) Speech.stop();
    if (Speech && Speech.input) Speech.input.cancel();
    currentTopicId = topicSelect.value ? Number(topicSelect.value) : null;
    await showTopicView();
    if (Flash) Flash.setTopic(currentTopicId);
  });

  /* ================================================================
     My Tutor tabs: Chat ↔ Flashcards
     ================================================================ */
  function showTutorTab(which) {
    if (Speech) Speech.stop(); // no voice from the tab you just left
    if (Speech && Speech.input) Speech.input.cancel();
    const isChat = which === "chat";
    $("#tutorTabChat").classList.toggle("is-active", isChat);
    $("#tutorTabFlash").classList.toggle("is-active", !isChat);
    $("#tutorTabChat").setAttribute("aria-selected", String(isChat));
    $("#tutorTabFlash").setAttribute("aria-selected", String(!isChat));
    $("#tutorChatPane").hidden = !isChat;
    $("#tutorFlashPane").hidden = isChat;
  }
  $$(".tutor-tab").forEach((tab) =>
    tab.addEventListener("click", () => showTutorTab(tab.dataset.tutorTab))
  );

  /* Hero flashcard CTA jumps into My Tutor with the Flashcards tab open. */
  $("#heroFlashCta").addEventListener("click", () => showTutorTab("flashcards"));
})();
