'use client';

/**
 * Web Audio fragment playback (§4).
 *
 * `<audio>` plus `setTimeout` cannot reliably play a 100ms fragment — timer
 * jitter is comparable to the clip length. Scheduling on the audio clock with
 * `source.start(when, offset, duration)` is sample-accurate instead.
 */

/** Fade length at each end, seconds. Without it every fragment clicks audibly. */
const FADE_S = 0.005;
/** Tiny scheduling lead so the graph is connected before playback starts. */
const LEAD_S = 0.02;

export class FragmentPlayer {
  private ctx: AudioContext | null = null;
  private buffer: AudioBuffer | null = null;
  private active: AudioBufferSourceNode | null = null;
  /** Identifies which round the decoded buffer belongs to. */
  private loadedRoundId: string | null = null;

  /**
   * Create or resume the AudioContext. MUST be called from inside a user
   * gesture handler — browsers refuse to start audio otherwise, and a context
   * created at module load is born suspended (§4).
   */
  async unlock(): Promise<AudioContext> {
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctor();
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    return this.ctx;
  }

  /**
   * Whether the decoded buffer belongs to this specific round.
   *
   * Deliberately not a bare `ready` flag: "some buffer is loaded" says nothing
   * about which song it is, so callers gating on it were relying on an external
   * `reset()` to stay correct.
   */
  hasRound(roundId: string) {
    return this.loadedRoundId === roundId && this.buffer !== null;
  }

  /** Full decoded length in ms, for the reveal screen's progress sweep. */
  get durationMs() {
    return this.buffer ? this.buffer.duration * 1000 : 0;
  }

  /**
   * Fetch and decode the round's preview, once. The AudioBuffer is cached for
   * the round's lifetime so replays are instant and cost no network.
   *
   * The bytes come through our own proxy, which is what makes this possible at
   * all: Deezer's and Apple's CDNs send no permissive CORS headers, so a direct
   * fetch would be blocked before `decodeAudioData` ever ran.
   */
  async load(roundId: string): Promise<void> {
    if (this.loadedRoundId === roundId && this.buffer) return;

    const ctx = await this.unlock();
    const res = await fetch(`/api/audio/${roundId}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`audio ${res.status}`);

    const bytes = await res.arrayBuffer();
    // decodeAudioData handles Deezer's MP3 and iTunes' m4a alike.
    this.buffer = await ctx.decodeAudioData(bytes);
    this.loadedRoundId = roundId;
  }

  /** Cut any fragment that is currently sounding. */
  stop() {
    if (!this.active) return;
    try {
      this.active.stop();
    } catch {
      /* already ended */
    }
    this.active = null;
  }

  /**
   * Play `durationMs` of audio starting `offsetMs` into the clip.
   *
   * Returns when playback finishes, so callers can drive a progress sweep.
   */
  async play(offsetMs: number, durationMs: number): Promise<void> {
    const ctx = await this.unlock();
    if (!this.buffer) throw new Error('no buffer loaded');

    this.stop();

    const start = ctx.currentTime + LEAD_S;
    const dur = Math.min(durationMs / 1000, Math.max(0, this.buffer.duration - offsetMs / 1000));
    if (dur <= 0) return;

    // At 0.1s a 5ms fade is already a twentieth of the fragment, so shrink it
    // for very short stages rather than eating the audible part.
    const fade = Math.min(FADE_S, dur / 4);

    const source = ctx.createBufferSource();
    source.buffer = this.buffer;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(1, start + fade);
    gain.gain.setValueAtTime(1, start + dur - fade);
    gain.gain.linearRampToValueAtTime(0, start + dur);

    source.connect(gain).connect(ctx.destination);
    source.start(start, offsetMs / 1000, dur);
    this.active = source;

    await new Promise<void>((resolve) => {
      source.onended = () => {
        if (this.active === source) this.active = null;
        resolve();
      };
    });
  }

  /** Drop the decoded buffer when moving to a new round. */
  reset() {
    this.stop();
    this.buffer = null;
    this.loadedRoundId = null;
  }
}

/** One player per tab; the AudioContext is a scarce resource. */
let singleton: FragmentPlayer | null = null;
export function fragmentPlayer(): FragmentPlayer {
  if (!singleton) singleton = new FragmentPlayer();
  return singleton;
}
