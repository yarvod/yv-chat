import {
  decodeCandidate,
  decodeDescription,
  encodeCandidate,
  encodeDescription,
} from '../../application/calls/rooms/room-call-signals'
import type {
  RoomOutgoingTracks,
  RoomPeer,
  RoomPeerOptions,
  RoomPeerState,
} from '../../application/ports/room-call-media'
import type { CallRoomIceServer, CallSignalKind } from '../../domain/calls/call-room'

const MAX_PENDING_CANDIDATES = 64
/** `disconnected` often heals by itself; give it a moment before a restart. */
const DISCONNECTED_RESTART_MS = 2_000
/** An offer that has not connected by then was lost or found no path: offer again. */
const NEGOTIATION_TIMEOUT_MS = 10_000
/** How long to keep saying "reconnecting" before admitting there is no connection. */
const LOST_AFTER_MS = 30_000

function rtcIceServers(servers: readonly CallRoomIceServer[]): RTCIceServer[] {
  return servers.map(server => ({
    urls: server.urls,
    ...(server.username === null ? {} : { username: server.username }),
    ...(server.credential === null ? {} : { credential: server.credential }),
  }))
}

/**
 * One room link. Audio and video transceivers are negotiated up front so camera,
 * screen share and mute only replace tracks. Only the initiator offers, including
 * ICE restarts, so the two sides never collide. DTLS-SRTP only: no identity binding.
 *
 * The link outlives network changes and signaling outages: until it is closed, the
 * initiator repeats the offer (an ICE restart on the same connection) whenever the
 * link is not connected. Signals are handled strictly in order.
 *
 * Because the video transceiver always exists, the remote always has a video track,
 * frameless while their camera is off. Remote audio is therefore reported in its
 * own stream: a media element holding that video track would not start playback
 * (and so stay silent) until the first video frame arrives.
 */
export class BrowserRoomPeer implements RoomPeer {
  private readonly connection: RTCPeerConnection
  private readonly remoteAudioTracks: MediaStreamTrack[] = []
  private readonly remoteVideoTracks: MediaStreamTrack[] = []
  private remoteAudio: MediaStream | null = null
  private remoteVideo: MediaStream | null = null
  private audio: RTCRtpTransceiver | null = null
  private video: RTCRtpTransceiver | null = null
  private pendingCandidates: RTCIceCandidateInit[] = []
  private tracks: RoomOutgoingTracks
  private queue: Promise<void> = Promise.resolve()
  private offerId = 0
  private wasConnected = false
  private lost = false
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private lostTimer: ReturnType<typeof setTimeout> | null = null
  private closed = false

  constructor(private readonly options: RoomPeerOptions) {
    this.tracks = options.tracks
    this.connection = new RTCPeerConnection({ iceServers: rtcIceServers(options.iceServers) })
    this.connection.addEventListener('icecandidate', event => {
      if (event.candidate === null || this.closed) return
      this.send('ice', encodeCandidate({
        candidate: event.candidate.candidate,
        sdpMid: event.candidate.sdpMid,
        sdpMLineIndex: event.candidate.sdpMLineIndex,
      }))
    })
    this.connection.addEventListener('track', event => this.remoteTrack(event.track))
    this.connection.addEventListener('connectionstatechange', () => this.connectionChanged())
  }

  async start(): Promise<void> {
    this.watchForLoss()
    if (!this.options.initiator) return
    this.scheduleRestart(NEGOTIATION_TIMEOUT_MS)
    await this.enqueue(async () => {
      this.audio = this.connection.addTransceiver('audio', { direction: 'sendrecv' })
      this.video = this.connection.addTransceiver('video', { direction: 'sendrecv' })
      await this.applyTracks()
      await this.offer(false)
    })
  }

  handleSignal(kind: CallSignalKind, payload: string): Promise<void> {
    return this.enqueue(async () => {
      if (kind === 'ice') await this.candidate(payload)
      else if (kind === 'offer') await this.answer(payload)
      else await this.answered(payload)
    })
  }

  async replaceTracks(tracks: RoomOutgoingTracks): Promise<void> {
    this.tracks = tracks
    await this.applyTracks()
  }

  recover(): void {
    // Even while still "connected": signaling usually drops because the network
    // changed, and noticing that on the media path takes many seconds. An ICE
    // restart keeps the current path in use until a new one works.
    this.restart()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.clearTimers()
    this.connection.close()
    this.options.events.state('closed')
  }

  private remoteTrack(track: MediaStreamTrack): void {
    if (this.closed) return
    const audio = track.kind === 'audio'
    const tracks = audio ? this.remoteAudioTracks : this.remoteVideoTracks
    if (tracks.includes(track)) return
    tracks.push(track)
    // Script-side addTrack fires no `addtrack` event, so views would never notice a
    // track added to a stream they already hold: report a fresh stream object.
    if (audio) this.remoteAudio = new MediaStream(tracks)
    else this.remoteVideo = new MediaStream(tracks)
    this.options.events.remoteMedia({ audio: this.remoteAudio, video: this.remoteVideo })
  }

  private async offer(iceRestart: boolean): Promise<void> {
    const offer = await this.connection.createOffer({ iceRestart })
    await this.connection.setLocalDescription(offer)
    this.offerId += 1
    this.send('offer', encodeDescription({ sdp: offer.sdp ?? '', offerId: this.offerId }))
  }

  private async answer(payload: string): Promise<void> {
    if (this.options.initiator) return
    const { sdp, offerId } = decodeDescription(payload)
    if (this.connection.remoteDescription !== null) await this.refreshIceServers()
    await this.connection.setRemoteDescription({ type: 'offer', sdp })
    this.bindRemoteTransceivers()
    await this.applyTracks()
    const answer = await this.connection.createAnswer()
    await this.connection.setLocalDescription(answer)
    this.send('answer', encodeDescription({ sdp: answer.sdp ?? '', offerId }))
    await this.flushCandidates()
  }

  private async answered(payload: string): Promise<void> {
    if (!this.options.initiator || this.connection.signalingState !== 'have-local-offer') return
    const { sdp, offerId } = decodeDescription(payload)
    if (offerId !== null && offerId !== this.offerId) return
    await this.connection.setRemoteDescription({ type: 'answer', sdp })
    await this.flushCandidates()
  }

  private async candidate(payload: string): Promise<void> {
    const candidate = decodeCandidate(payload)
    if (this.connection.remoteDescription !== null) {
      await this.addCandidate(candidate)
    } else if (this.pendingCandidates.length < MAX_PENDING_CANDIDATES) {
      this.pendingCandidates.push(candidate)
    }
  }

  private bindRemoteTransceivers(): void {
    for (const transceiver of this.connection.getTransceivers()) {
      const kind = transceiver.receiver.track.kind
      if (kind === 'audio' && this.audio === null) this.audio = transceiver
      if (kind === 'video' && this.video === null) this.video = transceiver
    }
    for (const transceiver of [this.audio, this.video]) {
      if (transceiver !== null) transceiver.direction = 'sendrecv'
    }
  }

  private async applyTracks(): Promise<void> {
    await Promise.all([
      this.audio?.sender.replaceTrack(this.tracks.audio),
      this.video?.sender.replaceTrack(this.tracks.video),
    ])
  }

  private async addCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    try {
      await this.connection.addIceCandidate(candidate)
    } catch {
      // One bad or late candidate must not end the call.
    }
  }

  private async flushCandidates(): Promise<void> {
    const candidates = this.pendingCandidates
    this.pendingCandidates = []
    for (const candidate of candidates) await this.addCandidate(candidate)
  }

  private async refreshIceServers(): Promise<void> {
    const servers = await this.options.refreshIceServers()
    if (servers !== null && !this.closed) {
      this.connection.setConfiguration({ iceServers: rtcIceServers(servers) })
    }
  }

  private connectionChanged(): void {
    if (this.closed) return
    switch (this.connection.connectionState) {
      case 'connected':
        this.wasConnected = true
        this.lost = false
        this.clearTimers()
        this.report('connected')
        return
      case 'disconnected':
        this.watchForLoss()
        this.reportWaiting()
        this.scheduleRestart(DISCONNECTED_RESTART_MS)
        return
      case 'failed':
        this.watchForLoss()
        this.reportWaiting()
        this.restart()
        return
      default:
        this.reportWaiting()
    }
  }

  /** Renegotiate the path on the same connection; only the initiator offers. */
  private restart(): void {
    if (!this.options.initiator || this.closed) return
    // Repeats until `connected` clears it, however long the outage lasts.
    this.scheduleRestart(NEGOTIATION_TIMEOUT_MS)
    void this.enqueue(async () => {
      await this.refreshIceServers()
      if (!this.closed) await this.offer(true)
    }).catch(() => undefined)
  }

  private scheduleRestart(delayMs: number): void {
    if (!this.options.initiator) return
    if (this.restartTimer !== null) clearTimeout(this.restartTimer)
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      if (this.connection.connectionState !== 'connected') this.restart()
    }, delayMs)
  }

  /** Restarts go on after this; the view only stops promising a quick recovery. */
  private watchForLoss(): void {
    if (this.lost) return
    this.lostTimer ??= setTimeout(() => {
      this.lostTimer = null
      this.lost = true
      this.reportWaiting()
    }, LOST_AFTER_MS)
  }

  private reportWaiting(): void {
    if (this.lost) this.report('failed')
    else this.report(this.wasConnected ? 'reconnecting' : 'connecting')
  }

  private clearTimers(): void {
    for (const timer of [this.restartTimer, this.lostTimer]) {
      if (timer !== null) clearTimeout(timer)
    }
    this.restartTimer = null
    this.lostTimer = null
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    const run = this.queue.then(() => (this.closed ? undefined : work()))
    this.queue = run.catch(() => undefined)
    return run
  }

  private report(state: RoomPeerState): void {
    if (!this.closed) this.options.events.state(state)
  }

  private send(kind: CallSignalKind, payload: string): void {
    if (!this.closed) this.options.events.signal(kind, payload)
  }
}
