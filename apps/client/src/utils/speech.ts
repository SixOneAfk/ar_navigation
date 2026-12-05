/**
 * Thin wrapper around the Web Speech API (speechSynthesis) for English voice
 * guidance. Works offline on iOS Safari and Android Chrome with system voices.
 */
export type Speaker = {
  readonly supported: boolean;
  speak(text: string, options?: { interrupt?: boolean }): void;
  isSpeaking(): boolean;
  cancel(): void;
  /**
   * Mobile browsers only allow speech that starts from a user gesture. Call this
   * from the click that enables voice guidance; later cues then play freely.
   */
  unlock(): void;
};

function pickEnglishVoice(synth: SpeechSynthesis): SpeechSynthesisVoice | null {
  const voices = synth.getVoices();
  return voices.find((voice) => voice.lang === 'en-US' && voice.localService)
    ?? voices.find((voice) => voice.lang === 'en-US')
    ?? voices.find((voice) => voice.lang.toLowerCase().startsWith('en'))
    ?? null;
}

export function createSpeaker(): Speaker {
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
  const Utterance = typeof window !== 'undefined' ? window.SpeechSynthesisUtterance : undefined;
  if (!synth || !Utterance) {
    return { supported: false, speak() {}, isSpeaking: () => false, cancel() {}, unlock() {} };
  }

  let voice = pickEnglishVoice(synth);
  // Voices load asynchronously in Chrome.
  synth.addEventListener?.('voiceschanged', () => {
    voice = pickEnglishVoice(synth) ?? voice;
  });
  let pending = 0;

  const speak = (text: string, { interrupt = false } = {}) => {
    if (interrupt) {
      synth.cancel();
      pending = 0;
    }
    const utterance = new Utterance(text);
    utterance.lang = voice?.lang ?? 'en-US';
    if (voice) utterance.voice = voice;
    utterance.rate = 1;
    pending += 1;
    const done = () => {
      pending = Math.max(0, pending - 1);
    };
    utterance.onend = done;
    utterance.onerror = done;
    synth.speak(utterance);
  };

  return {
    supported: true,
    speak,
    // `synth.speaking` lags on some browsers, so also count our own queue.
    isSpeaking: () => synth.speaking || synth.pending || pending > 0,
    cancel: () => {
      synth.cancel();
      pending = 0;
    },
    unlock: () => {
      // iOS needs one utterance started inside the gesture handler.
      synth.cancel();
      pending = 0;
      const primer = new Utterance('Voice guidance on.');
      primer.lang = voice?.lang ?? 'en-US';
      if (voice) primer.voice = voice;
      primer.onend = () => {
        pending = Math.max(0, pending - 1);
      };
      primer.onerror = primer.onend;
      pending += 1;
      synth.speak(primer);
    },
  };
}
