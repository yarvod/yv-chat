import type { CallParticipant } from '../../../domain/calls/call-room'

export interface ExistingPeerLink {
  remoteGeneration: number
  localGeneration: number
}

export interface PeerLinkPlan {
  open: { participant: CallParticipant, initiator: boolean }[]
  close: string[]
}

/**
 * One link per joined remote participant. A new generation on either side means a
 * new connection on that side, so the link is rebuilt. The participant who joined
 * later (higher generation) sends the offer.
 */
export function planPeerLinks(
  localGeneration: number,
  participants: readonly CallParticipant[],
  existing: ReadonlyMap<string, ExistingPeerLink>,
): PeerLinkPlan {
  const wanted = new Map(participants.map(item => [item.participantId, item]))
  const close: string[] = []
  const open: PeerLinkPlan['open'] = []
  for (const [participantId, link] of existing) {
    const participant = wanted.get(participantId)
    if (
      participant === undefined
      || participant.generation !== link.remoteGeneration
      || link.localGeneration !== localGeneration
    ) {
      close.push(participantId)
    }
  }
  for (const participant of participants) {
    const link = existing.get(participant.participantId)
    const stale = link !== undefined && close.includes(participant.participantId)
    if (link === undefined || stale) {
      open.push({ participant, initiator: localGeneration > participant.generation })
    }
  }
  return { open, close }
}
