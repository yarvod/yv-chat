export type ApplicationErrorKind = 'http' | 'network' | 'invalid-response'

export class ApplicationError extends Error {
  constructor(
    readonly status: number | null,
    readonly kind: ApplicationErrorKind,
    message: string,
    /** Bounded server `detail` string for typed client policy; never user content. */
    readonly reason: string | null = null,
  ) {
    super(message)
    this.name = 'ApplicationError'
  }
}
