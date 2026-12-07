import type { CallRoomIceServer, CallSignalKind } from '../../domain/calls/call-room'

/** Outgoing tracks currently offered to every peer. */
export interface RoomOutgoingTracks {
  audio: MediaStreamTrack | null
  video: MediaStreamTrack | null
}

export interface RoomLocalMediaStatus {
  microphone: boolean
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

export interface RoomPeerEvents {
  signal(kind: CallSignalKind, payload: string): void
  remoteStream(stream: MediaStream): void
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
