import type { IncomingShareSource, RawIncomingShare } from '../ports/incoming-share'

export const MESSAGE_TEXT_LIMIT = 4_000

/** Shared content on its way into a chat draft. Plaintext: kept in memory only. */
export interface IncomingShare {
  text: string
  /** The text did not fit into one message. */
  truncated: boolean
  files: readonly File[]
}

/** Apps repeat the same link or caption across fields, so keep each part once. */
function composeText({ title, text, url }: RawIncomingShare): string {
  const parts = [title, text, url].map(part => part.trim()).filter(Boolean)
  return parts
    .filter((part, index) => !parts.some((other, position) => (
      position !== index && other.includes(part) && (other !== part || position < index)
    )))
    .join('\n')
}

export class ReceiveIncomingShare {
  constructor(private readonly source: IncomingShareSource) {}

  async execute(shareId: string): Promise<IncomingShare | null> {
    const raw = await this.source.claim(shareId)
    if (raw === null) return null
    const text = composeText(raw)
    if (text === '' && raw.files.length === 0) return null
    return {
      text: text.slice(0, MESSAGE_TEXT_LIMIT),
      truncated: text.length > MESSAGE_TEXT_LIMIT,
      files: raw.files,
    }
  }
}
