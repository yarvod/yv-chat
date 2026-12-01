import { ApplicationError } from '../../application/errors'
import type { CallRoomGateway } from '../../application/ports/call-room-gateway'
import type {
  CallRoom,
  CallRoomGuest,
  CallRoomGuestAccess,
  CallRoomIceServer,
  CallRoomSettings,
  CallRoomWithLink,
} from '../../domain/calls/call-room'
import type { ApiClient } from './api-client'
import {
  parseCallRoom,
  parseCallRoomGuest,
  parseCallRoomGuestAccess,
  parseCallRoomGuests,
  parseCallRoomIceServers,
  parseCallRooms,
  parseCallRoomWithLink,
} from './call-room-parsers'

const BASE = '/api/v1/call-rooms'

function segment(value: string): string {
  return encodeURIComponent(value)
}

function settingsBody(settings: CallRoomSettings): Record<string, unknown> {
  return {
    title: settings.title,
    max_participants: settings.maxParticipants,
    expires_at: settings.expiresAt,
  }
}

export class HttpCallRoomGateway implements CallRoomGateway {
  constructor(private readonly apiClient: ApiClient) {}

  async listRooms(): Promise<CallRoom[]> {
    return parseCallRooms(await this.apiClient.request(BASE))
  }

  async createRoom(settings: CallRoomSettings): Promise<CallRoomWithLink> {
    return parseCallRoomWithLink(await this.apiClient.request(BASE, {
      method: 'POST', body: settingsBody(settings),
    }))
  }

  async updateSettings(roomId: string, settings: CallRoomSettings): Promise<CallRoom> {
    return parseCallRoom(await this.apiClient.request(`${BASE}/${segment(roomId)}/settings`, {
      method: 'PUT', body: settingsBody(settings),
    }))
  }

  async rotateLink(roomId: string, revokeExistingGuests: boolean): Promise<CallRoomWithLink> {
    return parseCallRoomWithLink(await this.apiClient.request(`${BASE}/${segment(roomId)}/link`, {
      method: 'POST', body: { revoke_existing_guests: revokeExistingGuests },
    }))
  }

  async deleteRoom(roomId: string): Promise<void> {
    await this.apiClient.request(`${BASE}/${segment(roomId)}`, { method: 'DELETE' })
  }

  async listGuests(roomId: string): Promise<CallRoomGuest[]> {
    return parseCallRoomGuests(await this.apiClient.request(`${BASE}/${segment(roomId)}/guests`))
  }

  async admitGuest(roomId: string, guestId: string): Promise<CallRoomGuest> {
    return parseCallRoomGuest(await this.apiClient.request(
      `${BASE}/${segment(roomId)}/guests/${segment(guestId)}/admit`,
      { method: 'POST' },
    ))
  }

  async revokeGuest(roomId: string, guestId: string): Promise<void> {
    await this.apiClient.request(`${BASE}/${segment(roomId)}/guests/${segment(guestId)}`, {
      method: 'DELETE',
    })
  }

  async endCall(roomId: string): Promise<void> {
    await this.apiClient.request(`${BASE}/${segment(roomId)}/end`, { method: 'POST' })
  }

  async join(linkSecret: string, displayName: string): Promise<CallRoomGuestAccess> {
    return parseCallRoomGuestAccess(await this.apiClient.request(`${BASE}/join`, {
      method: 'POST', body: { link_secret: linkSecret, display_name: displayName },
    }))
  }

  async currentGuestAccess(): Promise<CallRoomGuestAccess | null> {
    try {
      return parseCallRoomGuestAccess(await this.apiClient.request(`${BASE}/guest-access`))
    } catch (error) {
      if (error instanceof ApplicationError && error.status === 401) return null
      throw error
    }
  }

  async iceServers(roomId: string): Promise<CallRoomIceServer[]> {
    return parseCallRoomIceServers(
      await this.apiClient.request(`${BASE}/${segment(roomId)}/ice-config`),
    )
  }
}
