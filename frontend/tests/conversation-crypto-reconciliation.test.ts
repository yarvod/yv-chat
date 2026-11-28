import { describe, expect, it, vi } from 'vitest'

import { ApplicationError } from '../app/application/errors'
import { ReconcileConversationCrypto } from '../app/application/conversation-crypto/reconcile-conversation-crypto'
import type { ClientIdGenerator } from '../app/application/ports/client-id-generator'
import type {
  ConversationCryptoGateway,
  ConversationCryptoGeneration,
  FinalizeConversationCryptoCommand,
} from '../app/application/ports/conversation-crypto-gateway'
import type {
  ConversationCryptoLocalState,
  ConversationCryptoStateRepository,
} from '../app/application/ports/conversation-crypto-state-repository'
import type {
  DeviceCryptoGateway,
  DeviceCryptoIdentity,
  DeviceCryptoIdentityCommand,
  PublicKeyPackageValidationCommand,
  PublicKeyPackageValidationResult,
} from '../app/application/ports/device-crypto-gateway'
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
  MlsConversationGateway,
  MlsConversationStateResult,
  ProtectMlsMessageCommand,
  ProtectMlsMessageResult,
  UnprotectMlsMessageCommand,
  UnprotectMlsMessageResult,
  UpdateMlsConversationCommand,
  UpdateMlsConversationResult,
} from '../app/application/ports/mls-conversation-gateway'

const conversationId = '1b0a32e8-144f-4f60-bcb6-112f71bd5316'
const generationId = '50d6b08a-84ae-4bd7-829a-f40f38e9a2c1'
const coordinatorDeviceId = 'dd7c15b7-f8d2-402d-9abc-07ba98b79bfd'
const coordinatorUserId = '318887ee-2517-45fc-9635-07cf915b31b4'
const memberDeviceId = 'f34b0d48-6dc9-4ed1-9c5b-eb76544ead0a'
const memberUserId = 'd8f16ee6-7063-494e-a71b-558392476527'
const requestId = 'b24a030d-a3f0-4eed-a463-a1722920615c'
const retryRequestId = '6ae637c7-b4bc-4979-b032-00b8b9cbe155'
const secondGenerationId = 'e109d71c-8e4f-43fa-aafd-7ef7d16b2475'
const newDeviceId = '3ce72df7-3921-4c03-8ba8-4f1c0370bca9'
const fourthGenerationId = 'd7e13aed-0bf8-47cf-bcf4-4ff25b96d7e8'
const thirdGenerationId = '9f0e4ad1-3c55-4b7e-8b0d-2a6c1f7e5d43'

class MemoryState implements ConversationCryptoStateRepository {
  value: ConversationCryptoLocalState | null = null
  readonly saveCalls: ConversationCryptoLocalState[] = []

  async load(): Promise<ConversationCryptoLocalState | null> {
    return this.value
  }

  async save(state: ConversationCryptoLocalState): Promise<void> {
    this.value = state
    this.saveCalls.push(state)
  }

  close(): void {}
}

class FixedIds implements ClientIdGenerator {
  constructor(private readonly values: string[]) {}

  create(): string {
    const value = this.values.shift()
    if (!value) throw new Error('unexpected id request')
    return value
  }
}

class FakeDeviceCrypto implements DeviceCryptoGateway {
  readonly validateKeyPackage = vi.fn(async (
    _command: PublicKeyPackageValidationCommand,
  ): Promise<PublicKeyPackageValidationResult> => ({ validated: true }))

  provision(_command: DeviceCryptoIdentityCommand): Promise<DeviceCryptoIdentity> {
    throw new Error('not used')
  }

  restore(_command: DeviceCryptoIdentityCommand): Promise<DeviceCryptoIdentity> {
    throw new Error('not used')
  }

  checkpoint(): Promise<DeviceCryptoIdentity> {
    throw new Error('not used')
  }

  dispose(): Promise<void> {
    return Promise.resolve()
  }
}

class FakeMls implements MlsConversationGateway {
  readonly inspectConversation = vi.fn(async (
    _command: InspectMlsConversationCommand,
  ): Promise<MlsConversationInspectionResult> => ({
    epoch: null,
    deviceIds: [],
    revision: 1,
  }))

  readonly stageInitialConversation = vi.fn(async (
    _command: BootstrapMlsConversationCommand,
  ): Promise<BootstrapMlsConversationResult> => ({
    commit: new Uint8Array([1]),
    welcome: new Uint8Array([2]),
    ratchetTree: new Uint8Array([3]),
    epoch: 2,
    revision: 2,
  }))

  readonly joinConversation = vi.fn(async (
    _command: JoinMlsConversationCommand,
  ): Promise<MlsConversationStateResult> => ({ epoch: 2, revision: 2 }))

  readonly rejoinConversation = vi.fn(async (
    _command: JoinMlsConversationCommand,
  ): Promise<MlsConversationStateResult> => ({ epoch: 5, revision: 5 }))

  readonly stageConversationUpdate = vi.fn(async (
    _command: UpdateMlsConversationCommand,
  ): Promise<UpdateMlsConversationResult> => ({
    commit: new Uint8Array([9]),
    welcome: new Uint8Array([10]),
    ratchetTree: new Uint8Array([11]),
    epoch: 3,
    revision: 3,
  }))

  readonly confirmPendingCommit = vi.fn(async (
    command: ConfirmMlsCommitCommand,
  ): Promise<MlsConversationStateResult> => ({ epoch: command.epoch, revision: 4 }))

  readonly discardPendingCommit = vi.fn(async (
    _command: DiscardMlsCommitCommand,
  ): Promise<DiscardMlsCommitResult> => ({ discarded: true, epoch: null, revision: 4 }))

  readonly applyCommit = vi.fn(async (
    _command: ApplyMlsCommitCommand,
  ): Promise<MlsConversationStateResult> => ({ epoch: 3, revision: 3 }))

  protectMessage(_command: ProtectMlsMessageCommand): Promise<ProtectMlsMessageResult> {
    throw new Error('not used')
  }

  unprotectMessage(_command: UnprotectMlsMessageCommand): Promise<UnprotectMlsMessageResult> {
    throw new Error('not used')
  }
}

class CoordinatorServer implements ConversationCryptoGateway {
  finalizeAttempts = 0
  failFirstFinalize = true

  async getCurrent(): Promise<ConversationCryptoGeneration> {
    return generation('pending', coordinatorDeviceId)
  }

  async begin(): Promise<ConversationCryptoGeneration> {
    return generation('pending', coordinatorDeviceId)
  }

  async listReadyAfter(): Promise<readonly ConversationCryptoGeneration[]> {
    return []
  }

  async finalize(_command: FinalizeConversationCryptoCommand): Promise<ConversationCryptoGeneration> {
    this.finalizeAttempts += 1
    if (this.failFirstFinalize && this.finalizeAttempts === 1) throw new Error('network lost')
    return generation('ready', coordinatorDeviceId)
  }

  acknowledgeWelcome(): Promise<void> {
    throw new Error('not used')
  }
}

class MemberServer implements ConversationCryptoGateway {
  acknowledgeAttempts = 0
  failFirstAcknowledge = true

  async getCurrent(): Promise<ConversationCryptoGeneration> {
    return generation('ready', coordinatorDeviceId, memberDeviceId)
  }

  async begin(): Promise<ConversationCryptoGeneration> {
    return generation('ready', coordinatorDeviceId, memberDeviceId)
  }

  async listReadyAfter(
    _conversationId: string,
    afterGenerationNumber: number,
  ): Promise<readonly ConversationCryptoGeneration[]> {
    return afterGenerationNumber < 1
      ? [generation('ready', coordinatorDeviceId, memberDeviceId)]
      : []
  }

  finalize(): Promise<ConversationCryptoGeneration> {
    throw new Error('not used')
  }

  async acknowledgeWelcome(): Promise<void> {
    this.acknowledgeAttempts += 1
    if (this.failFirstAcknowledge && this.acknowledgeAttempts === 1) {
      throw new Error('network lost')
    }
  }
}

describe('conversation crypto reconciliation', () => {
  it('applies an outstanding Welcome even while the next roster is blocked', async () => {
    const earlier = generation('ready', coordinatorDeviceId, memberDeviceId)
    const blocked: ConversationCryptoGeneration = {
      ...generation('pending', coordinatorDeviceId),
      generationId: secondGenerationId,
      generationNumber: 2,
      status: 'blocked',
      blockReason: 'device_roster_changed',
    }
    const acknowledgeWelcome = vi.fn(async () => undefined)
    const begin = vi.fn().mockResolvedValue(blocked)
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(),
      listReadyAfter: vi.fn(async (_id, after) => after === 0 ? [earlier] : []),
      begin,
      finalize: vi.fn(),
      acknowledgeWelcome,
    }
    const state = new MemoryState()
    const mls = new FakeMls()
    const useCase = new ReconcileConversationCrypto(
      server, state, new FakeDeviceCrypto(), mls, new FixedIds([requestId, retryRequestId]),
    )
    await expect(useCase.execute({ conversationId, deviceId: memberDeviceId }))
      .resolves.toMatchObject({ status: 'blocked', generationNumber: 2 })
    expect(mls.joinConversation).toHaveBeenCalledOnce()
    expect(acknowledgeWelcome).toHaveBeenCalledWith(conversationId, earlier.generationId)
    expect(begin).toHaveBeenNthCalledWith(2, conversationId, retryRequestId)
    expect(state.value).toMatchObject({ phase: 'ready', generationNumber: 1 })
  })

  it('retries server finalization from the durable checkpoint without mutating MLS twice', async () => {
    const server = new CoordinatorServer()
    const state = new MemoryState()
    const deviceCrypto = new FakeDeviceCrypto()
    const mls = new FakeMls()
    const useCase = new ReconcileConversationCrypto(
      server,
      state,
      deviceCrypto,
      mls,
      new FixedIds([requestId]),
    )

    await expect(useCase.execute({ conversationId, deviceId: coordinatorDeviceId }))
      .rejects.toThrow('network lost')
    expect(state.value?.phase).toBe('coordinator-checkpointed')
    expect(mls.stageInitialConversation).toHaveBeenCalledTimes(1)
    expect(mls.confirmPendingCommit).not.toHaveBeenCalled()
    expect(deviceCrypto.validateKeyPackage).toHaveBeenCalledTimes(1)

    await expect(useCase.execute({ conversationId, deviceId: coordinatorDeviceId }))
      .resolves.toMatchObject({ status: 'ready', epoch: 2 })
    expect(mls.stageInitialConversation).toHaveBeenCalledTimes(1)
    expect(mls.confirmPendingCommit).toHaveBeenCalledOnce()
    expect(mls.confirmPendingCommit).toHaveBeenCalledWith({ conversationId, epoch: 2 })
    expect(server.finalizeAttempts).toBe(2)
    expect(state.value?.phase).toBe('ready')
  })

  it('checkpoints a joined member before acknowledgement and never joins twice', async () => {
    const server = new MemberServer()
    const state = new MemoryState()
    const mls = new FakeMls()
    const useCase = new ReconcileConversationCrypto(
      server,
      state,
      new FakeDeviceCrypto(),
      mls,
      new FixedIds([requestId]),
    )

    await expect(useCase.execute({ conversationId, deviceId: memberDeviceId }))
      .rejects.toThrow('network lost')
    expect(state.value?.phase).toBe('joined')
    expect(mls.joinConversation).toHaveBeenCalledTimes(1)

    await expect(useCase.execute({ conversationId, deviceId: memberDeviceId }))
      .resolves.toMatchObject({ status: 'ready', epoch: 2 })
    expect(mls.joinConversation).toHaveBeenCalledTimes(1)
    expect(server.acknowledgeAttempts).toBe(2)
    expect(state.value?.phase).toBe('ready')
  })

  it('persists one bootstrap request id before asking the server', async () => {
    const state = new MemoryState()
    const pending = generation('pending', coordinatorDeviceId)
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(async () => null),
      listReadyAfter: vi.fn(async () => []),
      begin: vi.fn(async () => pending),
      finalize: vi.fn(async () => generation('ready', coordinatorDeviceId)),
      acknowledgeWelcome: vi.fn(async () => undefined),
    }
    const useCase = new ReconcileConversationCrypto(
      server,
      state,
      new FakeDeviceCrypto(),
      new FakeMls(),
      new FixedIds([requestId]),
    )

    await expect(useCase.execute({ conversationId, deviceId: coordinatorDeviceId }))
      .resolves.toMatchObject({ status: 'ready' })
    expect(server.begin).toHaveBeenCalledWith(conversationId, requestId)
    expect(state.saveCalls[0]).toMatchObject({
      bootstrapRequestId: requestId,
      phase: 'bootstrap-requested',
      generationId: null,
    })
  })

  it('uses a fresh operation after a terminal blocked bootstrap can be retried', async () => {
    const state = new MemoryState()
    const blocked: ConversationCryptoGeneration = {
      ...generation('pending', coordinatorDeviceId),
      status: 'blocked',
      blockReason: 'missing_identity',
    }
    const begin = vi.fn()
      .mockResolvedValueOnce(blocked)
      .mockResolvedValueOnce(generation('pending', coordinatorDeviceId))
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(async () => null),
      listReadyAfter: vi.fn(async () => []),
      begin,
      finalize: vi.fn(async () => generation('ready', coordinatorDeviceId)),
      acknowledgeWelcome: vi.fn(async () => undefined),
    }
    const useCase = new ReconcileConversationCrypto(
      server,
      state,
      new FakeDeviceCrypto(),
      new FakeMls(),
      new FixedIds([requestId, retryRequestId]),
    )

    await expect(useCase.execute({ conversationId, deviceId: coordinatorDeviceId }))
      .resolves.toMatchObject({ status: 'blocked', blockReason: 'missing_identity' })
    expect(state.value).toMatchObject({
      phase: 'bootstrap-requested',
      bootstrapRequestId: retryRequestId,
    })

    await expect(useCase.execute({ conversationId, deviceId: coordinatorDeviceId }))
      .resolves.toMatchObject({ status: 'ready' })
    expect(begin).toHaveBeenNthCalledWith(1, conversationId, requestId)
    expect(begin).toHaveBeenNthCalledWith(2, conversationId, retryRequestId)
  })

  it('creates one incremental Commit and routes Welcome only to a new device', async () => {
    const state = new MemoryState()
    state.value = readyLocalState(coordinatorDeviceId)
    const pending = incrementalGeneration('pending')
    const finalize = vi.fn(async () => incrementalGeneration('ready'))
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(),
      listReadyAfter: vi.fn(async () => []),
      begin: vi.fn(async () => pending),
      finalize,
      acknowledgeWelcome: vi.fn(),
    }
    const mls = new FakeMls()
    const useCase = new ReconcileConversationCrypto(
      server,
      state,
      new FakeDeviceCrypto(),
      mls,
      new FixedIds([requestId]),
    )

    await expect(useCase.execute({ conversationId, deviceId: coordinatorDeviceId }))
      .resolves.toMatchObject({ status: 'ready', generationNumber: 2, epoch: 3 })
    expect(mls.stageConversationUpdate).toHaveBeenCalledWith({
      conversationId,
      desiredDeviceIds: [coordinatorDeviceId, memberDeviceId, newDeviceId],
      keyPackages: [new Uint8Array([12])],
    })
    expect(mls.stageInitialConversation).not.toHaveBeenCalled()
    expect(mls.confirmPendingCommit).toHaveBeenCalledWith({ conversationId, epoch: 3 })
    expect(finalize).toHaveBeenCalledWith(expect.objectContaining({
      welcomes: [{ targetDeviceId: newDeviceId, welcome: new Uint8Array([10]) }],
    }))
    expect(state.value?.phase).toBe('ready')
  })

  it('updates from the latest ready MLS state across an intermediate blocked generation', async () => {
    const state = new MemoryState()
    state.value = readyLocalState(coordinatorDeviceId)
    const pending = { ...incrementalGeneration('pending'), generationNumber: 3 }
    const ready = { ...incrementalGeneration('ready'), generationNumber: 3 }
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(),
      listReadyAfter: vi.fn(async () => []),
      begin: vi.fn(async () => pending),
      finalize: vi.fn(async () => ready),
      acknowledgeWelcome: vi.fn(),
    }
    const mls = new FakeMls()
    const useCase = new ReconcileConversationCrypto(
      server,
      state,
      new FakeDeviceCrypto(),
      mls,
      new FixedIds([requestId]),
    )

    await expect(useCase.execute({ conversationId, deviceId: coordinatorDeviceId }))
      .resolves.toMatchObject({ status: 'ready', generationNumber: 3 })
    expect(mls.stageConversationUpdate).toHaveBeenCalledOnce()
    expect(mls.stageInitialConversation).not.toHaveBeenCalled()
  })

  it('applies a ready membership Commit to an existing device without a Welcome', async () => {
    const state = new MemoryState()
    state.value = readyLocalState(memberDeviceId)
    const ready = incrementalGeneration('ready')
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(),
      listReadyAfter: vi.fn(async () => [ready]),
      begin: vi.fn(async () => ready),
      finalize: vi.fn(),
      acknowledgeWelcome: vi.fn(),
    }
    const mls = new FakeMls()
    const useCase = new ReconcileConversationCrypto(
      server,
      state,
      new FakeDeviceCrypto(),
      mls,
      new FixedIds([requestId]),
    )
    const beforeEpochAdvance = vi.fn(async () => undefined)

    await expect(useCase.execute(
      { conversationId, deviceId: memberDeviceId },
      { beforeEpochAdvance },
    ))
      .resolves.toMatchObject({ status: 'ready', generationNumber: 2, epoch: 3 })
    expect(beforeEpochAdvance).toHaveBeenCalledOnce()
    expect(beforeEpochAdvance).toHaveBeenCalledWith(conversationId)
    expect(mls.applyCommit).toHaveBeenCalledWith({
      conversationId,
      commit: new Uint8Array([9]),
      desiredDeviceIds: [coordinatorDeviceId, memberDeviceId, newDeviceId],
    })
    expect(mls.joinConversation).not.toHaveBeenCalled()
    expect(state.saveCalls.map(item => item.phase)).toEqual(['commit-applied', 'ready'])
  })

  it('drains retained history before every one of more than 100 missed generations', async () => {
    const state = new MemoryState()
    state.value = readyLocalState(memberDeviceId)
    const updates = Array.from(
      { length: 101 },
      (_, index) => readyIncrementalGeneration(index + 2),
    )
    const current = updates.at(-1)!
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(),
      begin: vi.fn(async () => current),
      listReadyAfter: vi.fn(async (_conversation, after) => (
        updates.filter(item => item.generationNumber > after).slice(0, 100)
      )),
      finalize: vi.fn(),
      acknowledgeWelcome: vi.fn(),
    }
    const mls = new FakeMls()
    mls.applyCommit.mockImplementation(async () => ({
      epoch: mls.applyCommit.mock.calls.length + 2,
      revision: mls.applyCommit.mock.calls.length + 2,
    }))
    const drainAtAppliedCount: number[] = []
    const useCase = new ReconcileConversationCrypto(
      server,
      state,
      new FakeDeviceCrypto(),
      mls,
      new FixedIds([requestId]),
    )

    await expect(useCase.execute(
      { conversationId, deviceId: memberDeviceId },
      {
        beforeEpochAdvance: async () => {
          drainAtAppliedCount.push(mls.applyCommit.mock.calls.length)
        },
      },
    )).resolves.toMatchObject({
      status: 'ready',
      generationNumber: 102,
      epoch: 103,
    })

    expect(mls.applyCommit).toHaveBeenCalledTimes(101)
    expect(drainAtAppliedCount).toEqual(Array.from({ length: 101 }, (_, index) => index))
    expect(state.value).toMatchObject({ phase: 'ready', generationNumber: 102, epoch: 103 })
  })

  it('rebuilds a lost control checkpoint from the exact sealed MLS epoch and roster', async () => {
    const state = new MemoryState()
    const first = generation('ready', coordinatorDeviceId)
    const second = incrementalGeneration('ready')
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(async () => second),
      begin: vi.fn(async () => second),
      listReadyAfter: vi.fn(async (_conversation, after) => (
        after < 1 ? [first, second] : after < 2 ? [second] : []
      )),
      finalize: vi.fn(),
      acknowledgeWelcome: vi.fn(),
    }
    const mls = new FakeMls()
    mls.inspectConversation.mockResolvedValue({
      epoch: 2,
      deviceIds: [memberDeviceId, coordinatorDeviceId],
      revision: 17,
    })
    const useCase = new ReconcileConversationCrypto(
      server,
      state,
      new FakeDeviceCrypto(),
      mls,
      new FixedIds([requestId]),
    )

    await expect(useCase.execute({ conversationId, deviceId: memberDeviceId }))
      .resolves.toMatchObject({ status: 'ready', generationNumber: 2, epoch: 3 })
    expect(mls.inspectConversation).toHaveBeenCalledWith({ conversationId })
    expect(mls.applyCommit).toHaveBeenCalledOnce()
    expect(state.saveCalls.map(item => `${item.phase}:${item.generationNumber}`)).toEqual([
      'bootstrap-requested:null',
      'ready:1',
      'commit-applied:2',
      'ready:2',
    ])
  })

  it('fails closed when neither a local group nor a targeted Welcome can restore the device', async () => {
    const state = new MemoryState()
    const current = generation('ready', coordinatorDeviceId)
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(async () => current),
      begin: vi.fn(async () => current),
      listReadyAfter: vi.fn(async () => [current]),
      finalize: vi.fn(),
      acknowledgeWelcome: vi.fn(),
    }
    const useCase = new ReconcileConversationCrypto(
      server,
      state,
      new FakeDeviceCrypto(),
      new FakeMls(),
      new FixedIds([requestId]),
    )

    await expect(useCase.execute({ conversationId, deviceId: memberDeviceId }))
      .rejects.toMatchObject({ code: 'local-state-lost' })
    expect(state.value).toMatchObject({ phase: 'bootstrap-requested', generationNumber: null })
  })

  it('does not trust a sealed group whose public roster mismatches every server generation', async () => {
    const state = new MemoryState()
    const current = generation('ready', coordinatorDeviceId)
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(async () => current),
      begin: vi.fn(async () => current),
      listReadyAfter: vi.fn(async () => [current]),
      finalize: vi.fn(),
      acknowledgeWelcome: vi.fn(),
    }
    const mls = new FakeMls()
    mls.inspectConversation.mockResolvedValue({
      epoch: 2,
      deviceIds: [coordinatorDeviceId, newDeviceId],
      revision: 9,
    })
    const useCase = new ReconcileConversationCrypto(
      server,
      state,
      new FakeDeviceCrypto(),
      mls,
      new FixedIds([requestId]),
    )

    await expect(useCase.execute({ conversationId, deviceId: memberDeviceId }))
      .rejects.toMatchObject({ code: 'local-state-lost' })
    expect(mls.applyCommit).not.toHaveBeenCalled()
    expect(state.value).toMatchObject({ phase: 'bootstrap-requested', generationNumber: null })
  })

  it('applies the next ready Commit even when blocked generations created a number gap', async () => {
    const state = new MemoryState()
    state.value = readyLocalState(memberDeviceId)
    const ready = { ...incrementalGeneration('ready'), generationNumber: 3 }
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(),
      listReadyAfter: vi.fn(async () => [ready]),
      begin: vi.fn(async () => ready),
      finalize: vi.fn(),
      acknowledgeWelcome: vi.fn(),
    }
    const mls = new FakeMls()
    const useCase = new ReconcileConversationCrypto(
      server,
      state,
      new FakeDeviceCrypto(),
      mls,
      new FixedIds([requestId]),
    )

    await expect(useCase.execute({ conversationId, deviceId: memberDeviceId }))
      .resolves.toMatchObject({ status: 'ready', generationNumber: 3 })
    expect(mls.applyCommit).toHaveBeenCalledOnce()
    expect(mls.joinConversation).not.toHaveBeenCalled()
  })

  it('applies ordered missed commits and safely rejoins after a removal gap', async () => {
    const state = new MemoryState()
    state.value = readyLocalState(memberDeviceId)
    const second = incrementalGeneration('ready')
    const fourth = readdedGeneration()
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(async () => fourth),
      begin: vi.fn(async () => fourth),
      listReadyAfter: vi.fn(async (_conversation, after) => (
        after < 2 ? [second, fourth] : after < 4 ? [fourth] : []
      )),
      finalize: vi.fn(),
      acknowledgeWelcome: vi.fn(async () => undefined),
    }
    const mls = new FakeMls()
    const useCase = new ReconcileConversationCrypto(
      server,
      state,
      new FakeDeviceCrypto(),
      mls,
      new FixedIds([requestId]),
    )

    await expect(useCase.execute({ conversationId, deviceId: memberDeviceId }))
      .resolves.toMatchObject({ status: 'ready', generationNumber: 4, epoch: 5 })
    expect(mls.applyCommit).toHaveBeenCalledOnce()
    expect(mls.rejoinConversation).toHaveBeenCalledWith({
      conversationId,
      welcome: new Uint8Array([42]),
      ratchetTree: new Uint8Array([43]),
    })
    expect(mls.joinConversation).not.toHaveBeenCalled()
    expect(server.acknowledgeWelcome).toHaveBeenCalledWith(conversationId, fourthGenerationId)
    expect(state.value).toMatchObject({ phase: 'ready', generationNumber: 4, epoch: 5 })
  })

  it('skips generations before this device enrollment and joins its first Welcome', async () => {
    const state = new MemoryState()
    const initial = generation('ready', coordinatorDeviceId)
    const beforeEnrollment: ConversationCryptoGeneration = {
      ...initial,
      requiredDevices: [initial.requiredDevices[0]!],
    }
    const enrolled = readdedGeneration()
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(async () => enrolled),
      begin: vi.fn(async () => enrolled),
      listReadyAfter: vi.fn(async () => [beforeEnrollment, enrolled]),
      finalize: vi.fn(),
      acknowledgeWelcome: vi.fn(async () => undefined),
    }
    const mls = new FakeMls()
    mls.joinConversation.mockResolvedValue({ epoch: 5, revision: 5 })
    const useCase = new ReconcileConversationCrypto(
      server,
      state,
      new FakeDeviceCrypto(),
      mls,
      new FixedIds([requestId]),
    )

    await expect(useCase.execute({ conversationId, deviceId: memberDeviceId }))
      .resolves.toMatchObject({ status: 'ready', generationNumber: 4, epoch: 5 })
    expect(mls.applyCommit).not.toHaveBeenCalled()
    expect(mls.joinConversation).toHaveBeenCalledWith({
      conversationId,
      welcome: new Uint8Array([42]),
      ratchetTree: new Uint8Array([43]),
    })
    expect(server.acknowledgeWelcome).toHaveBeenCalledWith(conversationId, fourthGenerationId)
  })
})

describe('staged coordinator Commit', () => {
  it('stages, finalizes and only then merges, draining after the server accepted it', async () => {
    const state = new MemoryState()
    state.value = readyLocalState(coordinatorDeviceId)
    const finalize = vi.fn(async () => incrementalGeneration('ready'))
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(),
      listReadyAfter: vi.fn(async () => []),
      begin: vi.fn(async () => incrementalGeneration('pending')),
      finalize,
      acknowledgeWelcome: vi.fn(),
    }
    const mls = new FakeMls()
    const beforeEpochAdvance = vi.fn(async () => undefined)
    const useCase = new ReconcileConversationCrypto(
      server, state, new FakeDeviceCrypto(), mls, new FixedIds([requestId]),
    )

    await expect(useCase.execute(
      { conversationId, deviceId: coordinatorDeviceId },
      { beforeEpochAdvance },
    )).resolves.toMatchObject({ status: 'ready', generationNumber: 2, epoch: 3 })

    const order = (fn: { mock: { invocationCallOrder: number[] } }) => fn.mock.invocationCallOrder[0]!
    expect(order(mls.discardPendingCommit)).toBeLessThan(order(mls.stageConversationUpdate))
    expect(order(mls.stageConversationUpdate)).toBeLessThan(order(finalize))
    expect(order(finalize)).toBeLessThan(order(beforeEpochAdvance))
    expect(order(beforeEpochAdvance)).toBeLessThan(order(mls.confirmPendingCommit))
    expect(mls.confirmPendingCommit).toHaveBeenCalledWith({ conversationId, epoch: 3 })
    expect(state.saveCalls[0]).toMatchObject({
      phase: 'coordinator-update-checkpointed',
      generationNumber: 2,
      baseGenerationId: generationId,
      baseGenerationNumber: 1,
      baseEpoch: 2,
    })
    expect(state.value).toMatchObject({ phase: 'ready', generationNumber: 2, epoch: 3 })
    expect(state.value).not.toHaveProperty('baseGenerationId')
  })

  it('discards a superseded staged Commit and applies the accepted competitor Commit', async () => {
    const state = new MemoryState()
    state.value = readyLocalState(coordinatorDeviceId)
    const competitor = competitorGeneration()
    let superseded = false
    const begin = vi.fn(async () => (
      superseded ? competitor : incrementalGeneration('pending')
    ))
    const finalize = vi.fn(async (): Promise<ConversationCryptoGeneration> => {
      superseded = true
      throw new ApplicationError(404, 'http', 'request failed: 404')
    })
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(),
      listReadyAfter: vi.fn(async (_conversation, after) => (
        superseded ? [competitor].filter(item => item.generationNumber > after) : []
      )),
      begin,
      finalize,
      acknowledgeWelcome: vi.fn(),
    }
    const mls = new FakeMls()
    mls.discardPendingCommit
      .mockResolvedValueOnce({ discarded: true, epoch: 2, revision: 3 })
      .mockResolvedValueOnce({ discarded: true, epoch: 2, revision: 5 })
    const beforeEpochAdvance = vi.fn(async () => undefined)
    const onLocalStateReset = vi.fn()
    const useCase = new ReconcileConversationCrypto(
      server, state, new FakeDeviceCrypto(), mls, new FixedIds([requestId]),
    )

    await expect(useCase.execute(
      { conversationId, deviceId: coordinatorDeviceId },
      { beforeEpochAdvance, onLocalStateReset },
    )).resolves.toMatchObject({
      status: 'ready',
      generationId: thirdGenerationId,
      generationNumber: 3,
      epoch: 3,
    })
    expect(begin).toHaveBeenNthCalledWith(2, conversationId, requestId)
    expect(mls.stageConversationUpdate).toHaveBeenCalledOnce()
    expect(mls.discardPendingCommit).toHaveBeenCalledTimes(2)
    expect(mls.confirmPendingCommit).not.toHaveBeenCalled()
    expect(onLocalStateReset).toHaveBeenCalledWith(conversationId)
    expect(mls.applyCommit).toHaveBeenCalledWith({
      conversationId,
      commit: new Uint8Array([77]),
      desiredDeviceIds: [coordinatorDeviceId, memberDeviceId, newDeviceId],
    })
    // Nothing is drained for the rejected Commit; only before the real advance.
    expect(beforeEpochAdvance).toHaveBeenCalledOnce()
    expect(state.saveCalls.map(item => `${item.phase}:${item.generationNumber}`)).toEqual([
      'coordinator-update-checkpointed:2',
      'ready:1',
      'commit-applied:3',
      'ready:3',
    ])
  })

  it('keeps the checkpoint for a later retry when finalize fails on the network', async () => {
    const state = new MemoryState()
    state.value = readyLocalState(coordinatorDeviceId)
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(),
      listReadyAfter: vi.fn(async () => []),
      begin: vi.fn(async () => incrementalGeneration('pending')),
      finalize: vi.fn(async (): Promise<ConversationCryptoGeneration> => {
        throw new ApplicationError(null, 'network', 'network unavailable')
      }),
      acknowledgeWelcome: vi.fn(),
    }
    const mls = new FakeMls()
    const useCase = new ReconcileConversationCrypto(
      server, state, new FakeDeviceCrypto(), mls, new FixedIds([requestId]),
    )

    await expect(useCase.execute({ conversationId, deviceId: coordinatorDeviceId }))
      .rejects.toMatchObject({ kind: 'network' })
    expect(server.begin).toHaveBeenCalledOnce()
    expect(mls.confirmPendingCommit).not.toHaveBeenCalled()
    expect(mls.discardPendingCommit).toHaveBeenCalledOnce()
    expect(state.value).toMatchObject({ phase: 'coordinator-update-checkpointed', baseEpoch: 2 })
  })

  it('resumes a crash before finalize by finalizing the checkpointed bytes', async () => {
    const state = new MemoryState()
    state.value = stagedCheckpoint()
    const finalize = vi.fn(async () => incrementalGeneration('ready'))
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(),
      listReadyAfter: vi.fn(async () => []),
      begin: vi.fn(async () => incrementalGeneration('pending')),
      finalize,
      acknowledgeWelcome: vi.fn(),
    }
    const mls = new FakeMls()
    const beforeEpochAdvance = vi.fn(async () => undefined)
    const useCase = new ReconcileConversationCrypto(
      server, state, new FakeDeviceCrypto(), mls, new FixedIds([]),
    )

    await expect(useCase.execute(
      { conversationId, deviceId: coordinatorDeviceId },
      { beforeEpochAdvance },
    )).resolves.toMatchObject({ status: 'ready', generationNumber: 2, epoch: 3 })
    expect(server.begin).toHaveBeenCalledWith(conversationId, requestId)
    expect(finalize).toHaveBeenCalledWith(expect.objectContaining({
      generationId: secondGenerationId,
      epoch: 3,
      commit: new Uint8Array([9]),
      welcomes: [{ targetDeviceId: newDeviceId, welcome: new Uint8Array([10]) }],
    }))
    expect(mls.stageConversationUpdate).not.toHaveBeenCalled()
    expect(mls.discardPendingCommit).not.toHaveBeenCalled()
    expect(mls.confirmPendingCommit).toHaveBeenCalledWith({ conversationId, epoch: 3 })
    expect(beforeEpochAdvance).toHaveBeenCalledOnce()
    expect(state.value).toMatchObject({ phase: 'ready', generationNumber: 2, epoch: 3 })
  })

  it('confirms a checkpoint whose generation the server already finalized', async () => {
    const state = new MemoryState()
    state.value = stagedCheckpoint()
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(),
      listReadyAfter: vi.fn(async () => []),
      begin: vi.fn(async () => incrementalGeneration('ready')),
      finalize: vi.fn(),
      acknowledgeWelcome: vi.fn(),
    }
    const mls = new FakeMls()
    const useCase = new ReconcileConversationCrypto(
      server, state, new FakeDeviceCrypto(), mls, new FixedIds([]),
    )

    await expect(useCase.execute({ conversationId, deviceId: coordinatorDeviceId }))
      .resolves.toMatchObject({ status: 'ready', generationNumber: 2, epoch: 3 })
    expect(server.finalize).not.toHaveBeenCalled()
    expect(mls.confirmPendingCommit).toHaveBeenCalledOnce()
    expect(mls.discardPendingCommit).not.toHaveBeenCalled()
    expect(state.value).toMatchObject({ phase: 'ready', generationNumber: 2 })
  })

  it('discards a crashed checkpoint whose generation was superseded and never finalized', async () => {
    const state = new MemoryState()
    state.value = stagedCheckpoint()
    const competitor = competitorGeneration()
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(),
      listReadyAfter: vi.fn(async (_conversation, after) => (
        [competitor].filter(item => item.generationNumber > after)
      )),
      begin: vi.fn(async () => competitor),
      finalize: vi.fn(),
      acknowledgeWelcome: vi.fn(),
    }
    const mls = new FakeMls()
    mls.discardPendingCommit.mockResolvedValue({ discarded: true, epoch: 2, revision: 6 })
    const useCase = new ReconcileConversationCrypto(
      server, state, new FakeDeviceCrypto(), mls, new FixedIds([]),
    )

    await expect(useCase.execute({ conversationId, deviceId: coordinatorDeviceId }))
      .resolves.toMatchObject({ status: 'ready', generationNumber: 3, epoch: 3 })
    expect(server.finalize).not.toHaveBeenCalled()
    expect(mls.discardPendingCommit).toHaveBeenCalledOnce()
    expect(mls.confirmPendingCommit).not.toHaveBeenCalled()
    expect(mls.applyCommit).toHaveBeenCalledWith(expect.objectContaining({
      commit: new Uint8Array([77]),
    }))
  })

  it('merges a finalized checkpoint before applying the generation that superseded it', async () => {
    const state = new MemoryState()
    state.value = stagedCheckpoint()
    const ours = incrementalGeneration('ready')
    const next: ConversationCryptoGeneration = {
      ...competitorGeneration(),
      epoch: 4,
      commit: new Uint8Array([88]),
    }
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(),
      listReadyAfter: vi.fn(async (_conversation, after) => (
        [ours, next].filter(item => item.generationNumber > after)
      )),
      begin: vi.fn(async () => next),
      finalize: vi.fn(),
      acknowledgeWelcome: vi.fn(),
    }
    const mls = new FakeMls()
    mls.applyCommit.mockResolvedValue({ epoch: 4, revision: 7 })
    const beforeEpochAdvance = vi.fn(async () => undefined)
    const useCase = new ReconcileConversationCrypto(
      server, state, new FakeDeviceCrypto(), mls, new FixedIds([]),
    )

    await expect(useCase.execute(
      { conversationId, deviceId: coordinatorDeviceId },
      { beforeEpochAdvance },
    )).resolves.toMatchObject({ status: 'ready', generationNumber: 3, epoch: 4 })
    expect(mls.discardPendingCommit).not.toHaveBeenCalled()
    expect(mls.confirmPendingCommit).toHaveBeenCalledWith({ conversationId, epoch: 3 })
    expect(mls.confirmPendingCommit.mock.invocationCallOrder[0]!)
      .toBeLessThan(mls.applyCommit.mock.invocationCallOrder[0]!)
    expect(mls.applyCommit).toHaveBeenCalledWith(expect.objectContaining({
      commit: new Uint8Array([88]),
    }))
    expect(beforeEpochAdvance).toHaveBeenCalledTimes(2)
    expect(state.saveCalls.map(item => `${item.phase}:${item.generationNumber}`)).toEqual([
      'ready:2',
      'commit-applied:3',
      'ready:3',
    ])
  })

  it('reports a legacy merged checkpoint that the server superseded as lost local state', async () => {
    const state = new MemoryState()
    const {
      baseGenerationId: _baseGenerationId,
      baseGenerationNumber: _baseGenerationNumber,
      baseEpoch: _baseEpoch,
      ...legacy
    } = stagedCheckpoint()
    state.value = legacy
    const competitor = competitorGeneration()
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(),
      listReadyAfter: vi.fn(async (_conversation, after) => (
        [competitor].filter(item => item.generationNumber > after)
      )),
      begin: vi.fn(async () => competitor),
      finalize: vi.fn(),
      acknowledgeWelcome: vi.fn(),
    }
    const mls = new FakeMls()
    mls.inspectConversation.mockResolvedValue({
      epoch: 3,
      deviceIds: [coordinatorDeviceId, memberDeviceId, newDeviceId],
      revision: 9,
    })
    const useCase = new ReconcileConversationCrypto(
      server, state, new FakeDeviceCrypto(), mls, new FixedIds([]),
    )

    await expect(useCase.execute({ conversationId, deviceId: coordinatorDeviceId }))
      .rejects.toMatchObject({ code: 'local-state-lost' })
    expect(mls.applyCommit).not.toHaveBeenCalled()
    expect(mls.discardPendingCommit).not.toHaveBeenCalled()
    expect(mls.confirmPendingCommit).not.toHaveBeenCalled()
    expect(state.value).toBe(legacy)
  })

  it('drops a superseded staged initial group and joins the accepted Welcome', async () => {
    const state = new MemoryState()
    state.value = {
      ...readyLocalState(coordinatorDeviceId),
      bootstrapRequestId: retryRequestId,
      phase: 'coordinator-checkpointed',
      commit: new Uint8Array([1]),
      ratchetTree: new Uint8Array([3]),
      welcome: new Uint8Array([2]),
      targetDeviceIds: [memberDeviceId],
      baseGenerationId: null,
      baseGenerationNumber: null,
      baseEpoch: null,
    }
    const accepted: ConversationCryptoGeneration = {
      ...generation('ready', memberDeviceId, coordinatorDeviceId),
      generationId: secondGenerationId,
      generationNumber: 2,
    }
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(),
      listReadyAfter: vi.fn(async (_conversation, after) => (
        [accepted].filter(item => item.generationNumber > after)
      )),
      begin: vi.fn(async () => accepted),
      finalize: vi.fn(),
      acknowledgeWelcome: vi.fn(async () => undefined),
    }
    const mls = new FakeMls()
    const useCase = new ReconcileConversationCrypto(
      server, state, new FakeDeviceCrypto(), mls, new FixedIds([requestId]),
    )

    await expect(useCase.execute({ conversationId, deviceId: coordinatorDeviceId }))
      .resolves.toMatchObject({ status: 'ready', generationNumber: 2, epoch: 2 })
    expect(server.begin).toHaveBeenCalledWith(conversationId, retryRequestId)
    expect(mls.discardPendingCommit).toHaveBeenCalledOnce()
    expect(mls.confirmPendingCommit).not.toHaveBeenCalled()
    expect(mls.joinConversation).toHaveBeenCalledWith({
      conversationId,
      welcome: new Uint8Array([2]),
      ratchetTree: new Uint8Array([3]),
    })
    expect(state.saveCalls[0]).toMatchObject({
      phase: 'bootstrap-requested',
      bootstrapRequestId: requestId,
      generationId: null,
    })
    expect(state.value).toMatchObject({ phase: 'ready', generationNumber: 2 })
  })

  it('fails closed when the discarded group is not at the checkpoint base epoch', async () => {
    const state = new MemoryState()
    state.value = stagedCheckpoint()
    const competitor = competitorGeneration()
    const server: ConversationCryptoGateway = {
      getCurrent: vi.fn(),
      listReadyAfter: vi.fn(async () => [competitor]),
      begin: vi.fn(async () => competitor),
      finalize: vi.fn(),
      acknowledgeWelcome: vi.fn(),
    }
    const mls = new FakeMls()
    mls.discardPendingCommit.mockResolvedValue({ discarded: true, epoch: 3, revision: 6 })
    const useCase = new ReconcileConversationCrypto(
      server, state, new FakeDeviceCrypto(), mls, new FixedIds([]),
    )

    await expect(useCase.execute({ conversationId, deviceId: coordinatorDeviceId }))
      .rejects.toMatchObject({ code: 'local-state-lost' })
    expect(mls.applyCommit).not.toHaveBeenCalled()
  })
})

function stagedCheckpoint(): ConversationCryptoLocalState {
  return {
    ownerDeviceId: coordinatorDeviceId,
    conversationId,
    bootstrapRequestId: requestId,
    generationId: secondGenerationId,
    generationNumber: 2,
    phase: 'coordinator-update-checkpointed',
    epoch: 3,
    commit: new Uint8Array([9]),
    ratchetTree: new Uint8Array([11]),
    welcome: new Uint8Array([10]),
    targetDeviceIds: [newDeviceId],
    baseGenerationId: generationId,
    baseGenerationNumber: 1,
    baseEpoch: 2,
    updatedAt: '2026-08-11T12:02:00Z',
  }
}

function competitorGeneration(): ConversationCryptoGeneration {
  return {
    ...incrementalGeneration('ready'),
    generationId: thirdGenerationId,
    generationNumber: 3,
    coordinatorDeviceId: memberDeviceId,
    epoch: 3,
    commit: new Uint8Array([77]),
  }
}

function readyLocalState(ownerDeviceId: string): ConversationCryptoLocalState {
  return {
    ownerDeviceId,
    conversationId,
    bootstrapRequestId: 'ee4a35f8-23dc-45fa-933b-25ce50b7cf16',
    generationId,
    generationNumber: 1,
    phase: 'ready',
    epoch: 2,
    commit: null,
    ratchetTree: null,
    welcome: null,
    targetDeviceIds: [],
    updatedAt: '2026-08-11T12:01:00Z',
  }
}

function incrementalGeneration(status: 'pending' | 'ready'): ConversationCryptoGeneration {
  const base = generation(status, coordinatorDeviceId)
  return {
    ...base,
    generationId: secondGenerationId,
    generationNumber: 2,
    epoch: status === 'ready' ? 3 : null,
    commit: status === 'ready' ? new Uint8Array([9]) : null,
    ratchetTree: status === 'ready' ? new Uint8Array([11]) : null,
    requiredDevices: [
      base.requiredDevices[0]!,
      { ...base.requiredDevices[1]!, keyPackageRef: null, keyPackage: null },
      {
        userId: memberUserId,
        deviceId: newDeviceId,
        isCoordinator: false,
        fingerprint: '12'.repeat(32),
        credentialIdentity: new Uint8Array(33),
        signaturePublicKey: new Uint8Array(32),
        keyPackageRef: '34'.repeat(32),
        keyPackage: new Uint8Array([12]),
      },
    ],
  }
}

function readyIncrementalGeneration(generationNumber: number): ConversationCryptoGeneration {
  return {
    ...incrementalGeneration('ready'),
    generationId: `generation-${generationNumber}`,
    generationNumber,
    epoch: generationNumber + 1,
    commit: new Uint8Array([generationNumber % 256]),
  }
}

function readdedGeneration(): ConversationCryptoGeneration {
  const base = generation('ready', coordinatorDeviceId, memberDeviceId)
  return {
    ...base,
    generationId: fourthGenerationId,
    generationNumber: 4,
    epoch: 5,
    commit: new Uint8Array([41]),
    ratchetTree: new Uint8Array([43]),
    welcome: {
      targetDeviceId: memberDeviceId,
      welcome: new Uint8Array([42]),
      createdAt: '2026-08-11T12:04:00Z',
      expiresAt: '2026-08-12T12:04:00Z',
      acknowledgedAt: null,
    },
  }
}

function generation(
  status: 'pending' | 'ready',
  coordinator: string,
  welcomeFor: string | null = null,
): ConversationCryptoGeneration {
  return {
    generationId,
    conversationId,
    generationNumber: 1,
    protocolVersion: 2,
    status,
    blockReason: null,
    coordinatorDeviceId: coordinator,
    epoch: status === 'ready' ? 2 : null,
    commit: status === 'ready' ? new Uint8Array([1]) : null,
    ratchetTree: status === 'ready' ? new Uint8Array([3]) : null,
    createdAt: '2026-08-11T12:00:00Z',
    updatedAt: '2026-08-11T12:01:00Z',
    readyAt: status === 'ready' ? '2026-08-11T12:01:00Z' : null,
    requiredDevices: [
      {
        userId: coordinatorUserId,
        deviceId: coordinatorDeviceId,
        isCoordinator: true,
        fingerprint: 'ab'.repeat(32),
        credentialIdentity: new Uint8Array(33),
        signaturePublicKey: new Uint8Array(32),
        keyPackageRef: null,
        keyPackage: null,
      },
      {
        userId: memberUserId,
        deviceId: memberDeviceId,
        isCoordinator: false,
        fingerprint: 'cd'.repeat(32),
        credentialIdentity: new Uint8Array(33),
        signaturePublicKey: new Uint8Array(32),
        keyPackageRef: 'ef'.repeat(32),
        keyPackage: new Uint8Array([7, 8]),
      },
    ],
    welcome: welcomeFor === null ? null : {
      targetDeviceId: welcomeFor,
      welcome: new Uint8Array([2]),
      createdAt: '2026-08-11T12:01:00Z',
      expiresAt: '2026-08-12T12:01:00Z',
      acknowledgedAt: null,
    },
  }
}
