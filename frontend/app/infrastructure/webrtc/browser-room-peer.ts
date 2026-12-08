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
} from '../../application/ports/room-call-media'
import type { CallSignalKind } from '../../domain/calls/call-room'

const MAX_PENDING_CANDIDATES = 64
const DISCONNECTED_RESTART_MS = 5_000
const MAX_ICE_RESTARTS = 3

/**
 * One room link. Audio and video transceivers are negotiated up front so camera,
 * screen share and mute only replace tracks. Only the initiator offers, including
 * ICE restarts, so the two sides never collide. DTLS-SRTP only: no identity binding.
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
  private restarts = 0
  private disconnectedTimer: ReturnType<typeof setTimeout> | null = null
  private closed = false

  constructor(private readonly options: RoomPeerOptions) {
    this.tracks = options.tracks
    this.connection = new RTCPeerConnection({
      iceServers: options.iceServers.map(server => ({
        urls: server.urls,
        ...(server.username === null ? {} : { username: server.username }),
        ...(server.credential === null ? {} : { credential: server.credential }),
      })),
    })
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
    if (!this.options.initiator) return
    this.audio = this.connection.addTransceiver('audio', { direction: 'sendrecv' })
    this.video = this.connection.addTransceiver('video', { direction: 'sendrecv' })
    await this.applyTracks()
    await this.offer(false)
  }

  async handleSignal(kind: CallSignalKind, payload: string): Promise<void> {
    if (this.closed) return
    if (kind === 'ice') {
      const candidate = decodeCandidate(payload)
      if (this.connection.remoteDescription === null) {
        if (this.pendingCandidates.length < MAX_PENDING_CANDIDATES) {
          this.pendingCandidates.push(candidate)
        }
        return
      }
      await this.addCandidate(candidate)
      return
    }
    const sdp = decodeDescription(payload)
    if (kind === 'offer') {
      if (this.options.initiator) return
      await this.connection.setRemoteDescription({ type: 'offer', sdp })
      this.bindRemoteTransceivers()
      await this.applyTracks()
      const answer = await this.connection.createAnswer()
      await this.connection.setLocalDescription(answer)
      this.send('answer', encodeDescription(answer.sdp ?? ''))
    } else {
      if (!this.options.initiator || this.connection.signalingState !== 'have-local-offer') return
      await this.connection.setRemoteDescription({ type: 'answer', sdp })
    }
    await this.flushCandidates()
  }

  async replaceTracks(tracks: RoomOutgoingTracks): Promise<void> {
    this.tracks = tracks
    await this.applyTracks()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.clearDisconnectedTimer()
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
    this.send('offer', encodeDescription(offer.sdp ?? ''))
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

  private connectionChanged(): void {
    if (this.closed) return
    switch (this.connection.connectionState) {
      case 'connected':
        this.restarts = 0
        this.clearDisconnectedTimer()
        this.options.events.state('connected')
        return
      case 'disconnected':
        this.options.events.state('reconnecting')
        this.clearDisconnectedTimer()
        this.disconnectedTimer = setTimeout(() => this.restartIce(), DISCONNECTED_RESTART_MS)
        return
      case 'failed':
        this.clearDisconnectedTimer()
        if (!this.restartIce()) this.options.events.state('failed')
        return
      default:
        this.options.events.state('connecting')
    }
  }

  /** Renegotiate the path on the same connection; only the initiator restarts. */
  private restartIce(): boolean {
    if (!this.options.initiator || this.closed || this.restarts >= MAX_ICE_RESTARTS) return false
    this.restarts += 1
    this.options.events.state('reconnecting')
    void this.offer(true).catch(() => this.options.events.state('failed'))
    return true
  }

  private clearDisconnectedTimer(): void {
    if (this.disconnectedTimer !== null) clearTimeout(this.disconnectedTimer)
    this.disconnectedTimer = null
  }

  private send(kind: CallSignalKind, payload: string): void {
    if (!this.closed) this.options.events.signal(kind, payload)
  }
}
