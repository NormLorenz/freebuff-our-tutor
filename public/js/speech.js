/**
 * speech.js — GutenTag sound layer (voice output + voice input)
 *
 * Phase 1 (output): reads tutor answers aloud with the browser's own
 * speech synthesis (window.speechSynthesis) and a German (de-DE) voice.
 * Phase 2 (input): turns the learner's speech into text with the browser's
 * SpeechRecognition. No app key and no audio stored by GutenTag.
 *
 *   SpeechRules     — German text clean-up, spoken commands, confidence
 *   SpeechOutput    — speak, stop, mute, rate, voice choice
 *   SpeechInput     — listen, interim/final transcript, states, errors
 *
 * Preferences live in one `settings` row ({ key: "speech", value: {…} }):
 * outputEnabled, rate, voiceURI, inputEnabled, autoSend, inputLang and
 * consentAt. They survive a reload.
 *
 * Exposed as window.GutenSpeech. Loaded after js/tutor.js and before
 * js/main.js; main.js owns all the DOM wiring.
 */
(function () {
  "use strict";

  const SETTINGS_KEY = "speech";
  const RATE_MIN = 0.7;
  const RATE_MAX = 1.2;
  const RATE_STEP = 0.1;

  const DEFAULTS = {
    outputEnabled: true,
    rate: 0.9, // A1–A2 default
    voiceURI: null,
    speakEnglish: false,
    engine: "browser",
    inputEnabled: false,
    autoPlay: false,
    autoSend: false,
    inputLang: "de-DE",
    consentAt: null,
  };

  let settings = { ...DEFAULTS };
  let ready = null; // promise from init()
  let statusHandler = null;

  function notify(message) {
    if (typeof statusHandler === "function") statusHandler(message);
  }

  /* ---------------- Text rules ---------------- */

  /* Small word lists for the "is this sentence English?" test. Ambiguous
   * words that exist in both languages (was, hat, in, am) are left out.  */
  const EN_WORDS = new Set([
    "the", "a", "an", "is", "are", "were", "you", "your", "yours", "what",
    "and", "to", "of", "it", "its", "do", "does", "did", "today", "this",
    "that", "with", "for", "from", "have", "has", "had", "can", "could",
    "would", "should", "try", "tell", "me", "my", "one", "please", "here",
    "there", "they", "we", "he", "she", "i", "not", "yes", "no", "hello",
    "thanks", "thank", "bye", "about", "because", "write", "say", "says",
    "like", "want", "need", "use", "translate", "note", "notes", "means",
    "question", "answer", "sentence", "word", "words",
  ]);

  const DE_WORDS = new Set([
    "ich", "du", "er", "sie", "es", "wir", "ihr", "der", "die", "das", "den",
    "dem", "des", "ein", "eine", "einen", "einem", "einer", "ist", "sind",
    "bist", "bin", "und", "nicht", "wie", "was", "wo", "wer", "wann", "warum",
    "bitte", "danke", "heißt", "heiße", "heissen", "geht", "habe", "hast",
    "haben", "möchte", "möchten", "kann", "können", "sehr", "gut", "schön",
    "auch", "noch", "mit", "für", "von", "zu", "im", "auf", "aus", "bei",
    "nach", "über", "unter", "aber", "oder", "wenn", "dann", "jetzt", "heute",
    "gern", "gerne", "mal", "doch", "ja", "nein", "sprechen", "schreiben",
    "lesen", "üben", "deutsch", "deutschlehrer", "tag", "hallo", "tschüss",
    "wiedersehen", "morgen", "guten", "satz", "wörter", "wort",
  ]);

  /* Marker that replaces a link, so the whole sentence around it can be
   * dropped instead of leaving a spoken fragment like "com".          */
  const LINK = "\u0000";

  /* Remove markdown symbols, list markers and quoting marks. */
  function stripMarkup(line) {
    return String(line || "")
      .replace(/https?:\/\/\S+|www\.\S+/gi, " " + LINK + " ")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/\*\*|__|~~|\*|_|>|#/g, " ")
      .replace(/^\s*(?:[-•·▪◦►]|\d+[.)])\s+/, "")
      .replace(/\s{2,}/g, " ")
      .trim();
  }

  /* Drop emoji and variation selectors — they must not be read aloud. */
  function stripEmoji(text) {
    try {
      return String(text)
        .replace(/\p{Extended_Pictographic}/gu, " ")
        .replace(/[\uFE0F\u200D\u20E3]/g, " ");
    } catch (_) {
      return String(text);
    }
  }

  /* Move parenthesised English translations out of the spoken text. */
  function pullEnglishNotes(line) {
    const notes = [];
    const rest = String(line).replace(/\(([^()]*)\)/g, (_, inner) => {
      const note = inner.trim();
      if (note) notes.push(note);
      return " ";
    });
    return { rest, notes };
  }

  function splitSentences(line) {
    return (String(line).match(/[^.!?…]+[.!?…]*/g) || [])
      .map((s) => s.trim())
      .filter(Boolean);
  }

  /* Sentences that must never be spoken: links, paths, JSON. */
  function isNonSpeech(sentence) {
    return (
      sentence.includes(LINK) ||
      /https?:\/\//i.test(sentence) ||
      /\bwww\./i.test(sentence) ||
      /[{}[\]]/.test(sentence) ||
      /(^|\s)[A-Za-z]:\\/.test(sentence) ||
      /\/(api|js|css|images|public)\//i.test(sentence)
    );
  }

  /* Light heuristic: a sentence with English function words and no German
   * ones (and no umlaut or ß) counts as English. */
  function isEnglish(sentence) {
    if (/[äöüß]/i.test(sentence)) return false;
    const words = String(sentence).toLowerCase().match(/\p{L}+/gu) || [];
    if (!words.length) return false;
    let en = 0;
    let de = 0;
    for (const word of words) {
      if (EN_WORDS.has(word)) en++;
      else if (DE_WORDS.has(word)) de++;
    }
    return en > de;
  }

  /* Expand a few abbreviations that would otherwise be read letter by
   * letter. Kept deliberately small — see SOUND-BLUEPRINT.md §7.3.     */
  function expandAbbreviations(sentence) {
    return String(sentence)
      .replace(/\bz\.\s?B\./g, "zum Beispiel")
      .replace(/\busw\./gi, "und so weiter")
      .replace(/\bNr\./g, "Nummer")
      .replace(/\bStr\./g, "Straße");
  }

  /* Split a tutor reply into the German sentences to speak and the
   * English notes to keep silent. Returns { german[], english[] }.     */
  function extractGerman(text) {
    const german = [];
    const english = [];
    for (const rawLine of String(text || "").split(/\r?\n/)) {
      if (!rawLine.trim()) continue;
      const line = stripEmoji(stripMarkup(rawLine)).replace(/\s{2,}/g, " ").trim();
      if (!line) continue;

      /* "Tipp:" lines are English notes, never spoken. */
      if (/^tipp\b/i.test(line)) {
        const note = line.replace(/^tipp\s*[:—–-]?\s*/i, "").trim();
        if (note) english.push(note);
        continue;
      }

      const { rest, notes } = pullEnglishNotes(line);
      for (const note of notes) {
        const clean = stripEmoji(stripMarkup(note)).trim();
        if (clean) english.push(clean);
      }
      if (!rest.trim()) continue;

      for (const sentence of splitSentences(rest)) {
        if (isNonSpeech(sentence)) continue;
        if (isEnglish(sentence)) english.push(sentence);
        else german.push(sentence);
      }
    }
    return { german, english };
  }

  /* Clean a final voice transcript without rewriting the learner's
   * spelling. Umlauts and ß stay as recognized; only sentence starts,
   * a missing full stop and hesitation fillers are touched.            */
  function cleanupTranscript(text) {
    let clean = String(text || "").replace(/\s+/g, " ").trim();
    if (!clean) return "";

    /* Drop hesitation sounds. "Also" stays in longer sentences because
     * it is also a real connector.                                    */
    clean = clean
      .replace(/(^|\s)(?:äh+|ähm+)\b[,.]?/gi, " ")
      .replace(/\s+/g, " ")
      .replace(/^[,;:.\s]+/, "")
      .trim();
    if (!clean) return "";
    const words = clean.split(/\s+/);
    const withoutAlso = words.filter((w) => !/^also[,.]?$/i.test(w));
    if (withoutAlso.length && words.length - withoutAlso.length === 1 && withoutAlso.length <= 4) {
      clean = withoutAlso.join(" ");
    }

    try {
      clean = clean.replace(/(^|[.!?…]\s+)(\p{Ll})/gu, (m, sep, ch) => sep + ch.toUpperCase());
    } catch (_) {
      clean = clean.charAt(0).toUpperCase() + clean.slice(1);
    }
    if (!/[.!?…]$/.test(clean)) clean += ".";
    return clean;
  }

  /* Spoken commands match the whole final transcript, not a word inside
   * a normal sentence. See SOUND-BLUEPRINT.md §6.2.                   */
  function normalizeCommand(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/[.,!?;:…„“"‚‘’()]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  const SPOKEN_COMMANDS = {
    senden: "send",
    send: "send",
    stopp: "stop",
    stop: "stop",
    nochmal: "again",
    "noch mal": "again",
    again: "again",
    langsamer: "slower",
    slower: "slower",
  };

  function detectCommand(text) {
    return SPOKEN_COMMANDS[normalizeCommand(text)] || null;
  }

  /* Recognition confidence stays separate from the tutor's correction.
   * Low/medium bands never count as a learner mistake.                 */
  function classifyConfidence(confidence) {
    if (typeof confidence !== "number" || !Number.isFinite(confidence)) return "high";
    if (confidence < 0.45) return "low";
    if (confidence < 0.75) return "review";
    return "high";
  }

  /* ---------------- Voices ---------------- */

  let voices = [];
  let voiceReadyHandler = null;

  function refreshVoices() {
    const synthLocal = window.speechSynthesis;
    voices = (synthLocal && typeof synthLocal.getVoices === "function"
      ? synthLocal.getVoices()
      : []) || [];
    if (typeof voiceReadyHandler === "function") voiceReadyHandler(hasGermanVoice(), voices.length);
    return voices;
  }

  function germanVoices() {
    return voices.filter((v) => /^de([-_]|$)/i.test(v.lang || ""));
  }

  /* The stored voice wins; if it is gone, use the first German voice. */
  function pickVoice() {
    const german = germanVoices();
    if (!german.length) return null;
    const stored = settings.voiceURI;
    if (stored) {
      const chosen = german.find((v) => v.voiceURI === stored);
      if (chosen) return chosen;
    }
    return german[0];
  }

  function hasGermanVoice() {
    return !!pickVoice();
  }

  /* ---------------- Settings ---------------- */

  function clampRate(rate) {
    const n = Number(rate);
    if (!Number.isFinite(n)) return DEFAULTS.rate;
    return Math.min(RATE_MAX, Math.max(RATE_MIN, Math.round(n * 10) / 10));
  }

  async function persist() {
    const DB = window.GutenDB;
    if (!DB || !DB.Settings) return;
    try {
      await DB.Settings.set(SETTINGS_KEY, { ...settings });
    } catch (_) {
      /* Preferences are best-effort; sound must still work without them. */
    }
  }

  /* Load the saved preferences once. A first run writes the defaults so
   * the row exists and later reads have one shape.                      */
  function init() {
    if (ready) return ready;
    ready = (async () => {
      const DB = window.GutenDB;
      if (DB && DB.Settings) {
        try {
          const saved = await DB.Settings.get(SETTINGS_KEY);
          if (saved && typeof saved === "object") {
            settings = {
              ...DEFAULTS,
              ...saved,
              rate: clampRate(saved.rate),
              inputLang: normalizeInputLang(saved.inputLang),
            };
            /* Fill fields added after an older (Phase 1) settings row. */
            if (Object.keys(DEFAULTS).some((key) => !(key in saved))) {
              await DB.Settings.set(SETTINGS_KEY, { ...settings });
            }
          } else {
            await DB.Settings.set(SETTINGS_KEY, { ...settings });
          }
        } catch (_) {
          /* Keep the in-memory defaults. */
        }
      }
      refreshVoices();
      const synthLocal = window.speechSynthesis;
      if (synthLocal && typeof synthLocal.addEventListener === "function") {
        /* Chrome fills its voice list late. */
        synthLocal.addEventListener("voiceschanged", refreshVoices);
      }
      return getSettings();
    })();
    return ready;
  }

  function getSettings() {
    const {
      outputEnabled, rate, voiceURI, speakEnglish, engine,
      inputEnabled, autoPlay, autoSend, inputLang, consentAt,
    } = settings;
    return {
      outputEnabled, rate, voiceURI, speakEnglish, engine,
      inputEnabled, autoPlay, autoSend, inputLang, consentAt,
    };
  }

  /* ---------------- Speaking ---------------- */

  let session = 0; // guards the sentence chain against a late callback
  let activeButton = null;

  function synthApi() {
    return window.speechSynthesis || null;
  }

  function setButton(button, playing) {
    if (!button) return;
    button.textContent = playing ? "⏹" : "🔊";
    button.setAttribute("aria-pressed", String(!!playing));
    button.title = playing ? "Stop reading this answer" : "Play this answer in German";
    button.classList.toggle("is-playing", !!playing);
  }

  function stop() {
    session++;
    const synthLocal = synthApi();
    if (synthLocal) {
      try { synthLocal.cancel(); } catch (_) { /* ok */ }
    }
    if (activeButton) setButton(activeButton, false);
    activeButton = null;
  }

  /* Speak one tutor reply. Only the German sentences are read, one
   * utterance per sentence, so one bad sentence cannot stop the rest.   */
  function speak(text, button) {
    const synthLocal = synthApi();
    if (!synthLocal || typeof window.SpeechSynthesisUtterance !== "function") {
      notify("This browser cannot read text aloud. The answer is above.");
      return false;
    }
    if (!settings.outputEnabled) {
      notify("Voice is off. Press “Voice: ON” to hear the answers.");
      return false;
    }

    const voice = pickVoice();
    if (!voice) {
      notify("No German voice on this device. The answer is still here to read.");
      return false;
    }

    const { german } = extractGerman(text);
    if (!german.length) {
      notify("This answer has no German text to read.");
      return false;
    }

    stop();
    const mine = ++session;
    activeButton = button || null;
    setButton(activeButton, true);

    let index = 0;
    const finish = () => {
      if (mine !== session) return;
      setButton(activeButton, false);
      activeButton = null;
    };
    const next = () => {
      if (mine !== session) return;
      if (index >= german.length) { finish(); return; }
      const sentence = expandAbbreviations(german[index++]);
      const utterance = new window.SpeechSynthesisUtterance(sentence);
      utterance.lang = voice.lang || "de-DE";
      utterance.voice = voice;
      utterance.rate = settings.rate;
      utterance.pitch = 1;
      utterance.onend = next;
      utterance.onerror = next; // skip the bad sentence, keep the rest
      try {
        synthLocal.speak(utterance);
      } catch (_) {
        next();
      }
    };
    next();
    return true;
  }

  /* Speaker button behaviour: start, or stop when it is already reading. */
  function toggle(text, button) {
    if (activeButton && activeButton === button) {
      stop();
      return false;
    }
    return speak(text, button);
  }

  /* ---------------- Voice input ---------------- */

  const INPUT_SILENCE_MS = 3000;
  const INPUT_MAX_MS = 30000;

  let recognition = null;
  let inputState = "idle";
  let inputHandlers = {};
  let inputRun = 0;
  let silenceTimer = null;
  let hardTimer = null;
  let manualStop = false;
  let finalText = "";
  let interimText = "";
  let confSum = 0;
  let confWeight = 0;

  function isInputSupported() {
    return typeof window !== "undefined" &&
      !!(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  function normalizeInputLang(lang) {
    return /^en([-_]|$)/i.test(String(lang || "")) ? "en-US" : "de-DE";
  }

  function emitInputState(state, detail) {
    inputState = state;
    if (typeof inputHandlers.onState === "function") {
      try { inputHandlers.onState(state, detail); } catch (_) { /* UI must not break sound */ }
    }
  }

  function emitInputError(info) {
    if (typeof inputHandlers.onError === "function") {
      try { inputHandlers.onError(info); } catch (_) { /* ok */ }
    }
  }

  function emitInputInterim(text) {
    if (typeof inputHandlers.onInterim === "function") {
      try { inputHandlers.onInterim(text); } catch (_) { /* ok */ }
    }
  }

  function emitInputFinal(result) {
    if (typeof inputHandlers.onFinal === "function") {
      try { inputHandlers.onFinal(result); } catch (_) { /* ok */ }
    }
  }

  function emitInputCancel(detail) {
    if (typeof inputHandlers.onCancel === "function") {
      try { inputHandlers.onCancel(detail); } catch (_) { /* ok */ }
    }
  }

  function clearInputTimers() {
    if (silenceTimer) { clearTimeout(silenceTimer); silenceTimer = null; }
    if (hardTimer) { clearTimeout(hardTimer); hardTimer = null; }
  }

  function armSilenceTimer() {
    if (silenceTimer) clearTimeout(silenceTimer);
    silenceTimer = setTimeout(() => {
      if (recognition && inputState === "listening") {
        try { recognition.stop(); } catch (_) { /* ok */ }
      }
    }, INPUT_SILENCE_MS);
  }

  /* Voice input turns on only after the browser grants the microphone.
   * Save the preference and the UTC consent time in the speech row.    */
  function markInputConsent() {
    let changed = false;
    if (!settings.inputEnabled) {
      settings.inputEnabled = true;
      changed = true;
    }
    if (!settings.consentAt) {
      settings.consentAt = new Date().toISOString();
      changed = true;
    }
    if (changed) persist();
  }

  function describeInputError(code) {
    switch (code) {
      case "not-allowed":
      case "service-not-allowed":
        return { code, message: "Microphone is blocked. Allow it in your browser, or keep typing." };
      case "audio-capture":
        return { code, message: "No microphone found. You can keep typing." };
      case "no-speech":
        return { code, message: "I didn't hear anything. Try again or type it." };
      case "network":
        return { code, message: "Speech needs a network. Try again or type." };
      case "language-not-supported":
        return { code, message: "Voice input does not support this language. You can keep typing." };
      default:
        return { code: code || "unknown", message: "Voice input failed. Try again or type it." };
    }
  }

  function startInput() {
    if (!isInputSupported()) {
      const info = {
        code: "unsupported",
        message: "Voice input needs Chrome, Edge, or Safari. You can keep typing.",
      };
      emitInputState("error", { error: info.code });
      emitInputError(info);
      return false;
    }
    if (inputState === "requesting" || inputState === "listening" || inputState === "processing") {
      return false;
    }

    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    let rec;
    try {
      rec = new Ctor();
    } catch (_) {
      const info = { code: "start-failed", message: "Voice input could not start. You can keep typing." };
      emitInputState("error", { error: info.code });
      emitInputError(info);
      return false;
    }

    inputRun++;
    const mine = inputRun;
    let finished = false;
    recognition = rec;
    manualStop = false;
    finalText = "";
    interimText = "";
    confSum = 0;
    confWeight = 0;

    rec.lang = normalizeInputLang(settings.inputLang);
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;

    const finish = (errorCode) => {
      if (mine !== inputRun || finished) return;
      finished = true;
      inputRun++; // ignore any later callbacks from this recognition
      clearInputTimers();
      recognition = null;

      if (errorCode) {
        const info = describeInputError(errorCode);
        emitInputState("error", { error: errorCode });
        emitInputError(info);
        return;
      }

      const raw = (finalText || interimText || "").trim();
      if (!raw) {
        if (manualStop) {
          emitInputState("idle");
          emitInputCancel({ reason: "manual" });
        } else {
          const info = describeInputError("no-speech");
          emitInputState("error", { error: "no-speech" });
          emitInputError(info);
        }
        return;
      }

      const cleaned = cleanupTranscript(raw);
      const confidence = confWeight > 0 ? confSum / confWeight : 1;
      const band = classifyConfidence(confidence);
      if (band === "low") {
        const info = {
          code: "low-confidence",
          message: "I didn't catch that. Try again or type it.",
        };
        emitInputState("error", { error: "low-confidence" });
        emitInputError(info);
        return;
      }
      emitInputState("review");
      emitInputFinal({ raw, text: cleaned, confidence, band });
    };

    rec.onstart = () => {
      if (mine !== inputRun || finished) return;
      markInputConsent();
      emitInputState("listening");
      armSilenceTimer();
      if (hardTimer) clearTimeout(hardTimer);
      hardTimer = setTimeout(() => {
        if (recognition && inputState === "listening") {
          try { recognition.stop(); } catch (_) { /* ok */ }
        }
      }, INPUT_MAX_MS);
    };

    rec.onresult = (event) => {
      if (mine !== inputRun || finished) return;
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const alt = result && result[0];
        const chunk = alt && typeof alt.transcript === "string" ? alt.transcript : "";
        if (!chunk) continue;
        if (result.isFinal) {
          const c = alt && typeof alt.confidence === "number" && alt.confidence > 0 ? alt.confidence : null;
          if (c !== null) {
            const weight = Math.max(chunk.trim().length, 1);
            confSum += c * weight;
            confWeight += weight;
          }
          finalText = (finalText + " " + chunk).trim();
        } else {
          interim = (interim + " " + chunk).trim();
        }
      }
      interimText = interim;
      if (finalText || interimText) {
        armSilenceTimer();
        emitInputInterim((finalText + " " + interimText).trim());
      }
    };

    rec.onerror = (event) => {
      if (mine !== inputRun || finished) return;
      const code = event && event.error ? event.error : "unknown";
      if (code === "aborted") {
        finished = true;
        inputRun++;
        clearInputTimers();
        recognition = null;
        emitInputState("idle");
        emitInputCancel({ reason: "aborted" });
        return;
      }
      finish(code);
    };

    rec.onend = () => {
      if (mine !== inputRun || finished) return;
      finish(null);
    };

    emitInputState("requesting");
    try {
      rec.start();
    } catch (_) {
      finished = true;
      inputRun++;
      clearInputTimers();
      recognition = null;
      const info = { code: "start-failed", message: "Voice input could not start. You can keep typing." };
      emitInputState("error", { error: info.code });
      emitInputError(info);
      return false;
    }
    return true;
  }

  function stopInput() {
    if (!recognition) {
      if (inputState !== "idle") emitInputState("idle");
      return;
    }
    if (inputState === "requesting") {
      cancelInput();
      return;
    }
    manualStop = true;
    clearInputTimers();
    emitInputState("processing");
    try {
      recognition.stop();
    } catch (_) {
      cancelInput();
    }
  }

  function cancelInput() {
    const wasActive =
      !!recognition ||
      inputState === "requesting" ||
      inputState === "listening" ||
      inputState === "processing";
    inputRun++;
    clearInputTimers();
    const rec = recognition;
    recognition = null;
    manualStop = false;
    if (rec) {
      try { rec.abort(); } catch (_) { /* ok */ }
    }
    if (inputState !== "idle") emitInputState("idle");
    if (wasActive) emitInputCancel({ reason: "cancel" });
  }

  function setInputHandlers(handlers) {
    inputHandlers = handlers && typeof handlers === "object" ? handlers : {};
  }

  function getInputState() {
    return inputState;
  }

  function isInputActive() {
    return !!recognition ||
      inputState === "requesting" ||
      inputState === "listening" ||
      inputState === "processing";
  }

  function markInputIdle() {
    if (inputState === "review" || inputState === "error") emitInputState("idle");
  }

  /* ---------------- Preferences API ---------------- */

  function isEnabled() {
    return !!settings.outputEnabled;
  }

  function setEnabled(enabled) {
    settings.outputEnabled = !!enabled;
    if (!settings.outputEnabled) stop();
    persist();
    return settings.outputEnabled;
  }

  function getRate() {
    return settings.rate;
  }

  function setRate(rate) {
    settings.rate = clampRate(rate);
    stop(); // the next playback uses the new rate
    persist();
    return settings.rate;
  }

  function isInputEnabled() {
    return !!settings.inputEnabled;
  }

  function setInputEnabled(enabled) {
    settings.inputEnabled = !!enabled;
    if (!settings.inputEnabled) cancelInput();
    persist();
    return settings.inputEnabled;
  }

  function getInputLang() {
    return normalizeInputLang(settings.inputLang);
  }

  function setInputLang(lang) {
    const next = normalizeInputLang(lang);
    if (next === normalizeInputLang(settings.inputLang)) return next;
    if (isInputActive()) cancelInput();
    settings.inputLang = next;
    persist();
    return settings.inputLang;
  }

  function stepRate(direction) {
    return setRate(settings.rate + (direction < 0 ? -RATE_STEP : RATE_STEP));
  }

  /* "Slower / Normal / Faster" for the chips — never a raw number. */
  function rateWord(rate = settings.rate) {
    if (rate <= 0.8) return "Slow";
    if (rate >= 1.05) return "Fast";
    return "Normal";
  }

  function setStatusHandler(fn) {
    statusHandler = typeof fn === "function" ? fn : null;
  }

  function onVoicesReady(fn) {
    voiceReadyHandler = typeof fn === "function" ? fn : null;
  }

  window.GutenSpeech = {
    init,
    speak,
    toggle,
    stop,
    isEnabled,
    setEnabled,
    getRate,
    setRate,
    stepRate,
    rateWord,
    isInputEnabled,
    setInputEnabled,
    getInputLang,
    setInputLang,
    hasGermanVoice,
    getSettings,
    setStatusHandler,
    onVoicesReady,
    input: {
      supported: isInputSupported,
      start: startInput,
      stop: stopInput,
      cancel: cancelInput,
      getState: getInputState,
      isActive: isInputActive,
      setHandlers: setInputHandlers,
      markIdle: markInputIdle,
    },
    rules: {
      extractGerman,
      expandAbbreviations,
      isEnglish,
      splitSentences,
      cleanupTranscript,
      normalizeCommand,
      detectCommand,
      classifyConfidence,
    },
  };
})();
