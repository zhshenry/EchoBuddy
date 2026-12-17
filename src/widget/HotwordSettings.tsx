import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CaretRight, DotsThree, Info, MagnifyingGlass, PencilSimple, Plus, Trash, X } from '@phosphor-icons/react';
import { hotwordKey, supportsHotwords, type Hotword, type HotwordChange } from '../../shared/hotwords';
import type { RecognitionLanguage } from '../../shared/speech-contracts';
import { useLearning, WordLearningPanel } from './WordLearning';

type Edit = { original?: string; text: string; aliases: string };
type Filter = '全部热词' | '待确认';

export function HotwordSettings({ languages }: { languages: RecognitionLanguage[] }) {
  const desktop = window.echoBuddy;
  const learning = useLearning();
  const [hotwords, setHotwords] = useState<Hotword[] | null>(null);
  const [filter, setFilter] = useState<Filter>('全部热词');
  const [query, setQuery] = useState('');
  const [edit, setEdit] = useState<Edit | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true, notified = false;
    const cancel = desktop.onHotwords(words => { notified = true; setHotwords(words); });
    void desktop.hotwords().then(words => { if (active && !notified) setHotwords(words); })
      .catch(() => { if (active) setError('无法读取热词，请重新打开热词库。'); });
    return () => { active = false; cancel(); };
  }, [desktop]);
  const editing = edit !== null;
  useEffect(() => { if (editing) dialog.current?.showModal(); }, [editing]);
  useEffect(() => { if (list.current) list.current.scrollTop = 0; }, [filter, query]);

  async function change(action: () => Promise<HotwordChange>) {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const result = await action();
      if ('error' in result) { setError(result.error); return; }
      setHotwords(result.hotwords);
      if (edit && !edit.original) {
        setFilter('全部热词');
        setQuery('');
        requestAnimationFrame(() => { if (list.current) list.current.scrollTop = list.current.scrollHeight; });
      }
      setEdit(null);
    } catch { setError('无法保存热词，请重试。'); }
    finally { setSaving(false); }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (!edit?.text.trim()) return;
    void change(() => desktop.saveHotword({ text: edit.text, aliases: edit.aliases.split('\n') }, edit.original));
  }

  function closeEditor() {
    if (saving) return;
    setEdit(null);
    setError('');
  }

  const full = supportsHotwords(languages);
  const words = hotwords ?? [];
  const counts = { 全部热词: words.length, 待确认: learning.candidates.length };
  const key = hotwordKey(query.trim().normalize('NFC'));
  const matches = (text: string) => hotwordKey(text).includes(key);
  const visible = filter === '待确认' ? [] : words
    .filter(word => !key || matches(word.text) || word.aliases.some(matches));
  const candidates = filter === '待确认' ? learning.candidates.filter(pair => matches(pair.text) || matches(pair.wrong)) : [];
  const empty = !hotwords ? error || '正在读取热词…' : key ? '没有匹配的词条' :
    filter === '待确认' ? '暂无待确认的纠错' : '暂无热词，点击「添加热词」保存常用词语。';

  return <section className="hotword-library" aria-labelledby="hotword-title">
    <div className="row hotword-heading">
      <h2 id="hotword-title">热词库</h2>
      <button type="button" disabled={!hotwords || saving} onClick={() => {
        setError(''); setEdit({ text: '', aliases: '' });
      }}><Plus size={16} />添加热词</button>
    </div>
    <div className="row hotword-tools">
      <div role="group" aria-label="筛选热词">
        {(Object.keys(counts) as Filter[]).map(name => <button key={name} type="button" aria-pressed={filter === name}
          onClick={() => setFilter(name)}>{name}<span>{counts[name]}</span></button>)}
      </div>
      <label><MagnifyingGlass size={16} /><input type="search" aria-label="搜索热词"
        placeholder="搜索热词" value={query} onChange={event => setQuery(event.target.value)} /></label>
    </div>
    {hotwords && error && !edit && <p className="hotword-error" role="alert">{error}</p>}
    <WordLearningPanel state={learning} candidates={candidates} />
    {visible.length > 0 && <div className="hotword-list" ref={list}>
      <table aria-label="已保存的热词">
        <thead><tr><th>热词</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>{visible.map((word, index) => {
          const mapped = word.aliases.length > 0;
          const menu = 'hotword-menu-' + index;
          return <tr key={word.text}>
            <td title={word.text}>{word.text}</td>
            <td><small data-active={full || mapped}>{full ? '已启用' : mapped ? '仅纠错' : '已保存'}</small></td>
            <td>
              <button type="button" aria-label={`编辑 ${word.text}`} title="编辑" disabled={saving} onClick={() => {
                setError(''); setEdit({ original: word.text, text: word.text, aliases: word.aliases.join('\n') });
              }}><PencilSimple size={16} /></button>
              <button type="button" aria-label={`更多操作 ${word.text}`} title="更多操作" disabled={saving} popoverTarget={menu}><DotsThree size={20} /></button>
              <div id={menu} popover="auto" className="hotword-menu">
                <button type="button" aria-label={`删除 ${word.text}`} disabled={saving} popoverTarget={menu} popoverTargetAction="hide"
                  onClick={() => void change(() => desktop.deleteHotword(word.text))}><Trash size={15} />删除热词</button>
              </div>
            </td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
    {!visible.length && !candidates.length && <p className="hotword-empty" role="status">{empty}</p>}
    <footer><Info size={15} /><span className="hotword-status" role="status">{full
      ? '短听写会自动识别所选的普通话或英语片段，优先使用热词。'
      : '选择普通话或英语即可优先识别热词。其他语言仍会应用已保存的纠错。'}</span>
      <button type="button" onClick={() => void desktop.openSettings('voice')}>识别语言<CaretRight size={12} /></button>
    </footer>
    {edit && <dialog className="learning-dialog hotword-editor" ref={dialog} aria-labelledby="hotword-edit-title"
      onCancel={event => { event.preventDefault(); closeEditor(); }}>
      <header><h2 id="hotword-edit-title">{edit.original ? '编辑热词' : '添加热词'}</h2>
        <button type="button" aria-label="关闭" disabled={saving} onClick={closeEditor}><X size={18} /></button>
      </header>
      <form onSubmit={save}>
        <label>标准写法<input autoFocus value={edit.text} placeholder="例如：高保真" readOnly={saving}
          onChange={event => setEdit({ ...edit, text: event.target.value })} /></label>
        <details>
          <summary>高级选项</summary>
          <label>常见误写（选填）<textarea rows={3} placeholder="例如：高保珍，每行一种" value={edit.aliases} readOnly={saving}
            onChange={event => setEdit({ ...edit, aliases: event.target.value })} /></label>
        </details>
        {error && <p className="hotword-error" role="alert">{error}</p>}
        <footer><button type="button" disabled={saving} onClick={closeEditor}>取消</button>
          <button type="submit" disabled={!edit.text.trim() || saving}>保存</button></footer>
      </form>
    </dialog>}
  </section>;
}
