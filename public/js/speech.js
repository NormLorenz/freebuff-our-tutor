/**
 * speech.js — GutenTag sound layer (voice output)
 *
 * Reads tutor answers aloud with the browser's own speech synthesis
 * (window.speechSynthesis) and a German (de-DE) voice. No key, no network,
 * no audio stored — see SOUND-BLUEPRINT.md, Phase 1.
 *
 *   SpeechRules     — turn a tutor reply into the German sentences to speak
 *   SpeechOutput    — speak, stop, mute, rate, voice choice
 *
 * Preferences live in one `settings` row ({ key: "speech", value: {…} }):
 * outputEnabled, rate, voiceURI. They survive a reload.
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
            settings = { ...DEFAULTS, ...saved, rate: clampRate(saved.rate) };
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
    const { outputEnabled, rate, voiceURI, speakEnglish, engine } = settings;
    return { outputEnabled, rate, voiceURI, speakEnglish, engine };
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
      notify("Voice is off. Press “Voice on” to hear the answers.");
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
    hasGermanVoice,
    getSettings,
    setStatusHandler,
    onVoicesReady,
    rules: { extractGerman, expandAbbreviations, isEnglish, splitSentences },
  };
})();
