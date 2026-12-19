// Keep one spoken phrase and one visible paragraph on the same boundary.
// Split long sentences at a clause or word boundary before a hard cut.
export function splitNarration(text: string): string[] {
  const parts: string[] = [];
  for (const sentence of text.split(/\n+|(?<=[。！？!?])(?=[^。！？!?」”’])|(?<=[.」”’])\s+/u)) {
    let rest = sentence.trim();
    while (rest) {
      const limit = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(rest) ? 42 : 120;
      const chars = Array.from(rest);
      if (chars.length <= limit) {
        parts.push(rest);
        break;
      }
      const head = chars.slice(0, limit).join("");
      const clause = Math.max(...Array.from(head.matchAll(/[，；、;：]|,(?=\s)/g), m => m.index! + 1));
      const word = head.lastIndexOf(" ");
      const end = clause >= head.length / 3 ? clause : word >= head.length / 2 ? word : head.length;
      parts.push(rest.slice(0, end).trim());
      rest = rest.slice(end).trim();
    }
  }
  return parts;
}

export function narrationLanguage(text: string) {
  if (/[ぁ-ヿ]/u.test(text)) return "ja";
  if (/[가-힣]/u.test(text)) return "ko";
  if (/\p{Script=Han}/u.test(text)) return "zh";
  const locale = navigator.language.split("-")[0]!;
  return ["zh", "ja", "ko"].includes(locale) ? "en" : locale;
}

export function localVoices(all: SpeechSynthesisVoice[], language: string) {
  const locale = (voice: SpeechSynthesisVoice) => voice.lang.toLowerCase().replaceAll("_", "-").replace(/^cmn\b/, "zh");
  const rank = (voice: SpeechSynthesisVoice) => {
    const tag = locale(voice);
    const priority = language === "zh" ? /-(cn|hans|sg)\b/.test(tag) ? 4 : /-(hk|mo)\b/.test(tag) ? 0 : 2
      : tag === navigator.language.toLowerCase() ? 4 : 2;
    const enhanced = /premium|enhanced|natural|neural|高质量|增强|优质/i.test(voice.name);
    return priority * 4 + (enhanced ? 2 : 0) + (voice.default ? 1 : 0);
  };
  return all.filter(v => v.localService && locale(v).split("-")[0] === language).sort((a,b) => rank(b) - rank(a));
}

// The synthesizer indexes its own input, not the text displayed on screen.
// Keep both offsets so a spoken expansion never shifts later drawing cues.
export function speechPlan(text: string, language: string) {
  const words: { source: number; speech: number; delay: number }[] = [];
  let spoken = "";
  const pattern = /\bKV Cache\b|\b[A-Za-z][\w-]*\b|\d+(?:\.\d+)?|\P{Mark}\p{Mark}*/gu;
  for (const match of text.matchAll(pattern)) {
    const token = match[0];
    if (token === "*" || token === "\x60") continue;
    const speech = spoken.length;
    const acronym = /^(?:KV|GPU|CPU|LLM|API|CLI|AI|ID|HTTP|URL|SQL|RAM|SSD|JSON)$/i.test(token);
    spoken += language !== "zh" ? token : token === "KV Cache" ? "K V 缓存"
      : acronym ? token.toUpperCase().split("").join(" ") : token;
    const previous = words.at(-1);
    if (previous && /^[\s，、,:：;；。.!?！？）”’」]+$/u.test(token)) {
      previous.source = match.index + token.length;
      if (token.trim()) previous.delay += /[。.!?！？]/u.test(token) ? 330 : 165;
    } else {
      words.push({ source: match.index + token.length, speech,
        delay: token === "KV Cache" ? 930 : acronym ? token.length * 205 : /^[a-z0-9]/i.test(token) ? 230 + token.length * 24 : 190 });
    }
  }
  if (words.length) words[words.length - 1]!.source = text.length;
  return { spoken: spoken.trimEnd(), words };
}

export function spokenText(text: string, language: string) {
  return speechPlan(text, language).spoken;
}
