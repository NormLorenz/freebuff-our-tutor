# AI German Tutor — Sound Harness Blueprint — Version 1.0

**Purpose:** Add sound to GutenTag — the learner speaks German and is understood (voice input), and the tutor speaks its German replies aloud (listen output). The sound layer controls what reaches the ears and what gets stored.

**Status:** Design document. Nothing here is built yet. This plan works with the app as it is today. It does not depend on any other blueprint, and it repeats none of their changes.

---

## 1. Goals

The sound layer should:

- Let the learner speak instead of type, in the tutor chat and in the flashcard deck.
- Let the learner hear the tutor's German, one sentence at a time, on demand or automatically.
- Keep transcription confidence separate from the tutor's correction. A speech-recognition mistake is not a learner mistake.
- Work in two tiers: a free in-browser tier (no key, no cost) and a server tier (better German recognition and voice quality) behind the existing `/api/*` proxy.
- Degrade cleanly. No microphone, no key, no network — the text tutor still works.
- Store no audio. Store transcripts and small metrics only.
- Require no build step and no npm dependencies, like the rest of the site.

## 2. Non-goals for Version 1

- Real-time streaming conversation (duplex, interruptible, like a phone call).
- Pronunciation scoring with phoneme accuracy, accent feedback, or a fluency score.
- Recording, uploading, or sharing audio files.
- Offline speech recognition.
- Multiple tutors or multiple voices per answer.

These can come later, after the simple loop (speak → transcribe → existing chat → speak reply) is proven.

---

## 3. Where sound fits in the current app

The app is plain browser scripts loaded in order, plus Vercel functions. Sound attaches to existing seams — no rewrite is needed.

| Existing piece | File | How sound attaches |
|---|---|---|
| Tutor composer + submit handler | `public/index.html` (`#tutorForm`, `#tutorInput`), `public/js/main.js` (`tutorForm.addEventListener("submit", …)`) | The mic fills `#tutorInput` and then calls the same submit path. One code path for typed and spoken input. |
| Tutor reply | `public/js/tutor.js` → `GutenTutor.reply()` | A speaker button on each tutor bubble plays the German part of `answer.text`. |
| Openers / offline practice | `public/js/tutor.js` → `offlineReply()` | The same speech output path works in practice mode. |
| Misspelling harvest | `public/js/tutor.js` → `extractMisspellings()` | Sound adds a second harvest source: the learner's spoken sentence. |
| Flashcards | `public/js/flashcards.js`, `public/js/db.js` → `Flashcards` | A speaker button on the card front plays the German word; a mic button lets the learner say it ("say it" recall). |
| Server proxy | `api/_lib/openai-proxy.js`, `api/chat.js`, `api/tutor.js`, `server.js` | New `/api/speech/*` endpoints reuse the same per-IP rate limit, body limit, and `501 not_configured` contract. |
| Local state | `public/js/db.js` (`GutenTagDB`, Dexie v6) | Dexie v7 adds a `speech` settings row and small per-card speech fields. No audio blobs. |

The app already has the vocabulary for this: the hero says *"Speak from lesson one — pronunciation coaching included"*, the Chat tab is labelled `Chat 🎙️`, and the README TODO says *"Provide both spoken and listen capabilities to the tutor."* This blueprint makes those claims true.

### 3.1 Scope boundary

This blueprint adds sound only. It does not change:

- The tutor prompt, or the way `GutenTutor.reply()` answers.
- How an answer is judged, praised, or corrected.
- How `misses`, flashcard credit, levels, topics, or history work. Sound reads and writes the same fields the app writes today, plus the small speech fields in §9.
- Any stored learner profile, lesson plan, or progress structure.
- Any API route that exists today. The two new speech routes (§10) are additions.

If another blueprint proposes a change to those areas, that change is not part of this plan and must land on its own.

---

## 4. Two engines, one interface

| Concern | Tier A — browser (default) | Tier B — server (optional) |
|---|---|---|
| Voice input | `SpeechRecognition` / `webkitSpeechRecognition`, `lang = "de-DE"` | `POST /api/speech/transcribe` → Deepgram pre-recorded transcription, `language: "de"` |
| Voice output | `speechSynthesis` with a `de-DE` voice | `POST /api/speech/speak` → Deepgram Aura German voice, returns audio |
| Cost | Free | Metered per minute / per character |
| Key | None | `DEEPGRAM_API_KEY` on the server only |
| Support | Chrome, Edge, Safari 14.1+ (Safari needs a user gesture). Firefox has no recognition. | Any browser that can record and play audio |
| Quality | Good for clear speech, weaker on names and compound words | Better on German, better noise handling, consistent voice |
| Offline | Output may work (system voices), input does not | No |

**Decision rule for Version 1:** ship Tier A as the default and only required path. Build Tier B behind the same `GutenSpeech` interface, selected by preference, so a future key swap is a config change and not a rewrite.

If a browser has no recognition support, hide the mic button, keep the keyboard, and show one short line: *"Voice input needs Chrome, Edge, or Safari. You can keep typing."* Never show a dead button.

---

## 5. Architecture

```text
My Tutor (Chat tab)                      Flashcards tab
  ├── composer (#tutorInput)               ├── card front (German word)
  ├── mic button  ──────────┐              ├── speak button ──┐
  ├── speaker per bubble ──┐│              └── say-it mic ───┐│
  └── mute / speed chips   ││                               ││
                           ││                               ││
                    ┌──────▼▼───────────────────────────────▼▼──────┐
                    │  public/js/speech.js  →  window.GutenSpeech  │
                    │  ─ SpeechInput   (recognize, states, events) │
                    │  ─ SpeechOutput  (queue, cancel, voices)     │
                    │  ─ SpeechRules   (German text clean-up)      │
                    └──────┬───────────────────────────┬───────────┘
                           │ Tier A (browser API)      │ Tier B (fetch)
                           │                           ▼
                           │                 POST /api/speech/transcribe
                           │                 POST /api/speech/speak
                           │                           │
                           │                 api/speech.js
                           │                 api/_lib/speech-proxy.js
                           │                 (rate limit, size cap, key)
                           │                           │
                           │                           ▼
                           │                       Speech provider
                           ▼                           │
                    Transcript / audio ◄───────────────┘
                           │
                           ▼
              Existing flow: tutorForm submit → GutenTutor.reply()
                           │
                           ▼
              Existing persistence: UserTopics.saveTurn, Flashcards.onTurn
                           │
                           ▼
              Sound metadata: settings.speech, card.spoken, card.said
```

Rules:

1. `speech.js` knows nothing about lessons, levels, or flashcards. It only converts speech to text and text to audio.
2. `main.js` owns the wiring, exactly as it does for chat today.
3. The tutor never receives raw audio and never sees a "confidence" number. It receives clean text.
4. `speech.js` loads after `tutor.js` and before `main.js` in `index.html`.

---

## 6. Voice input flow

### 6.1 States

| State | Trigger | UI | Notes |
|---|---|---|---|
| `idle` | — | Grey mic, label "Speak" | Default |
| `requesting` | Mic pressed | Mic pulses, "Allow the microphone…" | Permission prompt open |
| `listening` | Permission granted | Red mic, live transcript, "Stop" | Interim results update `#tutorInput` |
| `processing` | Speech ended | Spinner on the mic | Final result or server call |
| `review` | Transcript ready | Composer filled, Send focused | Learner can edit before sending |
| `error` | Any failure | Short inline message, mic back to grey | See §12 |

### 6.2 Behaviour

- Tap mic → start listening. Tap again (or say "stopp") → stop.
- Interim results write into `#tutorInput` only. They are not sent.
- Final result replaces the interim text. It is **not** auto-sent by default; the learner reviews and presses Send. This protects against wrong homophones and keeps one send path.
- Auto-send is a preference (`speech.autoSend`, default `false`) because learners usually want to check the spelling the recognizer chose.
- On send, the existing submit handler runs unchanged. Misspelling harvest, flashcard credit, and history save all work as they do for typed text.
- Spoken commands are matched only on the final transcript, before it is written to the composer: `senden` / "send" (send now), `stopp` / "stop" (end listening), `nochmal` / "again" (replay last tutor reply), `langsamer` / "slower" (reduce speaking rate one step). Unknown commands are treated as normal speech.
- Request `lang = "de-DE"` first. Offer an input-language switch (German / English) because learners practise German with English questions.
- Cap one utterance by a silence timeout (about 3 s) and a hard cap (about 30 s). Long recordings cost money and lose accuracy.

### 6.3 Transcript clean-up (before it reaches the tutor)

| Problem | Handler rule |
|---|---|
| Capitalization lost | Capitalize sentence starts; keep German nouns capitalized only when confident, otherwise leave lowercase and let the tutor correct — this is a useful lesson. |
| No punctuation | Add a full stop at the end of an utterance that has no final punctuation. Do not invent commas. |
| Umlauts written as `ae`, `oe`, `ue`, `ss` | Do **not** rewrite automatically. The learner's spelling is the learning signal; the flashcard credit rule is exact (§8.4). |
| Filler words (`äh`, `ähm`, `also`) | Strip when the utterance is short; keep one when the learner is practising connectors. |
| Numerals written as digits | Speak-friendly cleanup happens on output (§7.3), not input. Leave digits as typed by the recognizer. |

### 6.4 Confidence handling

Keep recognition confidence **separate** from the tutor's correction:

- `confidence >= 0.75` — use the transcript normally.
- `0.45 – 0.75` — fill the composer, show "I heard: …", ask the learner to check it before sending.
- `< 0.45`, or an empty final transcript — do not send. Show "I didn't catch that. Try again or type it." Treat it as a recognition failure, never as a wrong answer.

A low-confidence transcript must never increment a flashcard `misses` count, and must never be recorded as an incorrect answer.

---

## 7. Voice output flow

### 7.1 Behaviour

- Every tutor bubble gets a small speaker button (🔊) in its corner. It plays the German content of that bubble.
- A global mute toggle sits next to the shared topic dropdown in the My Tutor section head.
- `speech.autoPlay` (default `false`): when on, each new live tutor reply is spoken as soon as it is rendered.
- `speech.rate` (default `0.9` for A1–A2, `1.0` for B2+): one "slower" and one "faster" step, clamped to `0.7 – 1.2`.
- Only one utterance plays at a time. Starting a new one cancels the current one (a new question should not queue behind an old answer).
- Pressing the speaker button while it is speaking stops it. The button shows ▶ / ⏹.
- Stop all playback on: tab switch, topic switch, Clear History, sign out, and `visibilitychange` to hidden.

### 7.2 What gets spoken

Tutor replies contain markdown, bullets, emoji, and English notes. Speaking them raw sounds bad. `SpeechRules.extractGerman(text)` prepares the spoken text:

1. Strip markdown symbols (`**`, `*`, `_`, backticks, `>`), list markers, and emoji.
2. Keep German sentences. Move parenthesised English translations and `• Tipp:` lines to a separate "English notes" part that is not spoken by default.
3. Split into sentences, then speak them in order. This gives pause control and lets "repeat" replay one sentence.
4. Skip pure-English sentences unless the learner enabled `speech.speakEnglish`.
5. Never speak URLs, file paths, or JSON.

### 7.3 Text-to-speech rules

| Rule | Why |
|---|---|
| Use a `de-DE` voice. Pick it once at startup from `speechSynthesis.getVoices()` and cache. | A default `en-US` voice reading German is the worst possible result. |
| Reload the voice list on `voiceschanged` (Chrome loads voices late). | Prevent a silent or wrong-language first answer. |
| Speak `ß` as "eszett" only in spelling drills; in words it is a normal "s". | Avoid over-correction. |
| Expand a small abbreviation set before speaking: `z. B.` → "zum Beispiel", `usw.` → "und so weiter", `Nr.` → "Nummer", `Str.` → "Straße". | These are otherwise read letter by letter. |
| Keep one utterance per sentence; on `error` or `end`, continue with the next sentence. | One bad sentence must not stop the rest. |
| Do not start audio without a user gesture. | Browser autoplay policy; also polite. |

### 7.4 Tier B audio playback

When the server voice is enabled:

- `POST /api/speech/speak` with `{ text, voice, rate }` returns `audio/mpeg`.
- The browser plays it with `new Audio(URL.createObjectURL(blob))`, and calls `revokeObjectURL` on `ended` or on cancel.
- Cache the last few (memory only, key = hash of text + voice + rate) so replaying one bubble does not hit the API twice. Do not persist audio.
- If the request fails, fall back to Tier A silently. Audio is a convenience, never a blocker.

---

## 8. Listening practice: "hear it, then answer"

This is the feature the listening half exists for. Keep it small in Version 1.

### 8.1 Loop

1. The app picks a target: a tutor opener, a topic phrase, or a flashcard word used in a sentence.
2. The learner hears it once at normal rate (speaker button, no transcript shown).
3. The learner types or speaks what they heard.
4. The app compares the answer with the target (deterministic, §8.3).
5. The app reveals the text, plays it again, and counts the result in the card's `spoken` fields (§9.2).
6. Version 1 does not schedule reviews. A miss only raises `spoken.attempts`, so the learner can try the same card again.

### 8.2 Where it lives

Two entry points, one engine:

- **Flashcard "say it" mode** — the card front shows the German word, the learner says it, the transcript is compared with the stored `german` spelling.
- **Listening drill** — a new small card inside the Chat tab, below the composer: "Hören üben" plays a sentence from the selected topic and expects it typed back.

No new Dexie table is needed for drill results in Version 1: store them as fields on the flashcard and as a counter in `settings`.

### 8.3 Comparison rules (deterministic, no model call)

```js
// Illustrative only — tune with the test cases in §14.
function normalizeForCompare(s) {
  return (s || "")
    .toLowerCase()
    .replace(/[.,!?;:„“"‚‘’()]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Accept the common German keyboard substitutes as equal for *listening*
// (not for flashcard credit — see §8.4).
function foldGerman(s) {
  return normalizeForCompare(s)
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue")
    .replace(/ß/g, "ss");
}

function rateTranscript(target, heard) {
  const t = foldGerman(target);
  const h = foldGerman(heard);
  if (!h) return { band: "no_input", score: 0 };
  if (t === h) return { band: "correct", score: 100 };
  const d = levenshtein(t, h);                 // character distance
  const score = Math.round(100 * (1 - d / Math.max(t.length, 1)));
  if (score >= 85) return { band: "close", score };
  if (score >= 60) return { band: "partial", score };
  return { band: "incorrect", score };
}
```

Rules:

- A wrong word from the recognizer is not a language error. Anything at or above `close` counts as understood, with a note.
- Only the German content words count. Ignore punctuation, capitalization, and final-sentence particles (`ja`, `doch`, `mal`) unless the drill targets them.
- Learners must not be punished for regional accents. Use the band, not a hard pass/fail.
- If the transcript comes back in English while the target is German, that is a comprehension result, not a recognition failure — say so plainly.

### 8.4 Flashcard credit stays strict

Spoken input must not weaken the existing exact-spelling rule (`public/js/db.js` → `Flashcards._strict`). A flashcard `misses` count is decremented only when the learner **types** the word exactly (case-insensitive, umlauts and ß as stored). A spoken `heisse` never credits `heiße`, because the recognizer, not the learner, chose that spelling. Spoken recall updates a separate field, `said`, with its own hit count.

### 8.5 Pronunciation nudge (optional, Version 1.5)

Do not attempt phoneme scoring. Instead, when a flashcard word is repeatedly mishearing the same way (for example the recognizer keeps returning `Schule` for `Schüler`), show a hint: *"Try stressing the second syllable."* Only after three attempts, and never as a grade.

---

## 9. Data model and persistence

Keep audio out of the database. Store transcripts, small counters, and preferences only.

### 9.1 Settings row

`settings` already holds `{ key, value }` pairs. Add one row:

```json
{
  "key": "speech",
  "value": {
    "inputEnabled": false,
    "outputEnabled": true,
    "autoPlay": false,
    "autoSend": false,
    "speakEnglish": false,
    "inputLang": "de-DE",
    "voiceURI": null,
    "rate": 0.9,
    "engine": "browser",
    "consentAt": null
  }
}
```

Rules:

- `inputEnabled` stays `false` until the learner presses the mic and accepts the permission prompt. No microphone is opened on page load.
- `consentAt` is a UTC ISO timestamp of when the learner turned voice input on, for the privacy notice.
- `voiceURI` stores the chosen system voice so it survives reloads. If the voice disappears, fall back to the first `de-DE` voice.

### 9.2 Flashcard fields

Each card in `users.topics[].flashcards[]` gains two optional fields:

```json
{
  "german": "heiße",
  "wrong": "heise",
  "english": "am called",
  "misses": 2,
  "active": true,
  "createdAt": "2026-12-14T09:00:00.000Z",
  "spoken": { "attempts": 3, "understood": 2, "lastAt": "2026-12-14T10:12:00.000Z" },
  "heardAs": "heise"
}
```

- `spoken` is written only by the "say it" mode.
- `heardAs` is the last recognizer result, kept to pick a pronunciation hint. It is not a mistake record.
- No audio, no waveform, no durations.

### 9.3 Dexie change

Add **v7** to `public/js/db.js` as a data-only migration (no index change is needed, because cards live inside the user record):

```js
/* v7 — sound: per-card speech counters and a speech settings row.
 * No new tables and no new indexes: the counters live inside the user's
 * topic tree, and preferences live in settings. */
db.version(7).stores({}).upgrade(async (tx) => {
  await tx.table("users").toCollection().modify((user) => {
    (user.topics || []).forEach((topic) => {
      (topic.flashcards || []).forEach((card) => {
        if (!card.spoken) card.spoken = { attempts: 0, understood: 0, lastAt: null };
      });
    });
  });
});
```

Test this on a v6 database copy before shipping. A migration that loses a deck is worse than no sound feature.

---

## 10. Server contracts (Tier B)

Both endpoints follow the existing proxy pattern: `POST` only, per-IP rate limit, `501 { error: "not_configured" }` when the key is missing, and no key material in the browser.

### 10.1 `POST /api/speech/transcribe`

Request: `Content-Type: audio/webm` (or `audio/mp4`, `audio/ogg`, `audio/wav`), raw body, max 2 MB and max 30 s.

```json
{
  "transcript": "ich heiße anna",
  "confidence": 0.91,
  "language": "de",
  "durationSec": 2.4
}
```

Errors: `400 unsupported_audio`, `413 audio_too_large`, `429 too_many_requests`, `501 not_configured`, `502 provider_unreachable`.

### 10.2 `POST /api/speech/speak`

Request:

```json
{ "text": "Guten Tag! Wie geht es dir heute?", "voice": "aura-2-thalia-de", "rate": 0.9 }
```

Response: `200 audio/mpeg` with `Cache-Control: no-store`, or `400 text_too_long` above 600 characters, or the same error codes as above.

### 10.3 Shared module

```
api/
├── speech.js                 # routes /api/speech/transcribe and /api/speech/speak
└── _lib/
    └── speech-proxy.js       # key check, rate limit, size cap, provider call
```

- Reuse `allowRate`-style limiting from `api/_lib/openai-proxy.js`; do not create a second limiting style.
- Validate content type, body size, and text length before any provider call.
- Log method, status, duration, and bytes only. Never log transcripts or audio.
- `server.js` must route the new paths to the same handler, so local and production behave identically. Add `/api/speech/transcribe` and `/api/speech/speak` to its `if` block.

### 10.4 Environment

```text
DEEPGRAM_API_KEY=...            # optional — enables Tier B
SPEECH_ENGINE=browser           # browser (default) | server
SPEECH_TTS_VOICE=aura-2-thalia-de
```

Without `DEEPGRAM_API_KEY`, both endpoints answer `501`, `GutenSpeech` stays on Tier A, and the UI shows no error at all.

---

## 11. UI and accessibility

| Element | Where | Behaviour |
|---|---|---|
| Mic button | Left of `#tutorForm` input | `type="button"`, `aria-pressed`, `aria-label="Speak your German"`. States: idle / listening / error. |
| Live transcript | `#tutorInput` | Interim text, dimmed with a `.is-interim` class. Final text is normal. |
| Speaker per bubble | Inside each `.bubble-bot` | `aria-label="Play this answer in German"`, ▶ / ⏹. |
| Mute toggle | My Tutor section head, next to the topic hint | Speaker on/off. Persisted in `settings.speech.outputEnabled`. |
| Speed chips | Beside the mute toggle | "Slower" / "Faster". Show the current rate word, not a number. |
| Say-it button | Flashcards card | Mic on the card; a small status line shows the transcript and the band ("clear", "close", "try again"). |
| Status messages | `role="status" aria-live="polite"` | One short line, never more than about 60 characters. |

Rules:

- Sound is an addition. Every sound feature has a text equivalent, and the site is fully usable with speakers off.
- Never autoplay audio on page load or on section reveal.
- Respect `prefers-reduced-motion` for the pulsing mic ring (use a static ring instead).
- Keyboard: `Ctrl+Space` (or `⌘+Space`) toggles the mic while the composer has focus, announced in the hint line.
- Colour contrast for the listening state must meet WCAG AA in both themes; the red mic dot is not the only signal (add the word "Listening").
- On iOS Safari, start recognition inside the tap handler itself. A promise before `start()` breaks the gesture and silences the mic.

---

## 12. Failure handling

| Failure | Detection | Behaviour |
|---|---|---|
| Browser has no recognition | `!("SpeechRecognition" in window) && !("webkitSpeechRecognition" in window)` | Hide the mic; show one calm line. Chat unchanged. |
| Microphone permission denied | `error === "not-allowed"` | Explain how to re-enable it in the browser. Do not ask again in a loop. |
| No microphone device | `error === "audio-capture"` | "No microphone found. You can keep typing." |
| No speech detected | `error === "no-speech"` | "I didn't hear anything. Try again." Never a learner error. |
| Network error during recognition | `error === "network"` | Offer retry once, then fall back to typing. |
| Recognition returns English | Language mismatch | Say so; offer the input-language switch. |
| Encrypted page requirement | Non-secure origin | `https` and `localhost` only. Production is Vercel `https`, so this is a local-network caveat. |
| No TTS voice for German | `voices` has no `de-DE` | Disable auto-play, keep the speaker button with a tooltip: *"No German voice installed on this device."* |
| TTS throws | `utterance.onerror` | Stop that utterance, keep the next sentence, never show a modal. |
| Tier B rate limit or outage | `429` / `502` | Fall back to Tier A. Never block the chat reply. |
| Reply is too long | spoken text > ~600 chars | Speak the first 3 sentences, then show "…" with a "Read more" speaker. |
| Long silence with the mic open | 3 s silence | Stop listening, use what was heard. |

One rule above all: **a sound failure must never discard the learner's turn.** If transcription fails, the composer keeps whatever text the learner already typed.

---

## 13. Privacy and safety

- Ask before opening the microphone. The permission prompt is the consent, plus one sentence of in-product text: *"Your browser turns your speech into text. GutenTag does not store audio."*
- Store transcripts, not audio. No `Blob` for a recording is kept in IndexedDB, in `sessionStorage`, or on the server.
- On Vercel, nothing is logged beyond status and byte counts. Do not add transcript logging "just for debugging".
- Keep keys server-side. The browser never sees `DEEPGRAM_API_KEY`, exactly as with `OPENAI_API_KEY` today.
- Cap body size, duration, and text length before any paid call. The existing 30 requests/minute rate limit should cover speech too, with a lower cap for transcription (for example 10/minute) because audio costs more.
- Minors: the plans start at A1 and the site reads as family-friendly. Do not add a "record and share" feature without a separate review.
- Turning sound off must also stop any in-flight request and clear cached audio URLs.

---

## 14. Test bench additions

These cases test the sound layer only. They are manual at first; automate the deterministic ones.

| Case | Input | Expected |
|---|---|---|
| Spoken correct answer | "Ich heiße Anna" | Transcript fills the composer, Send works, tutor accepts |
| Spoken umlaut | "Ich mochte ein Kuchen" (for "möchte") | Transcript kept as heard; tutor corrects `möchte`; no silent auto-fix |
| Homophone | "Ich habe eine Katze" heard as "Kaze" | Low confidence path asks the learner to check, no `misses` increment |
| Empty capture | Mic open, silence | "I didn't hear anything", composer unchanged, no history row |
| Permission denied | Denied prompt | Calm explanation, no repeat prompt, typing still works |
| No recognition support | Firefox | Mic hidden, one line of text |
| Speak a reply | Click 🔊 on a bubble | German sentences only, English notes skipped, ▶ → ⏹ |
| Emoji and bullets | Reply with `**…**`, `•`, `😊` | No symbols read aloud |
| Replay command | Say "nochmal" | Last reply replayed once, not twice |
| Slower command | Say "langsamer" | Rate drops one step, persists across reload |
| Auto-play on | Preference on, new reply | Reply speaks after render, no overlap |
| Rapid sends | Two replies in a row | First playback cancelled, second plays |
| Flashcard say-it | Say the stored word correctly | `spoken.understood` increments, `misses` unchanged |
| Flashcard strict credit | Say "heisse" for card "heiße" | No `misses` decrement (spoken path never credits) |
| Tier B down | Remove the key | Silent fallback to Tier A, no visible error |
| Oversized audio | 45 s recording | `413`, friendly message, composer keeps text |
| State survives reload | Reload mid-session | Voice preference, rate, and voice restored |
| v6 → v7 migration | Old deck | Every card kept, `spoken` counters zeroed, chat history intact |

Quality metrics to watch:

- Recognition accuracy on a small fixed German sentence set (10 sentences, 3 speakers, quiet and noisy).
- Fraction of turns where the learner edits the transcript before sending — a high rate means the recognizer is not good enough for that learner.
- Playback completion rate (started vs. finished) — a low rate means replies are too long.
- Latency: mic stop → transcript, reply render → first audio.
- Cost per active learner if Tier B is on.

---

## 15. Implementation roadmap

### Phase 1 — Output first
- Add `public/js/speech.js` with `SpeechOutput` only.
- Add the speaker button to tutor bubbles and `SpeechRules.extractGerman`.
- Add mute, rate, and voice preference to `settings`.
- Load the script in `index.html` before `main.js`.
- Ship this alone: hearing the tutor is the highest value for the least risk.

### Phase 2 — Input
- Add `SpeechInput` with the UI states in §6.
- Add the mic button, interim composer text, and the confidence rules.
- Log the voice-input preference and consent timestamp.
- Manual test matrix across Chrome, Edge, Safari, Firefox.

### Phase 3 — Listening practice
- Add "say it" to the flashcard card with §8.3 comparison.
- Add the `spoken` counters and the Dexie v7 migration.
- Add the small "Hören üben" drill to the Chat tab.

### Phase 4 — Server engine
- Add `api/speech.js` + `api/_lib/speech-proxy.js`, route them from `server.js`.
- Add the engine switch and the silent fallback.
- Measure latency, failure rate, and cost before enabling it by default.

### Phase 5 — Polish
- Pronunciation nudge after three similar mishearings.
- Sentence-level replay.
- Talk-back mode (auto-listen after the tutor finishes speaking) — only with a clear stop control.

---

## 16. Definition of done for Version 1

- [ ] The speaker button on every tutor bubble plays clean German with a `de-DE` voice.
- [ ] Markdown, emoji, and English notes are not read aloud.
- [ ] Playback can be stopped, muted, and slowed, and the choices survive a reload.
- [ ] The mic fills the composer in German and the normal Send path is unchanged.
- [ ] Low-confidence and failed recognitions never count as learner mistakes.
- [ ] Spoken input never changes the exact-spelling flashcard credit rule.
- [ ] A flashcard "say it" attempt updates `spoken` counters only.
- [ ] No microphone opens before the learner asks.
- [ ] No audio is stored anywhere, client or server.
- [ ] Missing browser support, missing key, and provider outage all degrade to the current text experience.
- [ ] `npm start` and Vercel behave the same for the new endpoints.
- [ ] The v6 → v7 migration keeps every existing deck and chat history.
- [ ] The test bench cases in §14 pass.

---

## 17. Guiding design principle

**The learner speaks. The sound layer decides what is heard, what is saved, and what is said back.**

- The browser or the speech provider turns sound into text and text into sound.
- The sound layer keeps recognition confidence apart from the tutor's correction.
- The tutor still sees text only, at the learner's level, with the same prompt rules.
- The database holds preferences and small counters — never audio.

Build the speaker first. It is the smallest useful sound feature, it cannot corrupt learner state, and it proves the output path that everything else depends on.
