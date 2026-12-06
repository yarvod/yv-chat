export interface CallTonePlayer {
  unlock(): void
  startIncoming(): void
  startOutgoing(): void
  stop(): void
  dispose(): void
}

type ToneKind = 'incoming' | 'outgoing'

/*
 * Signal chain: voice envelope -> tone bus -> master gain -> limiter -> speakers.
 *
 * The limiter keeps overlapping ringtone notes from clipping. Browser
 * compressors add automatic make-up gain, so with these settings the ringtone
 * peaks around -4 dBFS and the ringback around -10 dBFS.
 */
const MASTER_LEVEL = 0.8
const LIMITER = {
  thresholdDb: -9,
  kneeDb: 2,
  ratio: 20,
  attackSeconds: 0.003,
  releaseSeconds: 0.15,
} as const

/** Room for a tone that is fading out before the next one starts. */
const START_DELAY_SECONDS = 0.06
/** Cycles are scheduled this far past one period, so timer jitter cannot starve them. */
const LOOKAHEAD_SECONDS = 0.5
/** Fade applied by stop(): short enough to feel immediate, long enough not to click. */
const RELEASE_SECONDS = 0.025
const STOP_PADDING_SECONDS = 0.005

/**
 * European/Russian ringback: 425 Hz, 1 s on, 4 s off. Faint 2nd and 3rd
 * harmonics keep the tone audible on phone speakers that roll off below
 * 500 Hz without changing its familiar pitch.
 */
const RINGBACK = {
  frequency: 425,
  /** Sine amplitudes by harmonic number (index 0 is the DC term). */
  harmonics: [0, 1, 0.22, 0.08],
  level: 0.22,
  onSeconds: 1,
  periodSeconds: 5,
  rampSeconds: 0.02,
} as const

/**
 * Incoming ringtone: a rising E-major arpeggio played twice, then a pause.
 * Each note is a triangle body plus a quiet sine "chime" two octaves up that
 * decays quickly, giving a soft mallet attack.
 */
const RINGTONE = {
  notes: [
    { offsetSeconds: 0, frequency: 659.25, decaySeconds: 0.9 }, // E5
    { offsetSeconds: 0.15, frequency: 830.61, decaySeconds: 0.9 }, // G#5
    { offsetSeconds: 0.3, frequency: 987.77, decaySeconds: 1.3 }, // B5
  ],
  phraseOffsetsSeconds: [0, 0.75],
  periodSeconds: 3.2,
  attackSeconds: 0.01,
  tailSeconds: 0.02,
  bodyLevel: 0.4,
  chimeLevel: 0.12,
  chimeRatio: 4,
  chimeDecaySeconds: 0.25,
  /** Exponential ramps cannot reach zero; a final linear ramp finishes from here. */
  silentLevel: 0.0005,
} as const

interface ToneOutput {
  readonly context: AudioContext
  readonly master: GainNode
  readonly limiter: DynamicsCompressorNode
  readonly ringbackWave: PeriodicWave
}

interface ToneVoice {
  readonly oscillator: OscillatorNode
  readonly envelope: GainNode
  readonly startAt: number
}

interface ToneSession {
  readonly kind: ToneKind
  readonly output: ToneOutput
  readonly bus: GainNode
  readonly voices: Set<ToneVoice>
  timer: ReturnType<typeof setInterval> | null
  nextCycleAt: number | null
  released: boolean
  closed: boolean
}

function cycleSeconds(kind: ToneKind): number {
  return kind === 'outgoing' ? RINGBACK.periodSeconds : RINGTONE.periodSeconds
}

function stopOscillator(oscillator: OscillatorNode, when = 0): void {
  try {
    oscillator.stop(when)
  } catch (error) {
    // Older WebKit rejects a second stop(); the node still ends at its first
    // stop time and is silenced by the bus fade or disconnect meanwhile.
    if (!(error instanceof DOMException)) throw error
  }
}

/**
 * Synthesizes call ringback and ringtone with Web Audio, so no audio files are
 * shipped. Tones are scheduled on the AudioContext clock one cadence cycle
 * ahead; a single interval per active tone tops the schedule up.
 */
export class BrowserCallToneService implements CallTonePlayer {
  private context: AudioContext | null = null
  private output: ToneOutput | null = null
  private session: ToneSession | null = null
  private disposed = false

  constructor() {
    document.addEventListener('pointerdown', this.unlock, true)
    document.addEventListener('keydown', this.unlock, true)
  }

  readonly unlock = (): void => {
    if (this.disposed) return
    const context = this.ensureContext()
    if (context) this.resume(context)
  }

  startIncoming(): void {
    this.start('incoming')
  }

  startOutgoing(): void {
    this.start('outgoing')
  }

  stop(): void {
    const session = this.session
    if (!session) return
    this.session = null
    this.release(session, false)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const session = this.session
    this.session = null
    if (session) this.release(session, true)
    document.removeEventListener('pointerdown', this.unlock, true)
    document.removeEventListener('keydown', this.unlock, true)
    this.output?.master.disconnect()
    this.output?.limiter.disconnect()
    this.output = null
    void this.context?.close().catch(() => undefined)
    this.context = null
  }

  private start(kind: ToneKind): void {
    if (this.disposed) return
    const current = this.session
    if (current?.kind === kind && current.output.context.state !== 'closed') {
      // Already ringing: keep the running cadence instead of stacking a new one.
      this.pump(current)
      return
    }
    this.stop()
    const output = this.ensureOutput()
    if (!output) return
    const bus = output.context.createGain()
    bus.gain.value = 1
    bus.connect(output.master)
    const session: ToneSession = {
      kind,
      output,
      bus,
      voices: new Set(),
      timer: null,
      nextCycleAt: null,
      released: false,
      closed: false,
    }
    this.session = session
    session.timer = setInterval(() => this.pump(session), cycleSeconds(kind) * 1000)
    this.pump(session)
  }

  /** Schedule every cycle that starts before the look-ahead horizon. Idempotent. */
  private pump(session: ToneSession): void {
    if (session !== this.session) return
    const { context } = session.output
    if (context.state !== 'running') {
      this.resume(context)
      return
    }
    const period = cycleSeconds(session.kind)
    const now = context.currentTime
    let cycleAt = session.nextCycleAt
    // A stalled timer or a suspended context leaves the cadence in the past:
    // restart it rather than firing a burst of overdue cycles.
    if (cycleAt === null || cycleAt < now) cycleAt = now + START_DELAY_SECONDS
    const horizon = now + period + LOOKAHEAD_SECONDS
    while (cycleAt < horizon) {
      if (session.kind === 'outgoing') this.scheduleRingback(session, cycleAt)
      else this.scheduleRingtone(session, cycleAt)
      cycleAt += period
    }
    session.nextCycleAt = cycleAt
  }

  private resume(context: AudioContext): void {
    if (context.state === 'closed') return
    void context.resume().then(() => {
      const session = this.session
      if (session?.output.context === context && context.state === 'running') this.pump(session)
    }, () => undefined)
  }

  private scheduleRingback(session: ToneSession, at: number): void {
    const { context, ringbackWave } = session.output
    const oscillator = context.createOscillator()
    oscillator.setPeriodicWave(ringbackWave)
    oscillator.frequency.value = RINGBACK.frequency
    const envelope = this.createEnvelope(context)
    const end = at + RINGBACK.onSeconds
    envelope.gain.setValueAtTime(0, at)
    envelope.gain.linearRampToValueAtTime(RINGBACK.level, at + RINGBACK.rampSeconds)
    envelope.gain.setValueAtTime(RINGBACK.level, end - RINGBACK.rampSeconds)
    envelope.gain.linearRampToValueAtTime(0, end)
    this.addVoice(session, oscillator, envelope, at, end + STOP_PADDING_SECONDS)
  }

  private scheduleRingtone(session: ToneSession, at: number): void {
    for (const phraseOffset of RINGTONE.phraseOffsetsSeconds) {
      for (const note of RINGTONE.notes) {
        const noteAt = at + phraseOffset + note.offsetSeconds
        this.strike(session, 'triangle', note.frequency, noteAt, RINGTONE.bodyLevel, note.decaySeconds)
        this.strike(
          session,
          'sine',
          note.frequency * RINGTONE.chimeRatio,
          noteAt,
          RINGTONE.chimeLevel,
          RINGTONE.chimeDecaySeconds,
        )
      }
    }
  }

  private strike(
    session: ToneSession,
    type: 'sine' | 'triangle',
    frequency: number,
    at: number,
    level: number,
    decaySeconds: number,
  ): void {
    const { context } = session.output
    const oscillator = context.createOscillator()
    oscillator.type = type
    oscillator.frequency.value = frequency
    const envelope = this.createEnvelope(context)
    const peakAt = at + RINGTONE.attackSeconds
    const fadedAt = peakAt + decaySeconds
    const silentAt = fadedAt + RINGTONE.tailSeconds
    envelope.gain.setValueAtTime(0, at)
    envelope.gain.linearRampToValueAtTime(level, peakAt)
    envelope.gain.exponentialRampToValueAtTime(RINGTONE.silentLevel, fadedAt)
    envelope.gain.linearRampToValueAtTime(0, silentAt)
    this.addVoice(session, oscillator, envelope, at, silentAt + STOP_PADDING_SECONDS)
  }

  private createEnvelope(context: AudioContext): GainNode {
    const envelope = context.createGain()
    envelope.gain.value = 0
    return envelope
  }

  private addVoice(
    session: ToneSession,
    oscillator: OscillatorNode,
    envelope: GainNode,
    startAt: number,
    stopAt: number,
  ): void {
    oscillator.connect(envelope)
    envelope.connect(session.bus)
    const voice: ToneVoice = { oscillator, envelope, startAt }
    session.voices.add(voice)
    oscillator.onended = () => {
      this.discardVoice(session, voice)
      this.closeIfIdle(session)
    }
    oscillator.start(startAt)
    oscillator.stop(stopAt)
  }

  private discardVoice(session: ToneSession, voice: ToneVoice): void {
    if (!session.voices.delete(voice)) return
    voice.oscillator.onended = null
    voice.oscillator.disconnect()
    voice.envelope.disconnect()
  }

  private closeIfIdle(session: ToneSession): void {
    if (!session.released || session.closed || session.voices.size > 0) return
    session.closed = true
    session.bus.disconnect()
  }

  /**
   * End a session. A running context gets a short linear fade on the bus so
   * nothing clicks; voices that have not started yet are dropped at once.
   * Without a running clock nothing is audible, so everything is torn down
   * synchronously.
   */
  private release(session: ToneSession, immediate: boolean): void {
    session.released = true
    if (session.timer !== null) clearInterval(session.timer)
    session.timer = null
    const { context } = session.output
    if (immediate || context.state !== 'running') {
      for (const voice of [...session.voices]) {
        stopOscillator(voice.oscillator)
        this.discardVoice(session, voice)
      }
      this.closeIfIdle(session)
      return
    }
    const now = context.currentTime
    const silentAt = now + RELEASE_SECONDS
    const fade = session.bus.gain
    fade.cancelScheduledValues(now)
    fade.setValueAtTime(1, now)
    fade.linearRampToValueAtTime(0, silentAt)
    for (const voice of [...session.voices]) {
      if (voice.startAt >= silentAt) {
        stopOscillator(voice.oscillator)
        this.discardVoice(session, voice)
      } else {
        stopOscillator(voice.oscillator, silentAt + STOP_PADDING_SECONDS)
      }
    }
    this.closeIfIdle(session)
  }

  private ensureContext(): AudioContext | null {
    if (this.context && this.context.state !== 'closed') return this.context
    if (typeof AudioContext === 'undefined') return null
    this.context = new AudioContext()
    return this.context
  }

  private ensureOutput(): ToneOutput | null {
    const context = this.ensureContext()
    if (!context) return null
    if (this.output?.context === context) return this.output
    const master = context.createGain()
    master.gain.value = MASTER_LEVEL
    const limiter = context.createDynamicsCompressor()
    limiter.threshold.value = LIMITER.thresholdDb
    limiter.knee.value = LIMITER.kneeDb
    limiter.ratio.value = LIMITER.ratio
    limiter.attack.value = LIMITER.attackSeconds
    limiter.release.value = LIMITER.releaseSeconds
    master.connect(limiter)
    limiter.connect(context.destination)
    const ringbackWave = context.createPeriodicWave(
      RINGBACK.harmonics.map(() => 0),
      [...RINGBACK.harmonics],
    )
    this.output = { context, master, limiter, ringbackWave }
    return this.output
  }
}
