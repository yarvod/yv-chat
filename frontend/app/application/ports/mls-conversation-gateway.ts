/** Intent-level MLS operations owned by the isolated crypto runtime. */

export interface BootstrapMlsConversationCommand {
  readonly conversationId: string
  readonly keyPackages: readonly Uint8Array[]
}

export interface BootstrapMlsConversationResult {
  readonly commit: Uint8Array
  readonly welcome: Uint8Array
  readonly ratchetTree: Uint8Array
  readonly epoch: number
  readonly revision: number
}

export interface JoinMlsConversationCommand {
  readonly conversationId: string
  readonly welcome: Uint8Array
  readonly ratchetTree: Uint8Array
}

export interface MlsConversationStateResult {
  readonly epoch: number
  readonly revision: number
}

export interface InspectMlsConversationCommand {
  readonly conversationId: string
}

export interface MlsConversationInspectionResult {
  readonly epoch: number | null
  readonly deviceIds: readonly string[]
  readonly revision: number
}

export interface UpdateMlsConversationCommand {
  readonly conversationId: string
  readonly desiredDeviceIds: readonly string[]
  readonly keyPackages: readonly Uint8Array[]
}

export interface UpdateMlsConversationResult {
  readonly commit: Uint8Array
  readonly welcome: Uint8Array | null
  readonly ratchetTree: Uint8Array
  readonly epoch: number
  readonly revision: number
}

export interface ConfirmMlsCommitCommand {
  readonly conversationId: string
  /** Epoch the staged Commit produces; it must match the server-finalized generation. */
  readonly epoch: number
}

export interface DiscardMlsCommitCommand {
  readonly conversationId: string
}

export interface DiscardMlsCommitResult {
  readonly discarded: true
  /** Current merged epoch after the discard, or null when a staged initial group was removed. */
  readonly epoch: number | null
  readonly revision: number
}

export interface ApplyMlsCommitCommand {
  readonly conversationId: string
  readonly commit: Uint8Array
  readonly desiredDeviceIds: readonly string[]
}

export interface ProtectMlsMessageCommand {
  readonly conversationId: string
  readonly clientMessageId: string
  readonly plaintext: Uint8Array
}

export interface ProtectMlsMessageResult extends MlsConversationStateResult {
  readonly ciphertext: Uint8Array
}

export interface UnprotectMlsMessageCommand {
  readonly conversationId: string
  readonly clientMessageId: string
  readonly ciphertext: Uint8Array
}

export interface UnprotectMlsMessageResult {
  readonly plaintext: Uint8Array
  readonly revision: number
}

export interface MlsConversationGateway {
  inspectConversation(
    command: InspectMlsConversationCommand,
  ): Promise<MlsConversationInspectionResult>
  /**
   * Create the group and stage the initial add-members Commit without merging
   * it. The coordinator merges only after the server finalized the generation.
   */
  stageInitialConversation(
    command: BootstrapMlsConversationCommand,
  ): Promise<BootstrapMlsConversationResult>
  /** Stage the next membership Commit; the local epoch stays unchanged. */
  stageConversationUpdate(
    command: UpdateMlsConversationCommand,
  ): Promise<UpdateMlsConversationResult>
  /** Merge the staged Commit after authoritative server finalization (idempotent). */
  confirmPendingCommit(command: ConfirmMlsCommitCommand): Promise<MlsConversationStateResult>
  /** Drop a staged Commit the server did not accept (idempotent). */
  discardPendingCommit(command: DiscardMlsCommitCommand): Promise<DiscardMlsCommitResult>
  joinConversation(command: JoinMlsConversationCommand): Promise<MlsConversationStateResult>
  rejoinConversation(command: JoinMlsConversationCommand): Promise<MlsConversationStateResult>
  applyCommit(command: ApplyMlsCommitCommand): Promise<MlsConversationStateResult>
  protectMessage(command: ProtectMlsMessageCommand): Promise<ProtectMlsMessageResult>
  unprotectMessage(command: UnprotectMlsMessageCommand): Promise<UnprotectMlsMessageResult>
}
