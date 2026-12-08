import type { CallRoomIceServer, CallSignalKind } from '../../domain/calls/call-room'

/** Outgoing tracks currently offered to every peer. */
export interface RoomOutgoingTracks {
  audio: MediaStreamTrack | null
  video: MediaStreamTrack | null
}

/** Which capture devices a request is about (or which ones were granted). */
export interface RoomCaptureRequest {
  microphone: boolean
  camera: boolean
}

export interface RoomLocalMediaStatus {
  /** A microphone track is captured and enabled (not muted). */
  microphone: boolean
  /** A microphone track exists at all; false before capture or after a denied one. */
  microphoneCaptured: boolean
  camera: boolean
  screen: boolean
}

export interface RoomLocalMedia {
  /**
   * Local preview stream holding the current camera or screen track (never the
   * microphone). A new stream object is returned after every change so views
   * re-attach it.
   */
  preview(): MediaStream
  /** Whether this platform exposes a system screen picker at all. */
  readonly screenShareSupported: boolean
  /**
   * Ask for capture permission while a click is still being handled and release
   * the devices at once. Nothing stays live in the lobby, and the real capture
   * after admission no longer depends on a user gesture (iOS, WebViews).
   * Resolves with what was granted; never rejects.
   */
  primePermissions(request: RoomCaptureRequest): Promise<RoomCaptureRequest>
  startMicrophone(): Promise<void>
  setMicrophoneEnabled(enabled: boolean): void
  setCameraEnabled(enabled: boolean): Promise<void>
  startScreenShare(): Promise<void>
  stopScreenShare(): void
  tracks(): RoomOutgoingTracks
  status(): RoomLocalMediaStatus
  /** Fires when outgoing tracks change, including a browser-ended screen share. */
  onTracksChanged(listener: () => void): () => void
  stop(): void
}

export type RoomPeerState = 'connecting' | 'connected' | 'reconnecting' | 'failed' | 'closed'

/**
 * Remote media split by kind. Audio must be played on its own element: a media
 * element that also holds a (frameless) video track does not start playback until
 * the first video frame, so the remote would stay silent while their camera is off.
 */
export interface RoomRemoteMedia {
  audio: MediaStream | null
  video: MediaStream | null
}

export interface RoomPeerEvents {
  signal(kind: CallSignalKind, payload: string): void
  /** Fires with fresh stream objects whenever the remote track set changes. */
  remoteMedia(media: RoomRemoteMedia): void
  state(state: RoomPeerState): void
}

export interface RoomPeerOptions {
  /** Only the initiator ever creates offers, so negotiation never collides. */
  initiator: boolean
  iceServers: CallRoomIceServer[]
  tracks: RoomOutgoingTracks
  events: RoomPeerEvents
}

export interface RoomPeer {
  start(): Promise<void>
  handleSignal(kind: CallSignalKind, payload: string): Promise<void>
  replaceTracks(tracks: RoomOutgoingTracks): Promise<void>
  close(): void
}

export type RoomPeerFactory = (options: RoomPeerOptions) => RoomPeer
