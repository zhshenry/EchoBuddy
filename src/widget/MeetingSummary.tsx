import { useEffect, useMemo, useState } from 'react';
import type { MeetingLine, MeetingRecord, MeetingSpeaker } from '../../shared/meeting-contracts';
import type { MeetingSummaryState, SummaryStatement, TextServiceState } from '../../shared/text-processing';

const desktop = window.echoBuddy;
const clock = (ms: number) => [Math.floor(ms / 60000), Math.floor(ms / 1000) % 60].map(value => String(value).padStart(2, '0')).join(':');

export function MeetingSummary({ record, lines, service, name, onSource }: {
  record: MeetingRecord; lines: MeetingLine[]; service: TextServiceState;
  name: (speaker: MeetingSpeaker) => string; onSource: (line: MeetingLine) => void;
}) {
  const [state, setState] = useState<MeetingSummaryState | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let mounted = true, notified = false;
    const unsubscribe = desktop.text.onSummary(value => {
      if (value.id === record.id) { notified = true; setState(value); }
    });
    void desktop.text.summary(record.id).then(value => { if (mounted && !notified) setState(value); })
      .catch(() => { if (mounted) setError('无法读取会议摘要，原始转写仍可查看。'); });
    return () => { mounted = false; unsubscribe(); };
  }, [record.id, record.status, record.processedMs]);
  const sourceMap = useMemo(() => new Map(lines.map(line => [line.id, line])), [lines]);
  const running = state?.phase === 'running';
  const summary = state?.summary;
  const render = (text: string) => text.replace(/\{\{speaker:([^}]+)\}\}/g, (_, id: string) => {
    const speaker = lines.find(line => String(line.speaker) === id)?.speaker;
    return speaker === undefined ? '待确认' : name(speaker);
  });
  function generate() {
    setError('');
    void desktop.text.generateSummary(record.id).catch(() => setError('无法开始生成，请检查文字模型配置或等待当前任务完成。'));
  }
  function sources(item: SummaryStatement) {
    return <span className="meeting-summary-sources">{item.sourceLineIds.map(id => {
      const line = sourceMap.get(id);
      return <button type="button" key={id} disabled={!line} title={line ? '查看对应转写并定位录音' : '对应原文已更新'}
        onClick={() => line && onSource(line)}>{line ? clock(line.startMs) : '原文已更新'}</button>;
    })}</span>;
  }
  return <section className="meeting-summary" aria-label="会议摘要">
    <div className="text-section-heading"><h3>会议摘要</h3><div className="meeting-summary-actions">
      {summary && <button type="button" className="text-link" onClick={() => void desktop.text.copySummary(record.id).catch(() => setError('复制未完成，请重试。'))}>复制摘要</button>}
      {running ? <button type="button" className="text-soft-button" onClick={() => void desktop.text.cancelSummary(record.id).catch(() => setError('取消未完成，请重试。'))}>取消生成</button>
        : <button type="button" className="text-soft-button" disabled={!state || !service.configured || record.status !== 'ready' || !lines.length} onClick={generate}>{summary ? '重新生成' : '生成摘要'}</button>}
    </div></div>
    {running && <p className="text-hint" role="status">正在整理会议文字…{state.total > 0 && ` ${state.completed} / ${state.total}`}，原文和录音仍可查看。</p>}
    {(error || state?.error) && <p className="text-error" role="status">{error || state?.error}</p>}
    {state?.stale && <p className="meeting-warning" role="status">原始转写已更新，当前显示的是上一版摘要，可重新生成。</p>}
    {!summary && !running && <div className="meeting-summary-empty"><strong>把会议转写整理成概览、决议和待办</strong>
      <p>{!service.configured ? '先在「语音 → AI 文字服务（LLM）」配置模型。' : record.status !== 'ready' ? '转写完成后可生成摘要。' : '点击生成后，将这场会议的转写文字交给已配置的模型，录音留在本机。'}</p></div>}
    {summary && <>
      <p className="text-hint meeting-summary-meta">{summary.model} · {new Date(summary.createdAt).toLocaleString('zh-CN')} · AI 生成，请对照原文核对。</p>
      <section className="meeting-summary-section"><h4>会议概览</h4><p>{render(summary.content.overview.text)}{sources(summary.content.overview)}</p></section>
      <section className="meeting-summary-section"><h4>主要决议</h4>{summary.content.decisions.length ? <ul>{summary.content.decisions.map((item, index) => <li key={index}>{render(item.text)}{sources(item)}</li>)}</ul> : <p className="text-hint">未提取到明确决议。</p>}</section>
      <section className="meeting-summary-section"><h4>待办事项</h4>{summary.content.tasks.length ? <ul className="meeting-summary-tasks">{summary.content.tasks.map((item, index) => <li key={index}><p>{render(item.text)}{sources(item)}</p><span>负责人：{item.ownerSpeakerId === null ? '待确认' : name(item.ownerSpeakerId)}</span><span>截止时间：{item.dueText || '待确认'}</span></li>)}</ul> : <p className="text-hint">未提取到明确待办。</p>}</section>
      <section className="meeting-summary-section"><h4>待确认事项</h4>{summary.content.openQuestions.length ? <ul>{summary.content.openQuestions.map((item, index) => <li key={index}>{render(item.text)}{sources(item)}</li>)}</ul> : <p className="text-hint">暂无。</p>}</section>
    </>}
  </section>;
}
