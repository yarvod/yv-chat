/** The system "Share" sheet for content leaving the app. */
export interface ShareSheet {
  available(): boolean
  /** Resolves also when the user closes the sheet without choosing anything. */
  shareLink(link: { title: string, url: string }): Promise<void>
}
