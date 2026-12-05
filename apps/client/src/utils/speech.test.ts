import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSpeaker } from './speech';

class FakeUtterance {
  lang = '';
  voice: unknown = null;
  rate = 1;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public text: string) {}
}

function installSpeechSynthesis() {
  const queue: FakeUtterance[] = [];
  const synth = {
    speaking: false,
    pending: false,
    speak: vi.fn((utterance: FakeUtterance) => queue.push(utterance)),
    cancel: vi.fn(() => queue.splice(0)),
    getVoices: () => [
      { lang: 'ru-RU', localService: true },
      { lang: 'en-US', localService: true },
    ],
    addEventListener: vi.fn(),
  };
  vi.stubGlobal('speechSynthesis', synth);
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  return { synth, queue };
}

describe('createSpeaker', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reports unsupported browsers without throwing', () => {
    vi.stubGlobal('speechSynthesis', undefined);
    const speaker = createSpeaker();
    expect(speaker.supported).toBe(false);
    expect(() => speaker.speak('Hello')).not.toThrow();
  });

  it('speaks English and tracks its own queue', () => {
    const { queue } = installSpeechSynthesis();
    const speaker = createSpeaker();
    speaker.speak('Turn left.');
    expect(queue[0]).toMatchObject({ text: 'Turn left.', lang: 'en-US' });
    expect(speaker.isSpeaking()).toBe(true);
    queue[0].onend?.();
    expect(speaker.isSpeaking()).toBe(false);
  });

  it('cuts off queued speech for urgent cues', () => {
    const { synth } = installSpeechSynthesis();
    const speaker = createSpeaker();
    speaker.speak('10 meters to go.');
    speaker.speak('Off route.', { interrupt: true });
    expect(synth.cancel).toHaveBeenCalledTimes(1);
    expect(synth.speak).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Off route.' }));
  });
});
