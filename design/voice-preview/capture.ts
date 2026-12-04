import { encodeSpeechWave } from 'ono-audio';

export type Source = 'sample' | 'microphone';
type Events = {
  level(value: number): void;
  words(lines: string[], draft: string): void;
  ended(): void;
};
const rate = 16000;

async function recognize(frames: Float32Array[], length: number) {
  const pcm = new Float32Array(length);
  let offset = 0;
  for (const frame of frames) { pcm.set(frame, offset); offset += frame.length; }
  const response = await fetch('/speech/text', {
    method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: encodeSpeechWave(pcm),
  });
  if (!response.ok) throw new Error('本地转写未完成，请重试。');
  return String((await response.json()).text).trim();
}

export class Capture {
  private context?: AudioContext;
  private stream?: MediaStream;
  private source?: AudioBufferSourceNode | MediaStreamAudioSourceNode;
  private worklet?: AudioWorkletNode;
  private finalFrame?: () => void;
  private closed = false;
  private frames: Float32Array[] = [];
  private length = 0;
  private silence = 0;
  private hasVoice = false;
  private segment = 0;
  private lastDraft = 0;
  private makingDraft = false;
  private pending = Promise.resolve();
  private error?: Error;
  private lines: string[] = [];
  private draft = '';
  constructor(private events: Events) {}
  confirmed() { return [...this.lines]; }

  async start(source: Source) {
    const ctx = this.context = new AudioContext({ sampleRate: rate });
    const resume = ctx.resume();
    const audio = source === 'sample'
      ? fetch('/sample.wav').then(response => response.arrayBuffer()).then(buffer => ctx.decodeAudioData(buffer))
      : navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }, video: false })
          .then(stream => {
            if (this.closed) stream.getTracks().forEach(track => track.stop());
            else this.stream = stream;
            return stream;
          });
    const [input] = await Promise.all([
      audio, resume, ctx.audioWorklet.addModule('/frames.js'),
      fetch('/speech/ready', { method: 'POST' }).then(response => {
        if (!response.ok) throw new Error('本地语音引擎未就绪。');
      }),
    ]);
    if (this.closed) return;
    const worklet = this.worklet = new AudioWorkletNode(ctx, 'voice-frames');
    worklet.port.onmessage = ({ data }) => {
      if (data === 'end') this.finalFrame?.();
      else this.accept(data);
    };
    const mute = ctx.createGain();
    mute.gain.value = 0;
    worklet.connect(mute).connect(ctx.destination);
    if (input instanceof AudioBuffer) {
      const sample = this.source = ctx.createBufferSource();
      sample.buffer = input;
      sample.connect(worklet);
      const monitor = ctx.createGain();
      monitor.gain.value = 0.55;
      sample.connect(monitor).connect(ctx.destination);
      sample.onended = () => this.events.ended();
      sample.start();
    } else {
      for (const track of input.getAudioTracks()) track.onended = () => this.events.ended();
      this.source = ctx.createMediaStreamSource(input);
      this.source.connect(worklet);
    }
  }

  private accept(frame: Float32Array) {
    let energy = 0;
    for (const sample of frame) energy += sample * sample;
    const rms = Math.sqrt(energy / frame.length);
    this.events.level(Math.min(1, rms * 6));
    this.frames.push(frame);
    this.length += frame.length;
    if (rms > 0.009) { this.hasVoice = true; this.silence = 0; }
    else this.silence += frame.length;
    // Bound each request. Keep quiet audio as well so a soft onset survives.
    if ((this.hasVoice && this.silence >= rate * 0.64) || this.length >= rate * 14) {
      this.commit();
      return;
    }
    if (!this.closed && this.hasVoice && !this.makingDraft && this.length - this.lastDraft >= rate * 1.65) {
      this.lastDraft = this.length;
      const segment = this.segment;
      this.makingDraft = true;
      void recognize(this.frames, this.length).then(text => {
        if (!this.closed && segment === this.segment && text) {
          this.draft = text;
          this.events.words(this.lines, text);
        }
      }).catch(() => { /* The final pass still receives the complete segment. */ })
        .finally(() => { this.makingDraft = false; });
    }
  }

  private commit() {
    const frames = this.frames, length = this.length;
    this.frames = [];
    this.length = this.silence = this.lastDraft = 0;
    this.hasVoice = false;
    this.segment++;
    this.draft = '';
    if (length < 512) return;
    this.pending = this.pending.then(async () => {
      const text = await recognize(frames, length);
      if (text) this.lines.push(text);
      this.events.words([...this.lines], this.draft);
    }).catch(error => { this.error = error; });
  }

  async stop(): Promise<string[]> {
    this.closed = true;
    if (this.source instanceof AudioBufferSourceNode) {
      this.source.onended = null;
      this.source.stop();
    }
    this.source?.disconnect();
    this.stream?.getTracks().forEach(track => { track.onended = null; track.stop(); });
    if (this.worklet && this.context?.state === 'running') {
      await new Promise<void>(resolve => {
        const timer = window.setTimeout(resolve, 200);
        this.finalFrame = () => { clearTimeout(timer); resolve(); };
        this.worklet!.port.postMessage('end');
      });
      this.worklet.port.onmessage = null;
    }
    this.worklet?.disconnect();
    if (this.context && this.context.state !== 'closed') await this.context.close();
    this.commit();
    await this.pending;
    this.events.level(0);
    if (this.error) throw this.error;
    return this.lines;
  }
}
