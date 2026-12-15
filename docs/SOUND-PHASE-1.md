Phase 1 (output first) is built. Nothing is committed.

What I added:
-  public/js/speech.js  — the sound layer, output only:
-  GutenSpeech.speak(text, button) ,  toggle ,  stop , mute, rate steps, voice choice.
-  GutenSpeech.rules.extractGerman(text)  — removes markdown, bullets and emoji, moves English notes and  • Tipp:  lines out, skips pure-English sentences and links, and splits the rest into German sentences.
- One sentence per utterance, so one bad sentence does not stop the rest. It cancels any playing answer before it starts a new one.
- Uses a  de-DE  voice, reloads the voice list on  voiceschanged , and stores  outputEnabled ,  rate ,  voiceURI  in the  settings  row  speech . No key, no network, no audio stored.
-  public/index.html  — a Voice on/off chip, Slower/Faster chips, a speed word, one  role="status"  line, and  js/speech.js  loaded after  tutor.js  and before  main.js .
-  public/js/main.js  — a 🔊 button on each tutor bubble, the mute and speed wiring, and  stop()  on tab switch, topic switch, Clear History, sign out, and when the page is hidden. The service-bot chat stays plain text.
-  public/css/styles.css  — styles for the bubble speaker button and the sound row.

Checks I ran:
-  node --check  on  speech.js  and  main.js : pass.
- Ran  extractGerman  and  expandAbbreviations  in Node on real tutor reply text: German sentences kept, English notes and emoji removed,  z. B.  → "zum Beispiel", a link line fully dropped.
- Loaded the page in headless Chrome: the sound row is in the DOM and no  Uncaught / TypeError  was logged.

What I could not check:
- I did not hear audio. Headless Chrome has no German voice ( hasGermanVoice=false ), so I could not confirm that a bubble plays or that the ▶/⏹ state looks right. Please sign in, send one tutor message, and press 🔊. Also press Voice on/off and Slower/Faster.

The roadmap's auto-play and sentence replay are not in Phase 1, so they are not built.