import { DeviceCryptoError } from '../device-crypto/errors'
import { ApplicationError } from '../errors'
import type { ClientIdGenerator } from '../ports/client-id-generator'
import type {
  ConversationCryptoGateway,
  ConversationCryptoGeneration,
} from '../ports/conversation-crypto-gateway'
import type {
  ConversationCryptoLocalState,
  ConversationCryptoStateRepository,
} from '../ports/conversation-crypto-state-repository'
import type { DeviceCryptoGateway } from '../ports/device-crypto-gateway'
import type { MlsConversationGateway } from '../ports/mls-conversation-gateway'

export interface ReconcileConversationCryptoCommand {
  readonly conversationId: string
  readonly deviceId: string
}

export interface ReconcileConversationCryptoResult {
  readonly status: 'blocked' | 'pending' | 'ready'
  readonly generationId: string
  readonly generationNumber: number
  readonly blockReason: string | null
  readonly epoch: number | null
}

export interface ReconcileConversationCryptoHooks {
  readonly beforeEpochAdvance?: (conversationId: string) => Promise<void>
  /**
   * Called after a staged coordinator Commit was discarded and the local
   * control state moved back to its base. Cached READY bindings are stale.
   */
  readonly onLocalStateReset?: (conversationId: string) => void
}

interface ReconcileAttempt {
  readonly retryAfterCatchUp: boolean
  readonly recheckRejectedFinalize: boolean
}

type CoordinatorCheckpointPhase = 'coordinator-checkpointed' | 'coordinator-update-checkpointed'

type CoordinatorCheckpoint = ConversationCryptoLocalState & {
  readonly phase: CoordinatorCheckpointPhase
  readonly generationId: string
  readonly generationNumber: number
  readonly epoch: number
}

export class ReconcileConversationCrypto {
  constructor(
    private readonly server: ConversationCryptoGateway,
    private readonly state: ConversationCryptoStateRepository,
    private readonly deviceCrypto: DeviceCryptoGateway,
    private readonly mls: MlsConversationGateway,
    private readonly ids: ClientIdGenerator,
  ) {}

  async execute(
    command: ReconcileConversationCryptoCommand,
    hooks: ReconcileConversationCryptoHooks = {},
  ): Promise<ReconcileConversationCryptoResult> {
    return await this.reconcile(command, hooks, {
      retryAfterCatchUp: true,
      recheckRejectedFinalize: true,
    })
  }

  private async reconcile(
    command: ReconcileConversationCryptoCommand,
    hooks: ReconcileConversationCryptoHooks,
    attempt: ReconcileAttempt,
  ): Promise<ReconcileConversationCryptoResult> {
    if (!command.conversationId || !command.deviceId) {
      throw new TypeError('conversation and device binding is required')
    }
    let local = await this.state.load(command.deviceId, command.conversationId)
    const bootstrapRequestId = local?.phase === 'ready'
      ? this.ids.create()
      : local?.bootstrapRequestId ?? this.ids.create()
    if (local === null) {
      local = bootstrapState(command, bootstrapRequestId)
      await this.state.save(local)
    }
    const generation = await this.server.begin(command.conversationId, bootstrapRequestId)
    this.assertGenerationBinding(generation, command.conversationId)
    local = await this.resumeAppliedCheckpoint(command, local)
    local = await this.resolveCoordinatorCheckpoint(command, local, generation, hooks)
    const waitingForLeaf = generation.blockReason === 'device_roster_changed'
    if (generation.status !== 'blocked' || waitingForLeaf) {
      const beforeCatchUp = local.generationNumber
      local = await this.recoverCheckpointFromSealedGroup(command, local, generation.generationNumber)
      local = await this.catchUpReadyGenerations(
        command,
        local,
        generation.generationNumber,
        hooks,
      )
      if (
        attempt.retryAfterCatchUp && waitingForLeaf && local.phase === 'ready'
        && local.generationNumber !== beforeCatchUp
      ) {
        // The current roster may be blocked while this device still needs to
        // acknowledge its Welcome from the last ready generation.
        return await this.reconcile(command, hooks, { ...attempt, retryAfterCatchUp: false })
      }
    }
    if (generation.status === 'blocked') {
      if (local.phase === 'bootstrap-requested') {
        await this.state.save(bootstrapState(command, this.ids.create()))
      }
      return result(generation)
    }
    if (generation.coordinatorDeviceId === command.deviceId) {
      return await this.reconcileCoordinator(
        command,
        generation,
        local,
        bootstrapRequestId,
        hooks,
        attempt,
      )
    }
    return await this.reconcileMember(command, generation, local, hooks)
  }

  /**
   * A coordinator checkpoint holds a Commit that is staged, not merged. Decide
   * from authoritative server state whether to merge it or drop it before any
   * other transition: merging a Commit the server superseded would leave this
   * leaf on an epoch no other member shares.
   */
  private async resolveCoordinatorCheckpoint(
    command: ReconcileConversationCryptoCommand,
    local: ConversationCryptoLocalState,
    current: ConversationCryptoGeneration,
    hooks: ReconcileConversationCryptoHooks,
  ): Promise<ConversationCryptoLocalState> {
    if (!isCoordinatorPhase(local.phase)) return local
    const checkpoint = coordinatorCheckpoint(local)
    if (checkpoint.generationId === current.generationId) {
      // Pending: the coordinator path retries finalize from checkpointed bytes.
      if (current.status === 'pending') return checkpoint
      if (current.status === 'ready') {
        return await this.confirmCheckpoint(command, checkpoint, current, hooks)
      }
      throw new DeviceCryptoError('conflict')
    }
    if (checkpoint.baseGenerationNumber === undefined) {
      return await this.resolveLegacyCheckpoint(command, checkpoint, current, hooks)
    }
    // Another generation is current. Ours may still have been finalized just
    // before a later roster change; only then is merging it correct.
    const ours = await this.findReadyGeneration(
      command.conversationId,
      checkpoint.baseGenerationNumber ?? 0,
      checkpoint.generationId,
      current.generationNumber,
    )
    if (ours !== null) return await this.confirmCheckpoint(command, checkpoint, ours, hooks)
    return await this.discardCheckpoint(command, checkpoint, hooks)
  }

  /**
   * Checkpoints written before staged Commits existed were merged locally
   * before finalize. If the server never accepted that Commit, this leaf is
   * forked and only explicit re-enrollment can restore it.
   */
  private async resolveLegacyCheckpoint(
    command: ReconcileConversationCryptoCommand,
    checkpoint: CoordinatorCheckpoint,
    current: ConversationCryptoGeneration,
    hooks: ReconcileConversationCryptoHooks,
  ): Promise<ConversationCryptoLocalState> {
    const ours = await this.findReadyGeneration(
      command.conversationId,
      checkpoint.generationNumber - 1,
      checkpoint.generationId,
      current.generationNumber,
    )
    // Confirm is idempotent for a Commit that the legacy flow already merged.
    if (ours !== null) return await this.confirmCheckpoint(command, checkpoint, ours, hooks)
    const inspection = await this.mls.inspectConversation({
      conversationId: command.conversationId,
    })
    if (inspection.epoch === null || inspection.epoch === checkpoint.epoch) {
      throw new DeviceCryptoError('local-state-lost')
    }
    // The sealed group never advanced to the rejected epoch. Rebuild the READY
    // control state only through the exact epoch + roster recovery below.
    hooks.onLocalStateReset?.(command.conversationId)
    const reset = bootstrapState(command, this.ids.create())
    await this.state.save(reset)
    return reset
  }

  private async confirmCheckpoint(
    command: ReconcileConversationCryptoCommand,
    checkpoint: CoordinatorCheckpoint,
    generation: ConversationCryptoGeneration,
    hooks: ReconcileConversationCryptoHooks,
  ): Promise<ConversationCryptoLocalState> {
    if (
      generation.status !== 'ready'
      || generation.generationId !== checkpoint.generationId
      || generation.generationNumber !== checkpoint.generationNumber
      || generation.epoch !== checkpoint.epoch
    ) throw new DeviceCryptoError('conflict')
    // Merging the Commit is the epoch advance. Retained ciphertext of the base
    // epoch is drained first; there is no base history for an initial group.
    if (checkpoint.phase === 'coordinator-update-checkpointed') {
      await hooks.beforeEpochAdvance?.(command.conversationId)
    }
    const confirmed = await this.mls.confirmPendingCommit({
      conversationId: command.conversationId,
      epoch: checkpoint.epoch,
    })
    if (confirmed.epoch !== checkpoint.epoch) throw new DeviceCryptoError('conflict')
    const ready = readyState(checkpoint, generation)
    await this.state.save(ready)
    return ready
  }

  private async discardCheckpoint(
    command: ReconcileConversationCryptoCommand,
    checkpoint: CoordinatorCheckpoint,
    hooks: ReconcileConversationCryptoHooks,
  ): Promise<ConversationCryptoLocalState> {
    const discarded = await this.mls.discardPendingCommit({
      conversationId: command.conversationId,
    })
    hooks.onLocalStateReset?.(command.conversationId)
    if (
      checkpoint.baseGenerationId === null
      || checkpoint.baseGenerationId === undefined
      || checkpoint.baseGenerationNumber === null
      || checkpoint.baseGenerationNumber === undefined
      || checkpoint.baseEpoch === null
      || checkpoint.baseEpoch === undefined
    ) {
      // A staged initial group is removed by the discard. A later Welcome from
      // the accepted coordinator joins this device instead.
      if (discarded.epoch !== null) throw new DeviceCryptoError('local-state-lost')
      const reset = bootstrapState(command, this.ids.create())
      await this.state.save(reset)
      return reset
    }
    if (discarded.epoch !== checkpoint.baseEpoch) throw new DeviceCryptoError('local-state-lost')
    const reset: ConversationCryptoLocalState = withoutCheckpointBase({
      ...checkpoint,
      generationId: checkpoint.baseGenerationId,
      generationNumber: checkpoint.baseGenerationNumber,
      phase: 'ready',
      epoch: checkpoint.baseEpoch,
      commit: null,
      ratchetTree: null,
      welcome: null,
      targetDeviceIds: [],
      updatedAt: new Date().toISOString(),
    })
    await this.state.save(reset)
    return reset
  }

  private async findReadyGeneration(
    conversationId: string,
    afterGenerationNumber: number,
    generationId: string,
    observedGenerationNumber: number,
  ): Promise<ConversationCryptoGeneration | null> {
    let cursor = Math.max(0, afterGenerationNumber)
    while (cursor < observedGenerationNumber) {
      const generations = await this.server.listReadyAfter(conversationId, cursor)
      if (generations.length === 0) return null
      for (const generation of generations) {
        this.assertGenerationBinding(generation, conversationId)
        if (generation.status !== 'ready' || generation.generationNumber <= cursor) {
          throw new DeviceCryptoError('conflict')
        }
        if (generation.generationId === generationId) return generation
        cursor = generation.generationNumber
      }
      if (generations.length < 100) return null
    }
    return null
  }

  private async recoverCheckpointFromSealedGroup(
    command: ReconcileConversationCryptoCommand,
    local: ConversationCryptoLocalState,
    observedGenerationNumber: number,
  ): Promise<ConversationCryptoLocalState> {
    if (local.phase !== 'bootstrap-requested') return local
    const inspection = await this.mls.inspectConversation({
      conversationId: command.conversationId,
    })
    if (inspection.epoch === null) return local
    const inspectedRoster = canonicalRoster(inspection.deviceIds)
    if (!inspectedRoster.includes(command.deviceId)) {
      throw new DeviceCryptoError('local-state-lost')
    }

    const matches: ConversationCryptoGeneration[] = []
    let cursor = 0
    while (cursor < observedGenerationNumber) {
      const generations = await this.server.listReadyAfter(command.conversationId, cursor)
      if (generations.length === 0) break
      let advanced = false
      for (const generation of generations) {
        this.assertGenerationBinding(generation, command.conversationId)
        if (
          generation.status !== 'ready'
          || generation.epoch === null
          || generation.generationNumber <= cursor
          || generation.generationNumber > observedGenerationNumber
        ) throw new DeviceCryptoError('conflict')
        cursor = generation.generationNumber
        advanced = true
        if (
          generation.epoch === inspection.epoch
          && sameRoster(
            inspectedRoster,
            generation.requiredDevices.map(device => device.deviceId),
          )
        ) matches.push(generation)
      }
      if (!advanced || generations.length < 100) break
    }
    if (matches.length !== 1) throw new DeviceCryptoError('local-state-lost')
    const recovered = readyState(local, matches[0]!)
    await this.state.save(recovered)
    return recovered
  }

  private async resumeAppliedCheckpoint(
    command: ReconcileConversationCryptoCommand,
    local: ConversationCryptoLocalState,
  ): Promise<ConversationCryptoLocalState> {
    if (local.phase !== 'joined' && local.phase !== 'commit-applied') return local
    if (
      local.generationId === null
      || local.generationNumber === null
      || local.epoch === null
    ) throw new DeviceCryptoError('corrupt-state')
    if (local.phase === 'joined') {
      await this.server.acknowledgeWelcome(command.conversationId, local.generationId)
    }
    const ready: ConversationCryptoLocalState = {
      ...local,
      phase: 'ready',
      updatedAt: new Date().toISOString(),
    }
    await this.state.save(ready)
    return ready
  }

  private async catchUpReadyGenerations(
    command: ReconcileConversationCryptoCommand,
    initial: ConversationCryptoLocalState,
    observedGenerationNumber: number,
    hooks: ReconcileConversationCryptoHooks,
  ): Promise<ConversationCryptoLocalState> {
    let local = initial
    let cursor = local.generationNumber ?? 0
    while (cursor < observedGenerationNumber) {
      const updates = await this.server.listReadyAfter(command.conversationId, cursor)
      if (updates.length === 0) break
      let advanced = false
      for (const generation of updates) {
        this.assertGenerationBinding(generation, command.conversationId)
        if (
          generation.status !== 'ready'
          || generation.epoch === null
          || generation.generationNumber <= cursor
          || generation.generationNumber > observedGenerationNumber
        ) throw new DeviceCryptoError('conflict')
        if (!generation.requiredDevices.some(device => device.deviceId === command.deviceId)) {
          cursor = generation.generationNumber
          advanced = true
          continue
        }
        local = await this.applyReadyGeneration(command, local, generation, hooks)
        cursor = generation.generationNumber
        advanced = true
        if (cursor === observedGenerationNumber) break
      }
      if (!advanced || updates.length < 100) break
    }
    return local
  }

  private async applyReadyGeneration(
    command: ReconcileConversationCryptoCommand,
    local: ConversationCryptoLocalState,
    generation: ConversationCryptoGeneration,
    hooks: ReconcileConversationCryptoHooks,
  ): Promise<ConversationCryptoLocalState> {
    const welcome = generation.welcome
    let checkpoint: ConversationCryptoLocalState
    if (welcome !== null) {
      if (
        welcome.targetDeviceId !== command.deviceId
        || generation.ratchetTree === null
      ) throw new DeviceCryptoError('conflict')
      const priorGenerationNumber = local.generationNumber
      if (
        priorGenerationNumber !== null
        && generation.generationNumber <= priorGenerationNumber + 1
      ) throw new DeviceCryptoError('conflict')
      if (priorGenerationNumber !== null) {
        await hooks.beforeEpochAdvance?.(command.conversationId)
      }
      const joined = priorGenerationNumber === null
        ? await this.mls.joinConversation({
            conversationId: command.conversationId,
            welcome: welcome.welcome,
            ratchetTree: generation.ratchetTree,
          })
        : await this.mls.rejoinConversation({
            conversationId: command.conversationId,
            welcome: welcome.welcome,
            ratchetTree: generation.ratchetTree,
          })
      if (joined.epoch !== generation.epoch) throw new DeviceCryptoError('conflict')
      checkpoint = generationState(local, generation, 'joined')
      await this.state.save(checkpoint)
      if (welcome.acknowledgedAt === null) {
        await this.server.acknowledgeWelcome(command.conversationId, generation.generationId)
      }
    } else {
      if (
        local.phase !== 'ready'
        || local.generationNumber === null
        || generation.generationNumber <= local.generationNumber
        || generation.commit === null
      ) throw new DeviceCryptoError(
        local.phase === 'bootstrap-requested' ? 'local-state-lost' : 'conflict',
      )
      await hooks.beforeEpochAdvance?.(command.conversationId)
      const applied = await this.mls.applyCommit({
        conversationId: command.conversationId,
        commit: generation.commit,
        desiredDeviceIds: generation.requiredDevices.map(device => device.deviceId),
      })
      if (applied.epoch !== generation.epoch) throw new DeviceCryptoError('conflict')
      checkpoint = generationState(local, generation, 'commit-applied')
      await this.state.save(checkpoint)
    }
    const ready = readyState(checkpoint, generation)
    await this.state.save(ready)
    return ready
  }

  private async reconcileCoordinator(
    command: ReconcileConversationCryptoCommand,
    generation: ConversationCryptoGeneration,
    local: ConversationCryptoLocalState | null,
    bootstrapRequestId: string,
    hooks: ReconcileConversationCryptoHooks,
    attempt: ReconcileAttempt,
  ): Promise<ReconcileConversationCryptoResult> {
    if (generation.status === 'ready') {
      // A ready coordinator checkpoint was already confirmed by
      // resolveCoordinatorCheckpoint before reaching this point.
      if (!sameGeneration(local, generation) || local.phase !== 'ready') {
        throw new DeviceCryptoError('conflict')
      }
      return result(generation)
    }

    let checkpoint: CoordinatorCheckpoint | null = sameGeneration(local, generation)
      && isCoordinatorPhase(local.phase)
      ? coordinatorCheckpoint(local)
      : null
    if (checkpoint === null) {
      const targets = generation.requiredDevices.filter(device => device.keyPackage !== null)
      for (const target of targets) {
        if (
          target.fingerprint === null
          || target.credentialIdentity === null
          || target.signaturePublicKey === null
          || target.keyPackageRef === null
          || target.keyPackage === null
        ) throw new DeviceCryptoError('conflict')
        await this.deviceCrypto.validateKeyPackage({
          targetUserId: target.userId,
          targetDeviceId: target.deviceId,
          credentialIdentity: target.credentialIdentity,
          signaturePublicKey: target.signaturePublicKey,
          fingerprint: target.fingerprint,
          packageRef: target.keyPackageRef,
          keyPackage: target.keyPackage,
        })
      }
      const base = local?.phase === 'ready'
        && local.generationId !== null
        && local.generationNumber !== null
        && local.epoch !== null
        && local.generationNumber < generation.generationNumber
        ? {
            generationId: local.generationId,
            generationNumber: local.generationNumber,
            epoch: local.epoch,
          }
        : null
      // A Commit staged before a crash that preceded its checkpoint never
      // reached the server, so dropping it before staging again is safe.
      await this.mls.discardPendingCommit({ conversationId: command.conversationId })
      // Stage only: the local epoch advances after authoritative finalization.
      const created = base !== null
        ? await this.mls.stageConversationUpdate({
            conversationId: command.conversationId,
            desiredDeviceIds: generation.requiredDevices.map(device => device.deviceId),
            keyPackages: targets.map(target => target.keyPackage as Uint8Array),
          })
        : await this.mls.stageInitialConversation({
            conversationId: command.conversationId,
            keyPackages: targets.map(target => target.keyPackage as Uint8Array),
          })
      if (base !== null && ((targets.length > 0) !== (created.welcome !== null))) {
        throw new DeviceCryptoError('conflict')
      }
      checkpoint = {
        ownerDeviceId: command.deviceId,
        conversationId: command.conversationId,
        bootstrapRequestId,
        generationId: generation.generationId,
        generationNumber: generation.generationNumber,
        phase: base !== null ? 'coordinator-update-checkpointed' : 'coordinator-checkpointed',
        epoch: created.epoch,
        commit: created.commit.slice(),
        ratchetTree: created.ratchetTree.slice(),
        welcome: created.welcome?.slice() ?? null,
        targetDeviceIds: targets.map(target => target.deviceId),
        baseGenerationId: base?.generationId ?? null,
        baseGenerationNumber: base?.generationNumber ?? null,
        baseEpoch: base?.epoch ?? null,
        updatedAt: new Date().toISOString(),
      }
      await this.state.save(checkpoint)
    }
    const staged = checkpoint
    if (staged.commit === null || staged.ratchetTree === null) {
      throw new DeviceCryptoError('corrupt-state')
    }
    if (staged.targetDeviceIds.length > 0 && staged.welcome === null) {
      throw new DeviceCryptoError('corrupt-state')
    }
    let finalized: ConversationCryptoGeneration
    try {
      finalized = await this.server.finalize({
        conversationId: command.conversationId,
        generationId: generation.generationId,
        epoch: staged.epoch,
        commit: staged.commit,
        ratchetTree: staged.ratchetTree,
        welcomes: staged.targetDeviceIds.map(targetDeviceId => ({
          targetDeviceId,
          welcome: staged.welcome as Uint8Array,
        })),
      })
    } catch (error) {
      // 404/409 typically mean another leaf superseded this reservation. Re-read
      // the authoritative generation once; resolveCoordinatorCheckpoint then
      // discards the staged Commit or confirms it if it was finalized after all.
      // Network failures keep the checkpoint for a later retry.
      if (attempt.recheckRejectedFinalize && finalizeRejected(error)) {
        return await this.reconcile(command, hooks, {
          ...attempt,
          recheckRejectedFinalize: false,
        })
      }
      throw error
    }
    this.assertReadyFinalization(generation, finalized)
    await this.confirmCheckpoint(command, staged, finalized, hooks)
    return result(finalized)
  }

  private async reconcileMember(
    command: ReconcileConversationCryptoCommand,
    generation: ConversationCryptoGeneration,
    local: ConversationCryptoLocalState | null,
    hooks: ReconcileConversationCryptoHooks,
  ): Promise<ReconcileConversationCryptoResult> {
    if (generation.status === 'pending') return result(generation)
    if (sameGeneration(local, generation) && local.phase === 'ready') {
      return result(generation)
    }
    if (sameGeneration(local, generation) && local.phase === 'commit-applied') {
      await this.state.save(readyState(local, generation))
      return result(generation)
    }
    const welcome = generation.welcome
    if (generation.epoch === null) throw new DeviceCryptoError('conflict')
    if (welcome === null) {
      if (
        local?.phase !== 'ready'
        || local.generationNumber === null
        || generation.generationNumber <= local.generationNumber
        || generation.commit === null
      ) throw new DeviceCryptoError(
        local?.phase === 'bootstrap-requested' ? 'local-state-lost' : 'conflict',
      )
      await hooks.beforeEpochAdvance?.(command.conversationId)
      const applied = await this.mls.applyCommit({
        conversationId: command.conversationId,
        commit: generation.commit,
        desiredDeviceIds: generation.requiredDevices.map(device => device.deviceId),
      })
      if (applied.epoch !== generation.epoch) throw new DeviceCryptoError('conflict')
      const checkpoint: ConversationCryptoLocalState = {
        ...local,
        generationId: generation.generationId,
        generationNumber: generation.generationNumber,
        phase: 'commit-applied',
        epoch: applied.epoch,
        updatedAt: new Date().toISOString(),
      }
      await this.state.save(checkpoint)
      await this.state.save(readyState(checkpoint, generation))
      return result(generation)
    }
    if (
      welcome.targetDeviceId !== command.deviceId
      || generation.ratchetTree === null
    ) throw new DeviceCryptoError('conflict')
    let joined = sameGeneration(local, generation)
      && (local.phase === 'joined' || local.phase === 'ready')
      ? local
      : null
    if (joined === null) {
      const state = await this.mls.joinConversation({
        conversationId: command.conversationId,
        welcome: welcome.welcome,
        ratchetTree: generation.ratchetTree,
      })
      if (state.epoch !== generation.epoch) throw new DeviceCryptoError('conflict')
      joined = {
        ownerDeviceId: command.deviceId,
        conversationId: command.conversationId,
        bootstrapRequestId: local?.bootstrapRequestId ?? this.ids.create(),
        generationId: generation.generationId,
        generationNumber: generation.generationNumber,
        phase: 'joined',
        epoch: state.epoch,
        commit: null,
        ratchetTree: null,
        welcome: null,
        targetDeviceIds: [],
        updatedAt: new Date().toISOString(),
      }
      await this.state.save(joined)
    }
    if (welcome.acknowledgedAt === null) {
      await this.server.acknowledgeWelcome(command.conversationId, generation.generationId)
    }
    await this.state.save(readyState(joined, generation))
    return result(generation)
  }

  private assertGenerationBinding(
    generation: ConversationCryptoGeneration,
    conversationId: string,
  ): void {
    if (generation.conversationId !== conversationId || generation.protocolVersion !== 2) {
      throw new DeviceCryptoError('conflict')
    }
  }

  private assertReadyFinalization(
    pending: ConversationCryptoGeneration,
    ready: ConversationCryptoGeneration,
  ): void {
    if (
      ready.status !== 'ready'
      || ready.generationId !== pending.generationId
      || ready.conversationId !== pending.conversationId
      || ready.generationNumber !== pending.generationNumber
    ) throw new DeviceCryptoError('conflict')
  }
}

function bootstrapState(
  command: ReconcileConversationCryptoCommand,
  bootstrapRequestId: string,
): ConversationCryptoLocalState {
  return {
    ownerDeviceId: command.deviceId,
    conversationId: command.conversationId,
    bootstrapRequestId,
    generationId: null,
    generationNumber: null,
    phase: 'bootstrap-requested',
    epoch: null,
    commit: null,
    ratchetTree: null,
    welcome: null,
    targetDeviceIds: [],
    updatedAt: new Date().toISOString(),
  }
}

function sameGeneration(
  local: ConversationCryptoLocalState | null,
  generation: ConversationCryptoGeneration,
): local is ConversationCryptoLocalState {
  return local !== null
    && local.generationId === generation.generationId
    && local.generationNumber === generation.generationNumber
}

function readyState(
  local: ConversationCryptoLocalState,
  generation: ConversationCryptoGeneration,
): ConversationCryptoLocalState {
  return withoutCheckpointBase({
    ...local,
    generationId: generation.generationId,
    generationNumber: generation.generationNumber,
    phase: 'ready',
    epoch: generation.epoch,
    commit: null,
    ratchetTree: null,
    welcome: null,
    targetDeviceIds: [],
    updatedAt: new Date().toISOString(),
  })
}

function generationState(
  local: ConversationCryptoLocalState,
  generation: ConversationCryptoGeneration,
  phase: 'joined' | 'commit-applied',
): ConversationCryptoLocalState {
  return withoutCheckpointBase({
    ...local,
    generationId: generation.generationId,
    generationNumber: generation.generationNumber,
    phase,
    epoch: generation.epoch,
    commit: null,
    ratchetTree: null,
    welcome: null,
    targetDeviceIds: [],
    updatedAt: new Date().toISOString(),
  })
}

function withoutCheckpointBase(
  state: ConversationCryptoLocalState,
): ConversationCryptoLocalState {
  const {
    baseGenerationId: _baseGenerationId,
    baseGenerationNumber: _baseGenerationNumber,
    baseEpoch: _baseEpoch,
    ...rest
  } = state
  return rest
}

function isCoordinatorPhase(
  phase: ConversationCryptoLocalState['phase'],
): phase is CoordinatorCheckpointPhase {
  return phase === 'coordinator-checkpointed' || phase === 'coordinator-update-checkpointed'
}

function coordinatorCheckpoint(local: ConversationCryptoLocalState): CoordinatorCheckpoint {
  if (
    !isCoordinatorPhase(local.phase)
    || local.generationId === null
    || local.generationNumber === null
    || local.epoch === null
  ) throw new DeviceCryptoError('corrupt-state')
  return local as CoordinatorCheckpoint
}

function finalizeRejected(error: unknown): boolean {
  return error instanceof ApplicationError
    && error.kind === 'http'
    && (error.status === 404 || error.status === 409)
}

function result(generation: ConversationCryptoGeneration): ReconcileConversationCryptoResult {
  return {
    status: generation.status,
    generationId: generation.generationId,
    generationNumber: generation.generationNumber,
    blockReason: generation.blockReason,
    epoch: generation.epoch,
  }
}

function canonicalRoster(deviceIds: readonly string[]): string[] {
  const result = [...deviceIds].sort()
  if (result.length === 0 || new Set(result).size !== result.length) {
    throw new DeviceCryptoError('corrupt-state')
  }
  return result
}

function sameRoster(left: readonly string[], right: readonly string[]): boolean {
  const canonicalRight = canonicalRoster(right)
  return left.length === canonicalRight.length
    && left.every((deviceId, index) => deviceId === canonicalRight[index])
}
