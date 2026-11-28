import { DeviceCryptoError } from '../../application/device-crypto/errors'
import type {
  DeviceCryptoIdentity,
  DeviceCryptoIdentityCommand,
  GenerateDeviceKeyPackagesCommand,
  GeneratedDeviceKeyPackages,
  PublicKeyPackageValidationCommand,
  PublicKeyPackageValidationResult,
} from '../../application/ports/device-crypto-gateway'
import type {
  BootstrapMlsConversationCommand,
  BootstrapMlsConversationResult,
  ApplyMlsCommitCommand,
  ConfirmMlsCommitCommand,
  DiscardMlsCommitCommand,
  DiscardMlsCommitResult,
  JoinMlsConversationCommand,
  InspectMlsConversationCommand,
  MlsConversationInspectionResult,
  MlsConversationStateResult,
  ProtectMlsMessageCommand,
  ProtectMlsMessageResult,
  UnprotectMlsMessageCommand,
  UnprotectMlsMessageResult,
  UpdateMlsConversationCommand,
  UpdateMlsConversationResult,
} from '../../application/ports/mls-conversation-gateway'
import type {
  CallBindingCommand,
  CallBindingSignatureResult,
  CallBindingVerificationResult,
  CallVerificationCodeCommand,
  CallVerificationCodeResult,
} from '../../application/ports/call-identity-gateway'
import {
  CryptoVaultError,
  type CryptoVault,
  type CryptoVaultReady,
  type SealedCryptoStateDraft,
} from './crypto-vault'
import type {
  OpenMlsDeviceBootstrap,
  OpenMlsModule,
  OpenMlsSealedSnapshot,
} from './openmls-module'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/
const CREDENTIAL_IDENTITY_BYTES = 33
const SIGNATURE_PUBLIC_KEY_BYTES = 32
const MAX_KEY_PACKAGE_BYTES = 1024 * 1024
const MAX_MLS_APPLICATION_BYTES = 256 * 1024
const MAX_MLS_WIRE_BYTES = 1024 * 1024
const MAX_MLS_ADD_MEMBERS = 49
const MAX_CALL_SDP_BYTES = 64 * 1024
const CALL_SIGNATURE_BYTES = 64

interface ActiveBootstrap {
  userId: string
  deviceId: string
  revision: number
  value: OpenMlsDeviceBootstrap
}

function translateError(error: unknown): DeviceCryptoError {
  if (error instanceof DeviceCryptoError) return error
  if (error instanceof CryptoVaultError) {
    const mapping = {
      conflict: 'conflict',
      corrupt: 'corrupt-state',
      rollback: 'rollback',
      'storage-unavailable': 'storage-unavailable',
    } as const
    return new DeviceCryptoError(mapping[error.kind])
  }
  return new DeviceCryptoError('operation-failed')
}

function validCommand(command: DeviceCryptoIdentityCommand): boolean {
  return UUID_PATTERN.test(command.userId) && UUID_PATTERN.test(command.deviceId)
}

function sealedDraft(snapshot: OpenMlsSealedSnapshot): SealedCryptoStateDraft {
  const revision = Number(snapshot.revision)
  if (!Number.isSafeInteger(revision) || BigInt(revision) !== snapshot.revision) {
    throw new DeviceCryptoError('rollback')
  }
  return {
    revision,
    fingerprint: snapshot.fingerprint,
    iv: snapshot.iv.slice(),
    ciphertext: snapshot.ciphertext.slice(),
  }
}

export class DeviceCryptoRuntime {
  private active: ActiveBootstrap | null = null
  private mutationTail: Promise<void> = Promise.resolve()

  constructor(
    private readonly module: OpenMlsModule,
    private readonly vault: CryptoVault,
  ) {}

  async provision(command: DeviceCryptoIdentityCommand): Promise<DeviceCryptoIdentity> {
    this.assertCommand(command)
    const existing = this.existing(command)
    if (existing) return this.publicIdentity(existing)

    try {
      const loaded = await this.vault.load(command.userId, command.deviceId)
      if (loaded.status === 'ready') return await this.activate(command, loaded)

      const candidate = new this.module.DeviceBootstrap(command.userId, command.deviceId)
      try {
        const committed = await this.vault.bootstrap(
          command.userId,
          command.deviceId,
          key => this.seal(candidate, key, 1),
        )
        return await this.activate(command, committed)
      } finally {
        candidate.free()
      }
    } catch (error) {
      throw translateError(error)
    }
  }

  async restore(command: DeviceCryptoIdentityCommand): Promise<DeviceCryptoIdentity> {
    this.assertCommand(command)
    const existing = this.existing(command)
    if (existing) return this.publicIdentity(existing)

    try {
      const loaded = await this.vault.load(command.userId, command.deviceId)
      if (loaded.status === 'missing') throw new DeviceCryptoError('not-provisioned')
      return await this.activate(command, loaded)
    } catch (error) {
      throw translateError(error)
    }
  }

  async checkpoint(): Promise<DeviceCryptoIdentity> {
    const active = this.active
    if (!active) throw new DeviceCryptoError('not-provisioned')
    try {
      const stored = await this.vault.update(
        active.userId,
        active.deviceId,
        (key, revision) => this.seal(active.value, key, revision),
      )
      active.revision = stored.revision
      return this.publicIdentity(active)
    } catch (error) {
      throw translateError(error)
    }
  }

  async validateKeyPackage(
    command: PublicKeyPackageValidationCommand,
  ): Promise<PublicKeyPackageValidationResult> {
    if (
      !UUID_PATTERN.test(command.targetUserId)
      || !UUID_PATTERN.test(command.targetDeviceId)
      || command.credentialIdentity.byteLength !== CREDENTIAL_IDENTITY_BYTES
      || command.signaturePublicKey.byteLength !== SIGNATURE_PUBLIC_KEY_BYTES
      || !FINGERPRINT_PATTERN.test(command.fingerprint)
      || !FINGERPRINT_PATTERN.test(command.packageRef)
      || command.keyPackage.byteLength === 0
      || command.keyPackage.byteLength > MAX_KEY_PACKAGE_BYTES
    ) throw new DeviceCryptoError('invalid-request')
    try {
      this.module.validatePublicKeyPackage(
        command.targetUserId,
        command.targetDeviceId,
        command.credentialIdentity,
        command.signaturePublicKey,
        command.fingerprint,
        command.packageRef,
        command.keyPackage,
      )
      return { validated: true }
    } catch {
      throw new DeviceCryptoError('invalid-key-package')
    }
  }

  async generateKeyPackages(
    command: GenerateDeviceKeyPackagesCommand,
  ): Promise<GeneratedDeviceKeyPackages> {
    if (!Number.isSafeInteger(command.count) || command.count < 1 || command.count > 16) {
      throw new DeviceCryptoError('invalid-request')
    }
    return await this.mutateAndCheckpoint(active => {
      const keyPackages = active.generateKeyPackages(command.count)
      if (
        !Array.isArray(keyPackages)
        || keyPackages.length !== command.count
        || keyPackages.some(item => !validWireBytes(item))
      ) throw new DeviceCryptoError('operation-failed')
      return { keyPackages: keyPackages.map(item => item.slice()) }
    })
  }

  /**
   * Merge-before-finalize variant kept for in-Worker fixtures of earlier
   * binding versions. It is intentionally absent from the Worker protocol:
   * coordinators use `stageInitialConversation` + `confirmPendingCommit`.
   */
  async bootstrapConversation(
    command: BootstrapMlsConversationCommand,
  ): Promise<BootstrapMlsConversationResult> {
    if (
      !UUID_PATTERN.test(command.conversationId)
      || command.keyPackages.length === 0
      || command.keyPackages.length > MAX_MLS_ADD_MEMBERS
      || command.keyPackages.some(item => (
        !(item instanceof Uint8Array)
        || item.byteLength === 0
        || item.byteLength > MAX_KEY_PACKAGE_BYTES
      ))
    ) throw new DeviceCryptoError('invalid-request')
    return await this.mutateAndCheckpoint(active => {
      active.createConversation(command.conversationId)
      const output = active.addMembersAndMerge(
        command.conversationId,
        command.keyPackages.map(item => item.slice()),
      )
      try {
        return {
          commit: output.commit.slice(),
          welcome: output.welcome.slice(),
          ratchetTree: output.ratchetTree.slice(),
          epoch: safeUnsignedInteger(output.epoch),
        }
      } finally {
        output.free()
      }
    })
  }

  /**
   * Create the group and stage its initial add-members Commit. The staged
   * Commit is part of the sealed state, but the creator stays at epoch 0 until
   * `confirmPendingCommit` runs after authoritative server finalization.
   */
  async stageInitialConversation(
    command: BootstrapMlsConversationCommand,
  ): Promise<BootstrapMlsConversationResult> {
    if (
      !UUID_PATTERN.test(command.conversationId)
      || command.keyPackages.length === 0
      || command.keyPackages.length > MAX_MLS_ADD_MEMBERS
      || command.keyPackages.some(item => (
        !(item instanceof Uint8Array)
        || item.byteLength === 0
        || item.byteLength > MAX_KEY_PACKAGE_BYTES
      ))
    ) throw new DeviceCryptoError('invalid-request')
    return await this.mutateAndCheckpoint(active => {
      const output = stagedCommitOperation(() => active.stageInitialMembers(
        command.conversationId,
        command.keyPackages.map(item => item.slice()),
      ))
      try {
        if (
          !validWireBytes(output.commit)
          || !validWireBytes(output.welcome)
          || !validWireBytes(output.ratchetTree)
        ) throw new DeviceCryptoError('operation-failed')
        return {
          commit: output.commit.slice(),
          welcome: output.welcome.slice(),
          ratchetTree: output.ratchetTree.slice(),
          epoch: safeUnsignedInteger(output.epoch),
        }
      } finally {
        output.free()
      }
    })
  }

  /** Stage the next membership Commit without advancing the local epoch. */
  async stageConversationUpdate(
    command: UpdateMlsConversationCommand,
  ): Promise<UpdateMlsConversationResult> {
    if (
      !validConversationRoster(command.conversationId, command.desiredDeviceIds)
      || command.keyPackages.length > MAX_MLS_ADD_MEMBERS
      || command.keyPackages.some(item => !validWireBytes(item))
    ) throw new DeviceCryptoError('invalid-request')
    return await this.mutateAndCheckpoint(active => {
      const output = stagedCommitOperation(() => active.stageMembersUpdate(
        command.conversationId,
        [...command.desiredDeviceIds],
        command.keyPackages.map(item => item.slice()),
      ))
      try {
        if (
          !validWireBytes(output.commit)
          || !validWireBytes(output.ratchetTree)
          || (output.welcome.byteLength > 0 && !validWireBytes(output.welcome))
        ) throw new DeviceCryptoError('operation-failed')
        return {
          commit: output.commit.slice(),
          welcome: output.welcome.byteLength > 0 ? output.welcome.slice() : null,
          ratchetTree: output.ratchetTree.slice(),
          epoch: safeUnsignedInteger(output.epoch),
        }
      } finally {
        output.free()
      }
    })
  }

  /** Merge the staged Commit once the server finalized exactly this epoch. */
  async confirmPendingCommit(
    command: ConfirmMlsCommitCommand,
  ): Promise<MlsConversationStateResult> {
    if (
      !UUID_PATTERN.test(command.conversationId)
      || !Number.isSafeInteger(command.epoch)
      || command.epoch <= 0
    ) throw new DeviceCryptoError('invalid-request')
    return await this.mutateAndCheckpoint(active => {
      const epoch = safeUnsignedInteger(stagedCommitOperation(() => active.confirmPendingCommit(
        command.conversationId,
        BigInt(command.epoch),
      )))
      if (epoch !== command.epoch) throw new DeviceCryptoError('operation-failed')
      return { epoch }
    })
  }

  /**
   * Drop a staged Commit that the server superseded. A staged initial group is
   * removed entirely so a later Welcome from another coordinator can be joined.
   */
  async discardPendingCommit(
    command: DiscardMlsCommitCommand,
  ): Promise<DiscardMlsCommitResult> {
    if (!UUID_PATTERN.test(command.conversationId)) {
      throw new DeviceCryptoError('invalid-request')
    }
    return await this.mutateAndCheckpoint(active => {
      stagedCommitOperation(() => active.discardPendingCommit(command.conversationId))
      const state = active.inspectConversation(command.conversationId)
      if (!state) return { discarded: true as const, epoch: null }
      try {
        return { discarded: true as const, epoch: safeUnsignedInteger(state.epoch) }
      } finally {
        state.free()
      }
    })
  }

  async inspectConversation(
    command: InspectMlsConversationCommand,
  ): Promise<MlsConversationInspectionResult> {
    if (!UUID_PATTERN.test(command.conversationId)) {
      throw new DeviceCryptoError('invalid-request')
    }
    const active = this.active
    if (!active) throw new DeviceCryptoError('not-provisioned')
    try {
      const state = active.value.inspectConversation(command.conversationId)
      if (!state) return { epoch: null, deviceIds: [], revision: active.revision }
      try {
        const deviceIds = [...state.deviceIds]
        if (!validConversationRoster(command.conversationId, deviceIds)) {
          throw new DeviceCryptoError('corrupt-state')
        }
        return {
          epoch: safeUnsignedInteger(state.epoch),
          deviceIds,
          revision: active.revision,
        }
      } finally {
        state.free()
      }
    } catch (error) {
      throw translateError(error)
    }
  }

  async joinConversation(
    command: JoinMlsConversationCommand,
  ): Promise<MlsConversationStateResult> {
    if (
      !UUID_PATTERN.test(command.conversationId)
      || !validWireBytes(command.welcome)
      || !validWireBytes(command.ratchetTree)
    ) throw new DeviceCryptoError('invalid-request')
    return await this.mutateAndCheckpoint(active => ({
      epoch: safeUnsignedInteger(active.joinConversation(
        command.conversationId,
        command.welcome,
        command.ratchetTree,
      )),
    }))
  }

  async rejoinConversation(
    command: JoinMlsConversationCommand,
  ): Promise<MlsConversationStateResult> {
    if (
      !UUID_PATTERN.test(command.conversationId)
      || !validWireBytes(command.welcome)
      || !validWireBytes(command.ratchetTree)
    ) throw new DeviceCryptoError('invalid-request')
    return await this.mutateAndCheckpoint(active => ({
      epoch: safeUnsignedInteger(active.rejoinConversation(
        command.conversationId,
        command.welcome,
        command.ratchetTree,
      )),
    }))
  }

  /** Merge-before-finalize fixture variant; see `bootstrapConversation`. */
  async updateConversation(
    command: UpdateMlsConversationCommand,
  ): Promise<UpdateMlsConversationResult> {
    if (
      !validConversationRoster(command.conversationId, command.desiredDeviceIds)
      || command.keyPackages.length > MAX_MLS_ADD_MEMBERS
      || command.keyPackages.some(item => !validWireBytes(item))
    ) throw new DeviceCryptoError('invalid-request')
    return await this.mutateAndCheckpoint(active => {
      const output = active.updateMembersAndMerge(
        command.conversationId,
        [...command.desiredDeviceIds],
        command.keyPackages.map(item => item.slice()),
      )
      try {
        if (
          !validWireBytes(output.commit)
          || !validWireBytes(output.ratchetTree)
          || (output.welcome.byteLength > 0 && !validWireBytes(output.welcome))
        ) throw new DeviceCryptoError('operation-failed')
        return {
          commit: output.commit.slice(),
          welcome: output.welcome.byteLength > 0 ? output.welcome.slice() : null,
          ratchetTree: output.ratchetTree.slice(),
          epoch: safeUnsignedInteger(output.epoch),
        }
      } finally {
        output.free()
      }
    })
  }

  async applyCommit(command: ApplyMlsCommitCommand): Promise<MlsConversationStateResult> {
    if (
      !validConversationRoster(command.conversationId, command.desiredDeviceIds)
      || !validWireBytes(command.commit)
    ) throw new DeviceCryptoError('invalid-request')
    return await this.mutateAndCheckpoint(active => ({
      epoch: safeUnsignedInteger(active.applyCommitAndMerge(
        command.conversationId,
        command.commit,
        [...command.desiredDeviceIds],
      )),
    }))
  }

  async protectMessage(command: ProtectMlsMessageCommand): Promise<ProtectMlsMessageResult> {
    if (
      !validMessageRouting(command.conversationId, command.clientMessageId)
      || !(command.plaintext instanceof Uint8Array)
      || command.plaintext.byteLength === 0
      || command.plaintext.byteLength > MAX_MLS_APPLICATION_BYTES
    ) throw new DeviceCryptoError('invalid-request')
    return await this.mutateAndCheckpointWithMessageContent(command, active => {
      const output = active.protectApplicationMessage(
        command.conversationId,
        command.clientMessageId,
        command.plaintext,
      )
      try {
        return {
          ciphertext: output.ciphertext.slice(),
          epoch: safeUnsignedInteger(output.epoch),
        }
      } finally {
        output.free()
      }
    })
  }

  async unprotectMessage(
    command: UnprotectMlsMessageCommand,
  ): Promise<UnprotectMlsMessageResult> {
    if (
      !validMessageRouting(command.conversationId, command.clientMessageId)
      || !validWireBytes(command.ciphertext)
    ) throw new DeviceCryptoError('invalid-request')
    const active = this.active
    if (!active) throw new DeviceCryptoError('not-provisioned')
    try {
      const cached = await this.vault.loadMessageContent(
        active.userId,
        active.deviceId,
        command.conversationId,
        command.clientMessageId,
      )
      if (cached !== null) return { plaintext: cached, revision: active.revision }
    } catch (error) {
      throw translateError(error)
    }
    return await this.mutateAndCheckpointWithMessageContent(command, active => {
      try {
        return {
          plaintext: active.unprotectApplicationMessage(
            command.conversationId,
            command.clientMessageId,
            command.ciphertext,
          ).slice(),
        }
      } catch (error) {
        // Match the two fixed errors from the OpenMLS WASM boundary.
        if (error instanceof Error && (
          error.message === 'MLS group is not available'
          || error.message === 'MLS message keys are unavailable'
        )) throw new DeviceCryptoError('message-key-unavailable')
        throw error
      }
    })
  }

  async signCallBinding(command: CallBindingCommand): Promise<CallBindingSignatureResult> {
    this.assertCallBinding(command)
    const active = this.active
    if (!active) throw new DeviceCryptoError('not-provisioned')
    try {
      const signature = active.value.signCallBinding(
        command.role,
        command.conversationId,
        command.callId,
        command.callerUserId,
        command.callerDeviceId,
        command.calleeUserId,
        command.calleeDeviceId ?? '',
        command.sdp,
      ).slice()
      if (signature.byteLength !== CALL_SIGNATURE_BYTES) {
        throw new DeviceCryptoError('operation-failed')
      }
      return { signature }
    } catch (error) {
      throw translateError(error)
    }
  }

  async verifyCallBinding(
    command: CallBindingCommand & { signature: Uint8Array },
  ): Promise<CallBindingVerificationResult> {
    this.assertCallBinding(command)
    if (command.signature.byteLength !== CALL_SIGNATURE_BYTES) {
      throw new DeviceCryptoError('invalid-request')
    }
    const active = this.active
    if (!active) throw new DeviceCryptoError('not-provisioned')
    try {
      active.value.verifyCallBinding(
        command.role,
        command.conversationId,
        command.callId,
        command.callerUserId,
        command.callerDeviceId,
        command.calleeUserId,
        command.calleeDeviceId ?? '',
        command.sdp,
        command.signature,
      )
      return { verified: true }
    } catch {
      throw new DeviceCryptoError('operation-failed')
    }
  }

  async deriveCallVerificationCode(
    command: CallVerificationCodeCommand,
  ): Promise<CallVerificationCodeResult> {
    const offer: CallBindingCommand = {
      role: 'offer',
      conversationId: command.conversationId,
      callId: command.callId,
      callerUserId: command.callerUserId,
      callerDeviceId: command.callerDeviceId,
      calleeUserId: command.calleeUserId,
      calleeDeviceId: null,
      sdp: command.offerSdp,
    }
    this.assertCallBinding(offer)
    if (
      !UUID_PATTERN.test(command.calleeDeviceId)
      || !validCallSdp(command.answerSdp)
      || command.offerSignature.byteLength !== CALL_SIGNATURE_BYTES
      || command.answerSignature.byteLength !== CALL_SIGNATURE_BYTES
    ) throw new DeviceCryptoError('invalid-request')
    const active = this.active
    if (!active) throw new DeviceCryptoError('not-provisioned')
    try {
      const code = active.value.callVerificationCode(
        command.conversationId,
        command.callId,
        command.callerUserId,
        command.callerDeviceId,
        command.calleeUserId,
        command.calleeDeviceId,
        command.offerSdp,
        command.offerSignature,
        command.answerSdp,
        command.answerSignature,
      )
      if (!/^\d{4} \d{4} \d{4}$/.test(code)) {
        throw new DeviceCryptoError('operation-failed')
      }
      return { code }
    } catch (error) {
      throw translateError(error)
    }
  }

  dispose(): void {
    this.active?.value.free()
    this.active = null
    this.vault.close()
  }

  private assertCommand(command: DeviceCryptoIdentityCommand): void {
    if (!validCommand(command)) throw new DeviceCryptoError('invalid-request')
  }

  private assertCallBinding(command: CallBindingCommand): void {
    if (
      !UUID_PATTERN.test(command.conversationId)
      || !UUID_PATTERN.test(command.callId)
      || !UUID_PATTERN.test(command.callerUserId)
      || !UUID_PATTERN.test(command.callerDeviceId)
      || !UUID_PATTERN.test(command.calleeUserId)
      || command.callerUserId === command.calleeUserId
      || !validCallSdp(command.sdp)
      || (command.role === 'offer' && command.calleeDeviceId !== null)
      || (command.role === 'answer' && (
        command.calleeDeviceId === null || !UUID_PATTERN.test(command.calleeDeviceId)
      ))
    ) throw new DeviceCryptoError('invalid-request')
  }

  private existing(command: DeviceCryptoIdentityCommand): ActiveBootstrap | null {
    if (!this.active) return null
    if (this.active.userId !== command.userId || this.active.deviceId !== command.deviceId) {
      throw new DeviceCryptoError('conflict')
    }
    return this.active
  }

  private async activate(
    command: DeviceCryptoIdentityCommand,
    ready: CryptoVaultReady,
  ): Promise<DeviceCryptoIdentity> {
    const restored = await this.module.DeviceBootstrap.restoreSealedState(
      ready.wrappingKey,
      command.userId,
      command.deviceId,
      ready.state.fingerprint,
      BigInt(ready.state.revision),
      ready.state.iv,
      ready.state.ciphertext,
    )
    const next: ActiveBootstrap = {
      ...command,
      revision: ready.state.revision,
      value: restored,
    }
    try {
      const result = this.publicIdentity(next)
      this.active?.value.free()
      this.active = next
      return result
    } catch (error) {
      restored.free()
      throw error
    }
  }

  private async seal(
    bootstrap: OpenMlsDeviceBootstrap,
    key: CryptoKey,
    revision: number,
  ): Promise<SealedCryptoStateDraft> {
    const snapshot = await bootstrap.sealState(key, BigInt(revision))
    try {
      return sealedDraft(snapshot)
    } finally {
      snapshot.free()
    }
  }

  private publicIdentity(active: ActiveBootstrap): DeviceCryptoIdentity {
    const fingerprint = active.value.fingerprint()
    const credentialIdentity = active.value.credentialIdentity()
    const signaturePublicKey = active.value.signaturePublicKey()
    const keyPackage = active.value.keyPackage()
    const initialKeyPackageRef = active.value.initialKeyPackageRef()
    if (
      !FINGERPRINT_PATTERN.test(fingerprint)
      || !FINGERPRINT_PATTERN.test(initialKeyPackageRef)
      || credentialIdentity.byteLength !== CREDENTIAL_IDENTITY_BYTES
      || signaturePublicKey.byteLength !== SIGNATURE_PUBLIC_KEY_BYTES
      || keyPackage.byteLength === 0
      || keyPackage.byteLength > MAX_KEY_PACKAGE_BYTES
    ) {
      throw new DeviceCryptoError('corrupt-state')
    }
    return {
      userId: active.userId,
      deviceId: active.deviceId,
      revision: active.revision,
      fingerprint,
      initialKeyPackageRef,
      credentialIdentity: credentialIdentity.slice(),
      signaturePublicKey: signaturePublicKey.slice(),
      keyPackage: keyPackage.slice(),
    }
  }

  private async mutateAndCheckpoint<T extends object>(
    operation: (active: OpenMlsDeviceBootstrap) => T,
  ): Promise<T & { revision: number }> {
    return await this.enqueueMutation(async () => {
      const active = this.active
      if (!active) throw new DeviceCryptoError('not-provisioned')
      try {
        const result = operation(active.value)
        const stored = await this.vault.update(
          active.userId,
          active.deviceId,
          (key, revision) => this.seal(active.value, key, revision),
        )
        active.revision = stored.revision
        return { ...result, revision: active.revision }
      } catch (error) {
        // A failed mutation/checkpoint must never keep a potentially advanced
        // sender/receiver ratchet alive against the previous durable snapshot.
        // Restore that snapshot immediately so one undecryptable historical
        // message cannot disable every later crypto operation until login.
        await this.restoreDurableStateAfterFailure(active)
        throw translateError(error)
      }
    })
  }

  private async mutateAndCheckpointWithMessageContent<
    T extends { plaintext: Uint8Array } | { ciphertext: Uint8Array },
  >(
    routing: {
      conversationId: string
      clientMessageId: string
      plaintext?: Uint8Array
    },
    operation: (active: OpenMlsDeviceBootstrap) => T,
  ): Promise<T & { revision: number }> {
    return await this.enqueueMutation(async () => {
      const active = this.active
      if (!active) throw new DeviceCryptoError('not-provisioned')
      try {
        const result = operation(active.value)
        const plaintext = 'plaintext' in result ? result.plaintext : routing.plaintext
        if (!plaintext) throw new DeviceCryptoError('operation-failed')
        const stored = await this.vault.updateWithMessageContent(
          active.userId,
          active.deviceId,
          routing.conversationId,
          routing.clientMessageId,
          plaintext,
          (key, revision) => this.seal(active.value, key, revision),
        )
        active.revision = stored.revision
        return { ...result, revision: active.revision }
      } catch (error) {
        await this.restoreDurableStateAfterFailure(active)
        throw translateError(error)
      }
    })
  }

  private enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationTail.then(operation)
    this.mutationTail = result.then(() => undefined, () => undefined)
    return result
  }

  private async restoreDurableStateAfterFailure(failed: ActiveBootstrap): Promise<void> {
    // Concurrent operations can fail against the same instance. Only the
    // first failure owns disposal/restoration; later failures must not free
    // the replacement restored by it.
    if (this.active !== failed) return
    this.active = null
    failed.value.free()

    try {
      const loaded = await this.vault.load(failed.userId, failed.deviceId)
      if (loaded.status !== 'ready' || this.active !== null) return
      await this.activate(
        { userId: failed.userId, deviceId: failed.deviceId },
        loaded,
      )
    } catch {
      // Preserve the original operation error. Leaving the runtime inactive
      // is safer than accepting an unverified or unavailable checkpoint.
    }
  }
}

// Fixed staged-Commit error messages from the OpenMLS WASM boundary. They
// describe a lifecycle conflict, not a corrupt or unavailable runtime.
const STAGED_COMMIT_CONFLICTS = new Set([
  'MLS group already has a pending commit',
  'MLS pending commit is not available',
  'MLS group already exists',
])

function stagedCommitOperation<T>(operation: () => T): T {
  try {
    return operation()
  } catch (error) {
    if (error instanceof Error && STAGED_COMMIT_CONFLICTS.has(error.message)) {
      throw new DeviceCryptoError('conflict')
    }
    throw error
  }
}

function safeUnsignedInteger(value: bigint): number {
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < 0 || BigInt(number) !== value) {
    throw new DeviceCryptoError('corrupt-state')
  }
  return number
}

function validWireBytes(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array
    && value.byteLength > 0
    && value.byteLength <= MAX_MLS_WIRE_BYTES
}

function validMessageRouting(conversationId: string, clientMessageId: string): boolean {
  return UUID_PATTERN.test(conversationId) && UUID_PATTERN.test(clientMessageId)
}

function validCallSdp(value: string): boolean {
  return value.length > 0
    && new TextEncoder().encode(value).byteLength <= MAX_CALL_SDP_BYTES
}

function validConversationRoster(
  conversationId: string,
  desiredDeviceIds: readonly string[],
): boolean {
  return UUID_PATTERN.test(conversationId)
    && desiredDeviceIds.length > 0
    && desiredDeviceIds.length <= MAX_MLS_ADD_MEMBERS + 1
    && desiredDeviceIds.every(item => UUID_PATTERN.test(item))
    && new Set(desiredDeviceIds).size === desiredDeviceIds.length
}
