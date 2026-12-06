import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BrowserCallToneService } from '../app/infrastructure/browser/browser-call-tone-service'

type AutomationEvent =
  | { readonly type: 'set' | 'linear' | 'exponential', readonly value: number, readonly time: number }
  | { readonly type: 'target', readonly value: number, readonly time: number, readonly timeConstant: number }
  | { readonly type: 'cancel', readonly time: number }

class FakeParam {
  readonly events: AutomationEvent[] = []

  constructor(public value: number) {}

  setValueAtTime(value: number, time: number): this {
    this.events.push({ type: 'set', value, time })
    return this
  }

  linearRampToValueAtTime(value: number, time: number): this {
    this.events.push({ type: 'linear', value, time })
    return this
  }

  exponentialRampToValueAtTime(value: number, time: number): this {
    if (value <= 0) throw new RangeError('exponential ramps need a positive target')
    this.events.push({ type: 'exponential', value, time })
    return this
  }

  setTargetAtTime(value: number, time: number, timeConstant: number): this {
    this.events.push({ type: 'target', value, time, timeConstant })
    return this
  }

  cancelScheduledValues(time: number): this {
    this.events.push({ type: 'cancel', time })
    return this
  }
}

class FakeNode {
  /** Every connection ever made, kept after disconnect for routing assertions. */
  readonly history: FakeNode[] = []
  private readonly outputs = new Set<FakeNode>()

  connect(target: FakeNode): FakeNode {
    this.history.push(target)
    this.outputs.add(target)
    return target
  }

  disconnect(): void {
    this.outputs.clear()
  }

  get connected(): boolean {
    return this.outputs.size > 0
  }
}

class FakeGain extends FakeNode {
  readonly gain = new FakeParam(1)
}

class FakeCompressor extends FakeNode {
  readonly threshold = new FakeParam(-24)
  readonly knee = new FakeParam(30)
  readonly ratio = new FakeParam(12)
  readonly attack = new FakeParam(0.003)
  readonly release = new FakeParam(0.25)
}

class FakePeriodicWave {
  constructor(readonly real: readonly number[], readonly imag: readonly number[]) {}
}

class FakeOscillator extends FakeNode {
  type: OscillatorType = 'sine'
  readonly frequency = new FakeParam(440)
  wave: FakePeriodicWave | null = null
  startTime: number | null = null
  stopTime: number | null = null
  ended = false
  onended: (() => void) | null = null

  setPeriodicWave(wave: FakePeriodicWave): void {
    this.wave = wave
    this.type = 'custom'
  }

  start(when = 0): void {
    if (this.startTime !== null) throw new DOMException('already started', 'InvalidStateError')
    this.startTime = when
  }

  stop(when = 0): void {
    if (this.startTime === null) throw new DOMException('not started', 'InvalidStateError')
    this.stopTime = when
  }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = []
  static initialState: AudioContextState = 'running'
  static allowResume = true

  state: AudioContextState = FakeAudioContext.initialState
  currentTime = 0
  readonly destination = new FakeNode()
  readonly oscillators: FakeOscillator[] = []
  readonly gains: FakeGain[] = []
  readonly compressors: FakeCompressor[] = []
  readonly resume = vi.fn(async (): Promise<void> => {
    if (!FakeAudioContext.allowResume) throw new DOMException('blocked', 'NotAllowedError')
    this.state = 'running'
  })

  readonly close = vi.fn(async (): Promise<void> => {
    this.state = 'closed'
  })

  constructor() {
    FakeAudioContext.instances.push(this)
  }

  createOscillator(): FakeOscillator {
    const oscillator = new FakeOscillator()
    this.oscillators.push(oscillator)
    return oscillator
  }

  createGain(): FakeGain {
    const gain = new FakeGain()
    this.gains.push(gain)
    return gain
  }

  createDynamicsCompressor(): FakeCompressor {
    const compressor = new FakeCompressor()
    this.compressors.push(compressor)
    return compressor
  }

  createPeriodicWave(real: number[], imag: number[]): FakePeriodicWave {
    return new FakePeriodicWave([...real], [...imag])
  }

  /** Advance the audio clock and fire `ended` for oscillators whose stop time passed. */
  advance(seconds: number): void {
    this.currentTime += seconds
    for (const oscillator of this.oscillators) {
      if (oscillator.ended || oscillator.stopTime === null) continue
      if (oscillator.stopTime > this.currentTime + 1e-9) continue
      oscillator.ended = true
      oscillator.onended?.()
    }
  }
}

function latestContext(): FakeAudioContext {
  const context = FakeAudioContext.instances.at(-1)
  if (!context) throw new Error('no AudioContext was created')
  return context
}

function only<T>(items: readonly T[]): T {
  expect(items).toHaveLength(1)
  const [item] = items
  if (item === undefined) throw new Error('expected one item')
  return item
}

function firstOf<T>(items: readonly T[]): T {
  const [item] = items
  if (item === undefined) throw new Error('expected at least one item')
  return item
}

function asGain(node: FakeNode): FakeGain {
  if (!(node instanceof FakeGain)) throw new Error('expected a GainNode')
  return node
}

function envelopeOf(oscillator: FakeOscillator): FakeGain {
  return asGain(only(oscillator.history))
}

function busOf(oscillator: FakeOscillator): FakeGain {
  return asGain(only(envelopeOf(oscillator).history))
}

function startOf(oscillator: FakeOscillator): number {
  if (oscillator.startTime === null) throw new Error('oscillator was never started')
  return oscillator.startTime
}

function stopOf(oscillator: FakeOscillator): number {
  if (oscillator.stopTime === null) throw new Error('oscillator was never stopped')
  return oscillator.stopTime
}

function lastEvent(param: FakeParam): AutomationEvent {
  const event = param.events.at(-1)
  if (!event) throw new Error('no automation was scheduled')
  return event
}

/** Evaluate set/linear/exponential automation like the Web Audio timeline does. */
function valueAt(param: FakeParam, time: number): number {
  let value = param.value
  let from = 0
  for (const event of param.events) {
    if (event.type === 'cancel' || event.type === 'target') continue
    if (event.time <= time) {
      value = event.value
      from = event.time
      continue
    }
    if (event.type === 'set') return value
    const progress = (time - from) / (event.time - from)
    return event.type === 'linear'
      ? value + (event.value - value) * progress
      : value * (event.value / value) ** progress
  }
  return value
}

function peakOf(param: FakeParam): number {
  return Math.max(param.value, ...param.events.map(event => ('value' in event ? event.value : 0)))
}

/**
 * Every value change must be a ramp of at least `minRampSeconds` (no instant
 * jumps that click) and the envelope must end at silence.
 */
function expectSmoothEnvelope(param: FakeParam, minRampSeconds: number): void {
  let value = param.value
  let time = Number.NEGATIVE_INFINITY
  for (const event of param.events) {
    if (event.type === 'set') {
      expect(event.value).toBeCloseTo(value, 9)
      time = event.time
    } else if (event.type === 'linear' || event.type === 'exponential') {
      if (Math.abs(event.value - value) > 0.01) {
        expect(event.time - time).toBeGreaterThanOrEqual(minRampSeconds - 1e-9)
      }
      value = event.value
      time = event.time
    } else {
      throw new Error(`unexpected ${event.type} automation on an envelope`)
    }
  }
  expect(value).toBe(0)
}

/** Worst-case (all partials in phase) amplitude entering the limiter. */
function worstCasePeak(context: FakeAudioContext, master: FakeGain, until: number): number {
  let peak = 0
  for (let time = 0; time <= until; time += 0.002) {
    let sum = 0
    for (const oscillator of context.oscillators) sum += valueAt(envelopeOf(oscillator).gain, time)
    peak = Math.max(peak, sum)
  }
  return peak * master.gain.value
}

async function flushPromises(): Promise<void> {
  for (let index = 0; index < 5; index += 1) await Promise.resolve()
}

describe('browser call tones', () => {
  let tones: BrowserCallToneService

  beforeEach(() => {
    FakeAudioContext.instances = []
    FakeAudioContext.initialState = 'running'
    FakeAudioContext.allowResume = true
    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.useFakeTimers()
    tones = new BrowserCallToneService()
  })

  afterEach(() => {
    tones.dispose()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('plays a 425 Hz ringback, 1 s on and 4 s off, through a master gain and limiter', () => {
    tones.startOutgoing()
    const context = latestContext()

    // The current cycle plus one cycle of look-ahead.
    expect(context.oscillators).toHaveLength(2)
    const [first, second] = context.oscillators
    if (!first || !second) throw new Error('expected two ringback cycles')
    for (const oscillator of context.oscillators) {
      expect(oscillator.frequency.value).toBe(425)
      expect(oscillator.wave?.imag[1]).toBe(1)
      for (const harmonic of oscillator.wave?.imag.slice(2) ?? []) expect(harmonic).toBeLessThan(0.3)
    }
    expect(startOf(second) - startOf(first)).toBeCloseTo(5, 9)

    const envelope = envelopeOf(first).gain
    const [rise, peak, hold, fall] = envelope.events
    if (!rise || !peak || !hold || !fall) throw new Error('expected a gated envelope')
    expect(rise).toMatchObject({ type: 'set', value: 0, time: startOf(first) })
    expect(peak.type).toBe('linear')
    expect(peak.time - rise.time).toBeGreaterThanOrEqual(0.015)
    expect(peak.time - rise.time).toBeLessThanOrEqual(0.025)
    expect(fall).toMatchObject({ type: 'linear', value: 0 })
    expect(fall.time - hold.time).toBeGreaterThanOrEqual(0.015)
    expect(fall.time - hold.time).toBeLessThanOrEqual(0.025)
    expect(fall.time - rise.time).toBeCloseTo(1, 9)
    expect(stopOf(first)).toBeGreaterThanOrEqual(fall.time)

    const bus = busOf(first)
    const master = asGain(only(bus.history))
    const limiter = only(master.history)
    if (!(limiter instanceof FakeCompressor)) throw new Error('expected a limiter after the master gain')
    expect(only(limiter.history)).toBe(context.destination)
    expect(limiter.threshold.value).toBeLessThanOrEqual(-6)
    expect(limiter.ratio.value).toBeGreaterThanOrEqual(12)
    expect(master.gain.value).toBeLessThanOrEqual(1)
    // Clearly audible but far from full scale before the limiter.
    const ringbackPeak = worstCasePeak(context, master, 6)
    expect(ringbackPeak).toBeGreaterThan(0.1)
    expect(ringbackPeak).toBeLessThan(0.5)

    // One interval per cadence cycle tops the schedule up on the audio clock.
    expect(vi.getTimerCount()).toBe(1)
    context.advance(5)
    vi.advanceTimersByTime(5_000)
    expect(context.oscillators).toHaveLength(3)
    const third = context.oscillators[2]
    if (!third) throw new Error('expected a third ringback cycle')
    expect(startOf(third) - startOf(first)).toBeCloseTo(10, 9)
  })

  it('never jumps an envelope instantly, for either tone', () => {
    tones.startOutgoing()
    for (const oscillator of latestContext().oscillators) {
      expectSmoothEnvelope(envelopeOf(oscillator).gain, 0.015)
    }
    tones.startIncoming()
    const ringtone = latestContext().oscillators.filter(oscillator => oscillator.type !== 'custom')
    expect(ringtone.length).toBeGreaterThan(0)
    for (const oscillator of ringtone) expectSmoothEnvelope(envelopeOf(oscillator).gain, 0.008)
  })

  it('plays a melodic ringtone that is louder than the ringback but never clips', () => {
    tones.startOutgoing()
    const ringbackContext = latestContext()
    const ringbackMaster = asGain(only(busOf(firstOf(ringbackContext.oscillators)).history))
    const ringbackPeak = worstCasePeak(ringbackContext, ringbackMaster, 6)
    tones.dispose()

    tones = new BrowserCallToneService()
    tones.startIncoming()
    const context = latestContext()
    expect(context).not.toBe(ringbackContext)
    const firstCycle = context.oscillators.filter(oscillator => startOf(oscillator) < 3)
    const bodies = firstCycle.filter(oscillator => oscillator.type === 'triangle')
    const chimes = firstCycle.filter(oscillator => oscillator.type === 'sine')
    const phrase = [659.25, 830.61, 987.77]
    expect(bodies.map(oscillator => oscillator.frequency.value)).toEqual([...phrase, ...phrase])
    expect(chimes.map(oscillator => oscillator.frequency.value)).toEqual(
      [...phrase, ...phrase].map(frequency => frequency * 4),
    )
    for (const chime of chimes) expect(peakOf(envelopeOf(chime).gain)).toBeLessThan(0.2)

    const starts = context.oscillators.map(startOf)
    const cycleStart = Math.min(...starts)
    const nextCycleStart = Math.min(...starts.filter(start => start >= 3))
    expect(nextCycleStart - cycleStart).toBeCloseTo(3.2, 9)

    const master = asGain(only(busOf(firstOf(bodies)).history))
    expect(only(master.history)).toBeInstanceOf(FakeCompressor)
    const ringtonePeak = worstCasePeak(context, master, 3.2)
    expect(ringtonePeak).toBeGreaterThan(ringbackPeak * 2)
    expect(ringtonePeak).toBeLessThan(0.8)
  })

  it('stop() fades out at once, stops every oscillator, disconnects the voices and clears the timer', () => {
    tones.startOutgoing()
    const context = latestContext()
    const [current, upcoming] = context.oscillators
    if (!current || !upcoming) throw new Error('expected two ringback cycles')
    const bus = busOf(current)
    const master = asGain(only(bus.history))
    context.advance(0.5)

    tones.stop()

    expect(vi.getTimerCount()).toBe(0)
    expect(bus.gain.events).toEqual([
      { type: 'cancel', time: 0.5 },
      { type: 'set', value: 1, time: 0.5 },
      { type: 'linear', value: 0, time: expect.closeTo(0.525, 9) },
    ])
    for (const oscillator of context.oscillators) expect(stopOf(oscillator)).toBeLessThanOrEqual(0.535)
    // A cycle that had not started yet is dropped immediately.
    expect(upcoming.connected).toBe(false)
    expect(envelopeOf(upcoming).connected).toBe(false)
    expect(current.connected).toBe(true)

    context.advance(0.1)
    for (const oscillator of context.oscillators) {
      expect(oscillator.connected).toBe(false)
      expect(envelopeOf(oscillator).connected).toBe(false)
    }
    expect(bus.connected).toBe(false)
    // The shared output chain stays ready for the next call.
    expect(master.connected).toBe(true)

    vi.advanceTimersByTime(20_000)
    context.advance(20)
    expect(context.oscillators).toHaveLength(2)
    expect(() => tones.stop()).not.toThrow()
  })

  it('does not stack tones when started twice or when the screen is tapped while ringing', async () => {
    tones.startIncoming()
    const context = latestContext()
    const scheduled = context.oscillators.length

    tones.startIncoming()
    document.dispatchEvent(new Event('pointerdown'))
    document.dispatchEvent(new Event('keydown'))
    tones.unlock()
    await flushPromises()

    expect(context.oscillators).toHaveLength(scheduled)
    expect(vi.getTimerCount()).toBe(1)
    expect(FakeAudioContext.instances).toHaveLength(1)
  })

  it('switches between ringtone and ringback without overlapping them', () => {
    tones.startIncoming()
    const context = latestContext()
    context.advance(0.4)
    const ringtone = [...context.oscillators]
    const ringtoneBus = busOf(firstOf(ringtone))

    tones.startOutgoing()

    expect(vi.getTimerCount()).toBe(1)
    const fadeEnd = lastEvent(ringtoneBus.gain)
    expect(fadeEnd).toMatchObject({ type: 'linear', value: 0 })
    const ringback = context.oscillators.slice(ringtone.length)
    expect(ringback).toHaveLength(2)
    for (const oscillator of ringback) expect(oscillator.frequency.value).toBe(425)
    expect(Math.min(...ringback.map(startOf))).toBeGreaterThanOrEqual(fadeEnd.time)
    for (const oscillator of ringtone) expect(stopOf(oscillator)).toBeLessThanOrEqual(0.435)

    context.advance(0.1)
    for (const oscillator of ringtone) expect(oscillator.connected).toBe(false)
    expect(ringtoneBus.connected).toBe(false)

    const ringbackBus = busOf(firstOf(ringback))
    tones.startIncoming()
    context.advance(0.1)
    for (const oscillator of ringback) expect(oscillator.connected).toBe(false)
    expect(ringbackBus.connected).toBe(false)
    expect(vi.getTimerCount()).toBe(1)
    expect(FakeAudioContext.instances).toHaveLength(1)
  })

  it('resumes a suspended AudioContext and only then schedules the tone', async () => {
    FakeAudioContext.initialState = 'suspended'
    FakeAudioContext.allowResume = false

    tones.startOutgoing()
    const context = latestContext()
    expect(context.resume).toHaveBeenCalledTimes(1)
    await flushPromises()
    expect(context.oscillators).toHaveLength(0)

    // The cadence timer keeps retrying while the browser blocks audio.
    vi.advanceTimersByTime(5_000)
    expect(context.resume).toHaveBeenCalledTimes(2)
    await flushPromises()
    expect(context.oscillators).toHaveLength(0)

    // A user gesture unlocks audio and the ringback starts right away.
    FakeAudioContext.allowResume = true
    document.dispatchEvent(new Event('pointerdown'))
    await flushPromises()
    expect(context.state).toBe('running')
    expect(context.oscillators).toHaveLength(2)
    expect(startOf(firstOf(context.oscillators))).toBeLessThan(0.1)
  })

  it('stops a tone on a suspended context synchronously, without waiting for audio time', () => {
    tones.startIncoming()
    const context = latestContext()
    context.state = 'suspended'

    tones.stop()

    expect(vi.getTimerCount()).toBe(0)
    for (const oscillator of context.oscillators) {
      expect(stopOf(oscillator)).toBe(0)
      expect(oscillator.connected).toBe(false)
    }
  })

  it('dispose() closes the context, removes the unlock listeners and ignores later calls', () => {
    tones.startIncoming()
    const context = latestContext()
    const scheduled = context.oscillators.length

    tones.dispose()

    expect(context.close).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    for (const oscillator of context.oscillators) expect(oscillator.connected).toBe(false)
    expect(context.gains.every(gain => !gain.connected)).toBe(true)
    expect(context.compressors.every(compressor => !compressor.connected)).toBe(true)

    tones.startOutgoing()
    tones.unlock()
    document.dispatchEvent(new Event('pointerdown'))
    expect(FakeAudioContext.instances).toHaveLength(1)
    expect(context.oscillators).toHaveLength(scheduled)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is a silent no-op when Web Audio is unavailable', () => {
    vi.stubGlobal('AudioContext', undefined)

    expect(() => {
      tones.unlock()
      tones.startOutgoing()
      tones.startIncoming()
      tones.stop()
    }).not.toThrow()
    expect(vi.getTimerCount()).toBe(0)
  })
})
