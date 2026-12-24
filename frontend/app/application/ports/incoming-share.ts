/** What another app handed over through the system share sheet, as it came. */
export interface RawIncomingShare {
  title: string
  text: string
  url: string
  files: File[]
}

export interface IncomingShareSource {
  /** Take a share out of its one-time holder; null when it is gone. */
  claim(shareId: string): Promise<RawIncomingShare | null>
}
