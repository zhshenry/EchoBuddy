import { useEffect, useRef, useState } from 'react';
import { ArrowClockwise, CheckCircle, Copy, FolderOpen, Pause, PencilSimple, Play, Sparkle, SpeakerHigh, WarningCircle } from '@phosphor-icons/react';
import { clock } from './App';

const LINES = [
  { id: 'l1', time: 14, speaker: '我', source: '麦克风', text: '今天只确认第一期范围，先做整句整理、翻译和会议摘要。' },
  { id: 'l2', time: 38, speaker: '陈明', source: '电脑声音', text: '保留离线识别，AI 服务由用户配置，只发需要处理的文字。' },
  { id: 'l3', time: 65, speaker: '小王', source: '电脑声音', text: '我来负责兼容性测试，12 月 6 日晚上把结果发给大家。' },
  { id: 'l4', time: 140, speaker: '我', source: '麦克风', text: '发版改到 12 月 7 日，自动学词放下一期，先不要做联网搜索。' },
  { id: 'l5', time: 222, speaker: '陈明', source: '电脑声音', text: '会议摘要里的结论要能点回原文，负责人和日期没说清楚就留待确认。' },
  { id: 'l6', time: 370, speaker: '小王', source: '电脑声音', text: '金额和否定句也加到测试里，尤其是“先不要上线”。' },
  { id: 'l7', time: 515, speaker: '我', source: '麦克风', text: '模型服务的维护人还没定，周会上再确认。' },
];

export function Meeting({ scenario, configured, modelName, openConfig, notify }) {
  const [title, setTitle] = useState('产品例会 14:00');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const [tab, setTab] = useState('summary');
  const [summary, setSummary] = useState('empty');
  const [hasSummary, setHasSummary] = useState(false);
  const [summaryError, setSummaryError] = useState('');
  const [progress, setProgress] = useState(0);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [highlight, setHighlight] = useState('');
  const [speakers, setSpeakers] = useState(false);
  const timer = useRef();
  const generation = useRef(0);
  const list = useRef();
  const cancelled = useRef(false);
  useEffect(() => () => { generation.current++; clearInterval(timer.current); }, []);
  useEffect(() => {
    if (!playing) return;
    const interval = setInterval(() => setTime(previous => { if (previous >= 1115) { setPlaying(false); return 1115; } return previous + 1; }), 1000);
    return () => clearInterval(interval);
  }, [playing]);
  useEffect(() => { if (tab === 'transcript' && highlight) list.current?.querySelector(`[data-line="${highlight}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, [tab, highlight]);
  function generate() {
    if (!configured) { openConfig(); return; }
    const id = ++generation.current;
    clearInterval(timer.current); setSummary('loading'); setProgress(0); setSummaryError('');
    let step = 0;
    timer.current = setInterval(() => { if (generation.current !== id) return; step++; setProgress(step); if (step === 3) {
      clearInterval(timer.current);
      if (scenario === 'offline') { setSummary(hasSummary ? 'ready' : 'failed'); if (hasSummary) setSummaryError('更新失败，已保留上一次摘要。'); }
      else { setSummary('ready'); setHasSummary(true); }
    } }, 650);
  }
  function source(id) { const line = LINES.find(item => item.id === id); setTime(line.time); setHighlight(id); setTab('transcript'); setPlaying(false); }
  const Source = ({ id }) => <button className="eb-source-link" onClick={() => source(id)} title="定位原文和录音"><Play size={10} weight="fill" />{clock(LINES.find(line => line.id === id).time)}</button>;
  const copySummary = async () => { try { await navigator.clipboard.writeText('会议摘要\n第一期支持整句整理、翻译和会议摘要。保留离线识别。计划 12 月 7 日发布。\n待办：小王于 12 月 6 日晚反馈兼容性测试结果。\n待确认：模型服务维护人。'); notify('已复制会议摘要'); } catch { notify('浏览器未允许复制，请选中文字复制'); } };
  return <div className="eb-meeting-layout"><nav className="eb-history" aria-label="会议列表"><h2>今天</h2><button aria-current="true" onClick={() => { setTime(0); setTab('summary'); }}><strong>{title}</strong><span>18:35</span></button></nav>
    <article className="eb-meeting-review"><div className="eb-meeting-heading"><div>{editing ? <input className="eb-inline-name eb-meeting-name" aria-label="修改会议名称" autoFocus value={draft} onFocus={event => event.currentTarget.select()} onChange={event => setDraft(event.target.value)} onKeyDown={event => {
      if (event.key === 'Escape') { cancelled.current = true; setEditing(false); }
      if (event.key === 'Enter') event.currentTarget.blur();
    }} onBlur={() => { if (!cancelled.current && draft.trim()) setTitle(draft.trim()); setEditing(false); }} /> : <button className="eb-name-button eb-meeting-name" title="修改会议名称" onClick={() => { cancelled.current = false; setDraft(title); setEditing(true); }}>{title}<PencilSimple size={14} /></button>}
      <p>麦克风 · 电脑声音<span>12 月 4 日</span></p></div><button className="eb-button" onClick={() => notify('正式版会打开这场会议的本机录音文件夹')}><FolderOpen size={16} />录音文件夹</button></div>
      <div className="eb-player"><button className="eb-play" aria-label={playing ? '暂停回放' : '播放录音'} onClick={() => setPlaying(!playing)}>{playing ? <Pause size={19} weight="fill" /> : <Play size={19} weight="fill" />}</button><input type="range" aria-label="录音播放进度" min="0" max="1115" value={time} onChange={event => setTime(Number(event.target.value))} /><span>{clock(time)} / 18:35</span><SpeakerHigh size={17} /></div>
      <div className="eb-meeting-toolbar"><div className="eb-meeting-tabs" role="tablist" aria-label="会议内容"><button role="tab" aria-selected={tab === 'transcript'} onClick={() => setTab('transcript')}>转写原文</button><button role="tab" aria-selected={tab === 'summary'} onClick={() => setTab('summary')}>会议摘要<Sparkle size={14} /></button></div><button className="eb-link eb-muted-link" onClick={() => setSpeakers(!speakers)}>说话人 · 3</button></div>
      {speakers && <div className="eb-speaker-list"><span>我 <small>本人</small></span><span>陈明</span><span>小王</span></div>}
      {tab === 'transcript' ? <div ref={list} className="eb-transcript-list"><div className="eb-row-line"><h2>转写结果</h2><span className="eb-caption">转写完成</span></div>{LINES.map(line => <div className={`eb-transcript-row ${highlight === line.id ? 'is-highlighted' : ''}`} data-line={line.id} key={line.id}><button className="eb-time-button" onClick={() => { setTime(line.time); setHighlight(line.id); }}>{clock(line.time)}</button><strong>{line.speaker}</strong><span>{line.source}</span><p>{line.text}</p></div>)}</div> : <div className="eb-summary">
        {summary === 'empty' || summary === 'failed' ? <div className="eb-summary-empty">{summary === 'failed' ? <WarningCircle size={30} /> : <Sparkle size={30} />}<h2>{summary === 'failed' ? '暂时无法生成摘要' : '把这场会议整理成重点'}</h2><p>{summary === 'failed' ? '文字模型暂不可用，录音和转写原文都已保留。' : '提炼会议结论和待办，每条重点都能回到原文。'}</p><button className="eb-button eb-soft" onClick={generate}>{summary === 'failed' ? '重试生成' : configured ? '生成摘要' : '配置文字模型'}</button><small>仅发送这场会议的转写文字，音频留在本机。</small></div> : summary === 'loading' ?
          <div className="eb-summary-empty"><Sparkle className="eb-spin" size={30} /><h2>正在整理会议…</h2><p>{['提取各段重点', '核对结论与原文出处', '整理待办和待确认事项'][Math.min(progress, 2)]}</p><progress value={progress + 1} max="4" aria-label="摘要生成进度" /><button className="eb-button" onClick={() => { generation.current++; clearInterval(timer.current); setSummary(hasSummary ? 'ready' : 'empty'); }}>取消生成</button></div> : <>
            <div className="eb-summary-actions"><span className="eb-caption"><CheckCircle size={14} />已生成 · {modelName}</span><div className="eb-actions"><button className="eb-link eb-muted-link" onClick={generate}><ArrowClockwise size={13} />重新生成</button><button className="eb-button eb-small" onClick={copySummary}><Copy size={13} />复制摘要</button></div></div>
            {summaryError && <p className="eb-hint" role="status">{summaryError}</p>}
            <section className="eb-summary-section"><h2>会议概览</h2><p>第一期聚焦整句整理、翻译和会议摘要，保留离线识别，AI 服务由用户自行配置。<Source id="l1" /><Source id="l2" /></p></section>
            <section className="eb-summary-section"><h2>已确认的结论</h2><ul><li>第一期先做三项核心能力；自动学词留到下一期，暂不接联网搜索。<Source id="l4" /></li><li>计划于 12 月 7 日发布。<Source id="l4" /></li><li>摘要中的结论关联原文，没有明确负责人或日期时标为待确认。<Source id="l5" /></li></ul></section>
            <section className="eb-summary-section"><h2>待办</h2><div className="eb-task"><strong>完成兼容性测试并反馈结果</strong><p>小王 · 12 月 6 日晚<Source id="l3" /></p></div><div className="eb-task"><strong>把金额和否定句加入测试范围</strong><p>负责人、截止时间待确认<Source id="l6" /></p></div></section>
            <section className="eb-summary-section eb-pending-section"><h2>待确认</h2><p>AI 模型服务由谁维护，会议中尚未确定。<Source id="l7" /></p></section>
          </>}
      </div>}
    </article>
  </div>;
}
