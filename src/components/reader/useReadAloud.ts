// Read-aloud for both readers: the browser's own voices by default, or the
// TTS-b neural voice (chunked generation with prefetch, browser-voice
// fallback per chunk) when the reader picks it in the listen bar.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReaderPrefs } from './prefs';
import { chunkParagraphs, TtsBPlayer, warmTtsB } from '@/utils/ttsBReader';

const hasSynth = typeof window !== 'undefined' && 'speechSynthesis' in window;
// TTS-b needs no speechSynthesis, so read-aloud is available either way.
export const canReadAloud = typeof window !== 'undefined';

export interface Spoken {
  text: string;
  el?: Element | null;
}

interface Options<T extends Spoken> {
  prefs: ReaderPrefs;
  /** Called as each paragraph starts: highlight it and bring it into view. */
  onSpeak: (item: T, index: number) => void;
  /** Called after the last paragraph; returns where to go on, or null to stop. */
  onEnd: (last: T | undefined) => Promise<{ items: T[]; index: number } | null>;
  onStop?: () => void;
  onError: (message: string) => void;
}

function sentencesOf(text: string): string[] {
  const parts = text.match(/[^.!?…]+[.!?…]+["'”’)]*|[^.!?…]+$/g) || [text];
  return parts
    .map((s) => s
      .replace(/\s*—\s*/g, ', ')
      .replace(/\s+[–-]\s+/g, ', ')
      .replace(/\.{3,}/g, '… ')
      .replace(/\s{2,}/g, ' ')
      .trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s));
}

export function useReadAloud<T extends Spoken>(options: Options<T>) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const voicesRef = useRef(voices);
  voicesRef.current = voices;
  const [status, setStatus] = useState<'idle' | 'playing' | 'paused'>('idle');
  const statusRef = useRef(status);
  const [index, setIndex] = useState(-1);
  const [total, setTotal] = useState(0);
  const [notice, setNotice] = useState('');

  const items = useRef<T[]>([]);
  const at = useRef({ item: 0, sentence: 0 });
  // Every start, pause and stop gets a new number, so late events and timers
  // from an earlier one do nothing.
  const run = useRef(0);
  const timer = useRef(0);
  // True while the next chapter loads. Asking for it twice would skip one, so
  // the buttons only note what to do once it is here.
  const waiting = useRef(false);
  const player = useRef<TtsBPlayer | null>(null);
  const neural = useRef(false);

  const change = (next: 'idle' | 'playing' | 'paused') => {
    statusRef.current = next;
    setStatus(next);
  };

  const silence = useCallback(() => {
    run.current++;
    waiting.current = false;
    window.clearTimeout(timer.current);
    player.current?.stop();
    neural.current = false;
    if (hasSynth) window.speechSynthesis.cancel();
  }, []);

  const stop = useCallback(() => {
    silence();
    change('idle');
    setIndex(-1);
    setNotice('');
    optionsRef.current.onStop?.();
  }, [silence]);

  const speak = useCallback(() => {
    if (waiting.current) return change('playing');
    silence();
    const id = run.current;
    change('playing');
    setNotice('');
    let failures = 0;
    const later = (fn: () => void, ms: number) => {
      timer.current = window.setTimeout(() => { if (run.current === id) fn(); }, ms);
    };

    // Chapter finished: ask the reader where to go on (next chapter/section).
    const advance = async () => {
      waiting.current = true;
      const next = await optionsRef.current.onEnd(items.current[items.current.length - 1]);
      if (run.current !== id) return;
      waiting.current = false;
      if (!next || !next.items[next.index]) return stop();
      items.current = next.items;
      at.current = { item: next.index, sentence: 0 };
      if (statusRef.current === 'playing') later(() => void speakRef.current(), 300);
    };

    if (optionsRef.current.prefs.engine === 'ttsb') {
      neural.current = true;
      const chunks = chunkParagraphs(items.current, at.current.item);
      if (!chunks.length) {
        void advance();
        return;
      }
      let lastPara = -1;
      const p = new TtsBPlayer({
        onChunk: (_chunk, _total, paraIndex) => {
          if (run.current !== id) return;
          at.current = { item: paraIndex, sentence: 0 };
          setIndex(paraIndex);
          setTotal(items.current.length);
          if (paraIndex !== lastPara) {
            lastPara = paraIndex;
            const item = items.current[paraIndex];
            if (item) optionsRef.current.onSpeak(item, paraIndex);
          }
        },
        onNotice: (message) => { if (run.current === id) setNotice(message); },
        onDone: () => { if (run.current === id) void advance(); },
        fallbackSpeak: (text) => new Promise<boolean>((resolve) => {
          if (!hasSynth) return resolve(false);
          const { voiceURI, rate, pitch } = optionsRef.current.prefs;
          const utterance = new SpeechSynthesisUtterance(text);
          const voice = voicesRef.current.find((v) => v.voiceURI === voiceURI) || voicesRef.current[0];
          if (voice) {
            utterance.voice = voice;
            utterance.lang = voice.lang;
          }
          utterance.rate = rate;
          utterance.pitch = pitch;
          utterance.onend = () => resolve(true);
          utterance.onerror = () => resolve(false);
          window.speechSynthesis.speak(utterance);
        }),
      });
      player.current = p;
      p.play(chunks, optionsRef.current.prefs.rate);
      return;
    }

    if (!hasSynth) {
      stop();
      optionsRef.current.onError('This browser has no built-in voice. Pick the TTS-b neural voice.');
      return;
    }

    const paragraph = async () => {
      const item = items.current[at.current.item];
      if (!item) return advance();
      const sentences = sentencesOf(item.text);
      if (at.current.sentence >= sentences.length) {
        at.current = { item: at.current.item + 1, sentence: 0 };
        return later(paragraph, sentences.length ? 350 : 0);
      }
      setIndex(at.current.item);
      setTotal(items.current.length);
      optionsRef.current.onSpeak(item, at.current.item);

      const sentence = () => {
        const text = sentences[at.current.sentence];
        if (text === undefined) return void paragraph();
        const { voiceURI, rate, pitch } = optionsRef.current.prefs;
        const utterance = new SpeechSynthesisUtterance(text);
        const voice = voicesRef.current.find((v) => v.voiceURI === voiceURI) || voicesRef.current[0];
        if (voice) {
          utterance.voice = voice;
          utterance.lang = voice.lang;
        }
        utterance.rate = rate;
        utterance.pitch = pitch;
        utterance.onend = () => {
          if (run.current !== id) return;
          failures = 0;
          at.current.sentence++;
          later(sentence, 180);
        };
        utterance.onerror = () => {
          if (run.current !== id) return;
          if (++failures >= 3) {
            stop();
            optionsRef.current.onError('This browser could not read aloud. Try another voice.');
            return;
          }
          at.current.sentence++;
          later(sentence, 150);
        };
        window.speechSynthesis.speak(utterance);
      };
      sentence();
    };
    // Chrome drops speech queued in the same moment as cancel().
    later(paragraph, 60);
  }, [silence, stop]);
  const speakRef = useRef(speak);
  speakRef.current = speak;

  const play = useCallback((list: T[], from: number) => {
    if (!canReadAloud || !list.length) return;
    waiting.current = false;
    items.current = list;
    at.current = { item: Math.max(0, Math.min(from, list.length - 1)), sentence: 0 };
    speak();
  }, [speak]);

  // Pausing the browser voice stops it and resuming repeats the sentence:
  // the browser's own pause is ignored or treated as "finished" on many
  // phones. The neural player pauses its audio element in place.
  const pause = useCallback(() => {
    if (neural.current && player.current) {
      player.current.pause();
    } else if (!waiting.current) {
      silence();
    }
    change('paused');
  }, [silence]);

  const resume = useCallback(() => {
    if (neural.current && player.current && statusRef.current === 'paused' && optionsRef.current.prefs.engine === 'ttsb') {
      change('playing');
      player.current.resume();
      return;
    }
    speak();
  }, [speak]);

  const skip = useCallback((step: number) => {
    if (waiting.current) return;
    let next = at.current.item + step;
    while (items.current[next] && !items.current[next].text) next += step;
    if (next < 0) next = 0;
    at.current = { item: Math.min(next, items.current.length), sentence: 0 };
    speak();
  }, [speak]);

  // A new voice or engine takes over at once; speed and pitch from the next
  // sentence (neural: next chunk, with a live playback-rate nudge).
  const { voiceURI, engine, rate } = options.prefs;
  useEffect(() => {
    if (engine === 'ttsb') warmTtsB();
    if (statusRef.current === 'playing') speak();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceURI, engine]);
  useEffect(() => {
    if (neural.current) player.current?.setRate(rate);
  }, [rate]);

  useEffect(() => {
    if (!hasSynth) return;
    const load = () => {
      const rank = (v: SpeechSynthesisVoice) => (/google/i.test(v.name) ? 0 : 2) + (/^en/i.test(v.lang) ? 0 : 1);
      setVoices([...window.speechSynthesis.getVoices()].sort((a, b) => rank(a) - rank(b)));
    };
    load();
    window.speechSynthesis.onvoiceschanged = load;
    return () => {
      window.speechSynthesis.onvoiceschanged = null;
      silence();
    };
  }, [silence]);

  return { status, statusRef, index, total, voices, notice, play, pause, resume, skip, stop };
}
