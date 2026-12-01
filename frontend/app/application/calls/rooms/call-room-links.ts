import type { BrowserLocationPort } from '../../ports/browser-location'

export class BuildCallRoomLink {
  constructor(private readonly location: BrowserLocationPort) {}

  execute(linkSecret: string): string {
    return this.location.callRoomUrl(linkSecret)
  }
}

/** Reads the secret once from the fragment and clears the address bar. */
export class ConsumeCallRoomLinkFragment {
  constructor(private readonly location: BrowserLocationPort) {}

  execute(): string | null {
    return this.location.consumeFragmentValue('token')
  }
}
