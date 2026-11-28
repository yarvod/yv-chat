import { describe, expect, it, vi } from 'vitest'

import {
  loadOpenMlsModule,
  type OpenMlsModule,
} from '../app/infrastructure/crypto/openmls-module'

function moduleFixture(initialize: () => Promise<unknown>): OpenMlsModule {
  const Bootstrap = Object.assign(
    function BootstrapFixture() { return undefined },
    { restoreSealedState(): Promise<never> {
      return Promise.reject(new Error('not used'))
    } },
  )
  Object.assign(Bootstrap.prototype, {
    initialKeyPackageRef: vi.fn(),
    createConversation: vi.fn(),
    inspectConversation: vi.fn(),
    generateKeyPackages: vi.fn(),
    addMembersAndMerge: vi.fn(),
    updateMembersAndMerge: vi.fn(),
    stageInitialMembers: vi.fn(),
    stageMembersUpdate: vi.fn(),
    confirmPendingCommit: vi.fn(),
    discardPendingCommit: vi.fn(),
    applyCommitAndMerge: vi.fn(),
    joinConversation: vi.fn(),
    rejoinConversation: vi.fn(),
    protectApplicationMessage: vi.fn(),
    unprotectApplicationMessage: vi.fn(),
    signCallBinding: vi.fn(),
    verifyCallBinding: vi.fn(),
    callVerificationCode: vi.fn(),
  })
  return {
    default: initialize,
    DeviceBootstrap: Bootstrap as unknown as OpenMlsModule['DeviceBootstrap'],
    validatePublicKeyPackage: vi.fn(),
  }
}

describe('versioned OpenMLS module loader', () => {
  it('separates import, binding shape and WASM initialization failures', async () => {
    await expect(loadOpenMlsModule(async () => {
      throw new Error('private import error')
    })).rejects.toMatchObject({ code: 'runtime-import-failed' })

    await expect(loadOpenMlsModule(async () => ({ default: vi.fn() })))
      .rejects.toMatchObject({ code: 'runtime-invalid-module' })

    await expect(loadOpenMlsModule(async () => moduleFixture(async () => {
      throw new Error('private init error')
    }))).rejects.toMatchObject({ code: 'runtime-init-failed' })
  })

  it('rejects an earlier binding that can only merge Commits before finalization', async () => {
    const earlier = moduleFixture(vi.fn(async () => undefined))
    const prototype = earlier.DeviceBootstrap.prototype as unknown as Record<string, unknown>
    delete prototype.stageInitialMembers
    delete prototype.stageMembersUpdate
    delete prototype.confirmPendingCommit
    delete prototype.discardPendingCommit
    await expect(loadOpenMlsModule(async () => earlier))
      .rejects.toMatchObject({ code: 'runtime-invalid-module' })
  })

  it('returns only a fully initialized expected binding', async () => {
    const initialize = vi.fn(async () => undefined)
    const expected = moduleFixture(initialize)
    await expect(loadOpenMlsModule(async () => expected)).resolves.toBe(expected)
    expect(initialize).toHaveBeenCalledOnce()
  })
})
