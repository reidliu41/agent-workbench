interface Recognizer {
  processLocally: boolean;
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: () => void;
  onresult: (event: { results: SpeechRecognitionResultList }) => void;
  onerror: (event: { error: string }) => void;
  onend: () => void;
  start(): void;
  abort(): void;
}
interface SpeechEngine {
  new(): Recognizer;
  available(config: typeof options): Promise<string>;
  install(config: typeof options): Promise<boolean>;
}

const options = { langs: ["en-US"], processLocally: true };
const unsupported = "On-device English speech recognition is unavailable. Use manual approval.";
function localEngine(): SpeechEngine {
  if (!window.isSecureContext) throw new Error("Voice Approval requires HTTPS or localhost.");
  const api = window as Window & { SpeechRecognition?: SpeechEngine; webkitSpeechRecognition?: SpeechEngine };
  const engine = api.SpeechRecognition ?? api.webkitSpeechRecognition;
  if (!engine?.available || !("processLocally" in engine.prototype) || !window.speechSynthesis) throw new Error(unsupported);
  return engine;
}

function englishVoice() {
  return window.speechSynthesis.getVoices().find(v => v.localService && /^en(-|$)/i.test(v.lang));
}

// Some browsers populate the installed voices asynchronously at first use.
async function waitForVoice(): Promise<void> {
  if (englishVoice()) return;
  await new Promise<void>(resolve => {
    const finish = () => {
      clearTimeout(timer);
      window.speechSynthesis.removeEventListener("voiceschanged", finish);
      resolve();
    };
    const timer = window.setTimeout(finish, 1500);
    window.speechSynthesis.addEventListener("voiceschanged", finish);
  });
  if (!englishVoice()) throw new Error("Install a local English speaking voice on this device, then try again.");
}

let ready = false;

// Only an explicit switch may request a language pack or mic permission.
export async function prepareVoice(install: boolean, cancelled = () => false): Promise<void> {
  if (!install && ready) return;
  const engine = localEngine();
  await waitForVoice();
  if (cancelled()) return;
  const health = await fetch("/api/health", { cache: "no-store" }).then(res => res.json());
  if (health.features?.voiceApproval !== 1) throw new Error("Voice Approval needs an updated Workbench gateway. Restart it when your sessions are safe to interrupt.");
  const status = await engine.available(options);
  if (cancelled()) return;
  if (status !== "available") {
    if (status === "downloading") throw new Error("English speech support is downloading. Try again once it finishes.");
    if (status !== "downloadable" || !install || !engine.install || !await engine.install(options)) throw new Error(unsupported);
  }
  if (install && !cancelled()) {
    // Request permission during setup, never leave a microphone stream open.
    const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of mic.getTracks()) track.stop();
  }
  ready = !cancelled();
}

export function askOnce(name: string, duration: number, listening: (until: number) => void,
  done: (accepted: boolean, error?: string) => void, expired: () => void) {
  const engine = localEngine();
  const voice = englishVoice();
  const synth = window.speechSynthesis;
  if (!voice || synth.pending || synth.speaking) throw new Error("Local speech is busy or unavailable. Review in Codex.");
  const speech = new SpeechSynthesisUtterance(`Session ${name}. Approve or not?`);
  speech.voice = voice;
  speech.lang = voice.lang;
  let active = true;
  let announced = false;
  let reader: Recognizer | undefined;
  let retry: number | undefined;
  let until = 0;
  let timer = window.setTimeout(() => finish(false, "Voice prompt timed out. Review in Codex."), 12000);

  function stopReader() {
    clearTimeout(retry);
    // Invalidate the old callbacks before abort(), including synchronous ones.
    const previous = reader;
    reader = undefined;
    try { previous?.abort(); } catch { /* Already stopped. */ }
  }
  function cancel() {
    if (!active) return;
    active = false;
    clearTimeout(timer);
    stopReader();
    if (!announced) {
      try { synth.cancel(); } catch { /* Already stopped. */ }
    }
  }
  function visibilityChanged() {
    if (document.hidden) stopReader();
    else if (announced) startListening();
  }
  function finish(accepted: boolean, error?: string) {
    if (!active) return;
    cancel();
    done(accepted, error);
  }
  function timeout() {
    if (!active) return;
    cancel();
    expired();
  }
  speech.onerror = () => finish(false, "Voice playback failed. Review in Codex.");
  speech.onend = () => {
    announced = true;
    startListening();
  };
  function startListening() {
    if (!active || reader || document.hidden) return;
    if (until && performance.now() >= until) return timeout();
    try {
      const attempt = new engine();
      let interrupted = false;
      reader = attempt;
      attempt.lang = "en-US";
      attempt.processLocally = true;
      if (attempt.processLocally !== true) return finish(false, unsupported);
      attempt.continuous = false;
      attempt.interimResults = false;
      attempt.onstart = () => {
        if (!active || reader !== attempt || interrupted || document.hidden || until) return;
        until = performance.now() + duration;
        clearTimeout(timer);
        timer = window.setTimeout(timeout, duration);
        listening(until);
      };
      attempt.onresult = event => {
        if (!active || reader !== attempt || interrupted || document.hidden) return;
        if (!until || performance.now() >= until) return finish(false);
        const result = event.results[0];
        if (!result?.isFinal) return;
        const text = result[0]?.transcript.trim() ?? "";
        // A recognizer can group repeated "yes" into one final utterance.
        // Never approve a partial result or a sentence containing other words.
        if (event.results.length !== 1) return finish(false);
        if (/^yes(?:(?:\s+|[,.!]\s*)yes)*[.!]?$/i.test(text)) return finish(true);
        // Leave refusals and ambiguous confirmations to manual review. Ignore
        // unrelated chatter and wait for a fresh, independent utterance.
        if (/yes|\b(no|nope|not|never|stop|skip|cancel|reject|deny|wait|don't)\b|不|取消|停止|跳过|拒绝/i.test(text)) return finish(false);
        interrupted = true;
      };
      attempt.onerror = event => {
        if (!active || reader !== attempt) return;
        if (event.error === "no-speech" || event.error === "aborted") {
          interrupted = true;
          return;
        }
        finish(false, "Local recognition failed. Check microphone and language settings.");
      };
      attempt.onend = () => {
        if (!active || reader !== attempt) return;
        reader = undefined;
        // Browsers may end an idle recognition attempt early. Wait for the mic
        // to close before retrying and keep the original deadline for this ticket.
        if (document.hidden) return;
        if (until && performance.now() >= until) return timeout();
        if (!until && !interrupted) return finish(false);
        retry = window.setTimeout(startListening, 200);
      };
      attempt.start();
    } catch { finish(false, unsupported); }
  }
  try { synth.speak(speech); } catch { cancel(); throw new Error("Cannot play the local voice prompt."); }
  return { cancel, visibilityChanged };
}
