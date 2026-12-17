import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DictationState, WriteTiming } from '../../shared/desktop';
import { joinDictation, repairDictationPunctuation } from '../../shared/dictation-text';
import { Capture } from './capture';

export function useCapture({ phase, sessionId, clearRevision, hotwordsActive }: DictationState, timing: WriteTiming) {
  const running = useRef<{ id: string; capture: Capture; stopping: boolean; published: string } | undefined>(undefined);
  const [levels, setLevels] = useState<number[]>(Array(25).fill(0));
  const [lines, setLines] = useState<string[]>([]);
  const [draft, setDraft] = useState('');

  useLayoutEffect(() => { setLines([]); setDraft(''); }, [clearRevision]);

  useEffect(() => {
    const desktop = window.echoBuddy;
    if (!sessionId) {
      setDraft('');
      const current = running.current;
      if (current && !current.stopping) {
        current.stopping = true;
        void current.capture.stop().catch(() => {}).finally(() => { if (running.current === current) running.current = undefined; });
      }
      return;
    }
    if (phase === 'preparing' && running.current?.id !== sessionId) {
      setLines([]); setDraft(''); setLevels(Array(25).fill(0));
      // Later words can confirm the spelling before a phrase with hotwords is written.
      const capture = new Capture(sessionId, {
        level: value => setLevels(old => [...old.slice(1), value]),
        words: (confirmed, partial) => { setLines(confirmed); setDraft(partial); },
        progress: timing === 'streaming' ? confirmed => {
          const text = repairDictationPunctuation(joinDictation(confirmed), current.published).replace(/[。，]$/, '');
          if (!text.startsWith(current.published) || text === current.published) return;
          current.published = text;
          void desktop.writeProgress(sessionId, text).catch(() => {});
        } : undefined,
        ended: () => { if (!running.current?.stopping) void desktop.toggle(); },
      }, !hotwordsActive);
      const current = { id: sessionId, capture, stopping: false, published: '' };
      running.current = current;
      void capture.start().then(() => {
        if (running.current === current && !current.stopping) return desktop.recording(sessionId);
      }).catch(async error => {
        if (running.current !== current || current.stopping) return;
        current.stopping = true;
        await capture.stop().catch(() => {});
        const message = error?.name === 'NotAllowedError' ? '请在 Windows 隐私设置里允许桌面应用访问麦克风。'
          : error?.name === 'NotFoundError' ? '未找到麦克风，请接入后重试。'
          : '无法开始录音，请检查麦克风后重试。';
        await desktop.complete(sessionId, '', message);
        if (running.current === current) running.current = undefined;
      });
    }
    if (phase === 'finishing') {
      const current = running.current;
      if (current?.id === sessionId && !current.stopping) {
        current.stopping = true;
        void (async () => {
          try {
            const raw = joinDictation(await current.capture.stop());
            const text = repairDictationPunctuation(raw, current.published);
            if (text !== raw) setLines([text]);
            await desktop.complete(sessionId, text);
          } catch {
            await desktop.complete(sessionId, joinDictation(current.capture.confirmed()), '本地转写未完成，已保留识别出的文字。');
          } finally {
            if (running.current === current) running.current = undefined;
          }
        })();
      } else if (!current) void desktop.complete(sessionId, '');
    }
  }, [phase, sessionId, timing, hotwordsActive]);

  return { levels, lines, draft };
}
