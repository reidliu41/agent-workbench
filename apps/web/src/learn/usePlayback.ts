import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Step } from "./lesson";
import { localVoices, narrationLanguage, speechPlan, splitNarration } from "./narration";

function useLocalVoices(enabled: boolean, lang: string) {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [preferred, setPreferred] = useState("");
  const key = "agent-workbench.learn.voice." + lang;
  useEffect(() => {
    if (!enabled || !window.speechSynthesis) return;
    const synth = window.speechSynthesis;
    const refresh = () => setVoices(localVoices(synth.getVoices(), lang));
    try { setPreferred(localStorage.getItem(key) ?? ""); } catch { setPreferred(""); }
    refresh();
    synth.addEventListener?.("voiceschanged", refresh);
    return () => synth.removeEventListener?.("voiceschanged", refresh);
  }, [enabled, key, lang]);
  return { voices, preferred, chooseVoice: (uri: string) => {
    setPreferred(uri);
    try { localStorage.setItem(key, uri); } catch { /* Keep the in-memory choice. */ }
  } };
}

export function usePlayback(step: Step | undefined, advance: () => boolean) {
  const [playing, play] = useState(false);
  const [continuous, setContinuous] = useState(false);
  const auto = useRef(continuous);
  const [voice, setVoice] = useState(false);
  const [rate, setRate] = useState(.85);
  const [warning, warn] = useState("");
  const [finished, finish] = useState(false);
  const [position, setSentence] = useState(0);
  const [repeat, restart] = useState(0);
  const [offset, setOffset] = useState(0);
  const cursor = useRef(0);
  const parts = useMemo(() => splitNarration(step?.say ?? ""), [step?.say]);
  const sentence = Math.min(position, Math.max(parts.length - 1, 0));
  const phrase = parts[sentence] ?? "";
  const lang = narrationLanguage(step?.say ?? "");
  const { voices, preferred, chooseVoice } = useLocalVoices(voice, lang);
  const latest = useRef(advance);
  const cancel = useRef<() => void>(() => {});
  const pause = useCallback(() => { cancel.current(); play(false); }, []);
  useLayoutEffect(() => { latest.current = advance; auto.current = continuous; });

  function reveal(end: number) {
    cursor.current = end;
    setOffset(end);
  }
  function rewind(position = 0, offset = 0, complete = false) {
    cancel.current();
    setSentence(position);
    finish(complete);
    reveal(offset);
  }
  function start(replay = false) {
    warn("");
    if (finished && !replay) return next();
    if (replay) restart(n => n + 1);
    if (cursor.current >= phrase.length) reveal(0);
    play(true);
  }
  function playFrom(position: number) {
    warn("");
    rewind(position);
    restart(n => n + 1);
    play(true);
  }
  function next() {
    if (sentence + 1 < parts.length) playFrom(sentence + 1);
    else if (latest.current()) play(true);
    else playFrom(0);
  }
  useLayoutEffect(() => {
    if (!playing) return;
    function hidden() { if (document.hidden) pause(); }
    window.addEventListener("aw:voice-approval", pause);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("aw:voice-approval", pause);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [playing, pause]);

  useEffect(() => {
    if (!playing || !step || !phrase) return;
    const base = cursor.current;
    const plan = speechPlan(phrase.slice(base), lang);
    const words = plan.words;
    let closed = false, started = false, index = -1;
    let timer: number | undefined, watchdog: number | undefined;
    let speech: SpeechSynthesisUtterance | undefined;
    const stop = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      clearTimeout(watchdog);
      if (speech) {
        speech.onend = speech.onerror = speech.onstart = speech.onboundary = null;
        window.speechSynthesis.cancel();
      }
    };
    cancel.current = stop;
    const done = () => {
      if (closed) return;
      clearTimeout(timer);
      clearTimeout(watchdog);
      speech = undefined;
      reveal(phrase.length);
      if (!auto.current || (sentence + 1 === parts.length && step.question)) {
        play(false); finish(true);
        return;
      }
      timer = window.setTimeout(() => {
        if (sentence + 1 < parts.length) playFrom(sentence + 1);
        else if (!latest.current()) { play(false); finish(true); }
      }, 540 / rate);
    };
    const fallback = () => {
      if (closed) return;
      stop();
      setVoice(false);
      warn("No matching local voice could play. Continuing with text.");
    };
    const mark = (i: number) => {
      if (closed || i <= index || i >= words.length) return;
      index = i;
      reveal(base + words[i]!.source);
    };
    // Advance only the current phrase. Devices without word events use
    // punctuation-aware pacing, with the real utterance end as the last cue.
    const tick = () => {
      if (closed) return;
      if (index + 1 >= words.length) {
        if (!voice) done();
        return;
      }
      mark(index + 1);
      timer = window.setTimeout(tick, words[index]!.delay / rate);
    };
    const begin = () => {
      if (closed || started) return;
      started = true;
      tick();
    };
    if (!words.length) done();
    else if (!voice) begin();
    else {
      const synth = window.speechSynthesis;
      const speak = () => {
        if (closed) return;
        if (document.hidden || document.querySelector(".voice-popup") || synth?.speaking || synth?.pending) {
          pause(); warn("Audio is busy. Resume when it is free."); return;
        }
        const installed = localVoices(synth?.getVoices() ?? [], lang);
        const local = installed.find(v => v.voiceURI === preferred) ?? installed[0];
        if (!local || !window.SpeechSynthesisUtterance) return fallback();
        try {
          speech = new SpeechSynthesisUtterance(plan.spoken);
          speech.lang = local.lang;
          speech.voice = local;
          speech.volume = 1;
          speech.rate = rate;
          speech.onstart = begin;
          speech.onboundary = event => {
            if (closed || event.name === "sentence" || event.charIndex < 0) return;
            begin();
            // Follow the speaker when word timings are available. A short
            // pause between spoken words must not draw the next object.
            let target = 0;
            while (target + 1 < words.length && words[target + 1]!.speech <= event.charIndex) target++;
            clearTimeout(timer);
            mark(target);
            timer = window.setTimeout(tick, Math.max(850, words[index]!.delay * 1.6) / rate);
          };
          speech.onend = done;
          speech.onerror = fallback;
          watchdog = window.setTimeout(fallback, 12000 + words.reduce((sum, w) => sum + w.delay, 0) * 3 / rate);
          synth.speak(speech);
        } catch { fallback(); }
      };
      if (synth && !synth.getVoices().length) timer = window.setTimeout(speak, 1000);
      else speak();
    }
    return stop;
  }, [playing, voice, rate, sentence, phrase, step, parts, pause, preferred, lang, repeat]);

  return { playing, pause, start, finished, continuous, setContinuous, offset,
    voice, toggleVoice: () => { warn(""); setVoice(!voice); },
    rate, setRate, warning, sentence, parts, rewind, playFrom, voices, preferred, chooseVoice };
}
