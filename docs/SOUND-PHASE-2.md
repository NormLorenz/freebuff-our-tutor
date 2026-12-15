Implemented Phase 2 voice input in `public/js/speech.js`, `public/js/main.js`, `public/index.html`, and `public/css/styles.css`.
- Added the mic button, live interim text, final text, and a status line.
- Added requesting, listening, processing, review, idle, and error states.
- Added confidence rules, spoken commands, input-language switching, privacy text, and saved `inputEnabled` / `consentAt` settings.
- Added a fallback when speech recognition is missing.
- Moved the **🎙️ Input: DE/EN** toggle to the left of the **🔊 Voice: ON/OFF** toggle.
- Added a colon after "Voice" and changed the toggle labels to uppercase **ON** and **OFF**.
- Voice input stops on tab switch, topic switch, clear history, sign out, and page hide.

Checks: syntax checks passed, rule tests passed, and a scripted Chrome test with a fake microphone passed with no runtime errors.

**More work is needed for voice input.** Real audio, a real microphone, and the permission prompt were not tested. The manual test matrix in Chrome, Edge, Safari, and Firefox was not run. Phase 3 (flashcard "say it" mode, spoken counters, and the Dexie v7 migration) and later phases are not built.
