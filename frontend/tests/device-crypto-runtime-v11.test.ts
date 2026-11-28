// @vitest-environment node

import { webcrypto } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

import { IDBFactory } from 'fake-indexeddb'
import { beforeAll, describe, expect, it } from 'vitest'

import { DeviceCryptoRuntime } from '../app/infrastructure/crypto/device-crypto-runtime'
import type { OpenMlsModule } from '../app/infrastructure/crypto/openmls-module'
import { IndexedDbCryptoVault } from '../app/infrastructure/storage/indexeddb-crypto-vault'
import initOpenMlsV10, {
  DeviceBootstrap as DeviceBootstrapV10,
  validatePublicKeyPackage as validatePublicKeyPackageV10,
} from '../public/crypto/v10/yv_chat_openmls_provider.js'

// The v11 binding is produced by `make crypto-package`. Until it is packaged
// these release-WASM checks are skipped instead of breaking the whole suite.
const V11_MODULE = new URL('../public/crypto/v11/yv_chat_openmls_provider.js', import.meta.url)
const V11_WASM = new URL('../public/crypto/v11/yv_chat_openmls_provider_bg.wasm', import.meta.url)
const v11ModulePresent = existsSync(fileURLToPath(V11_MODULE))
const v11WasmPresent = existsSync(fileURLToPath(V11_WASM))
if (v11ModulePresent !== v11WasmPresent) {
  // A half-packaged binding must fail loudly instead of skipping these checks.
  throw new Error('public/crypto/v11 is partially packaged')
}
const v11Packaged = v11ModulePresent && v11WasmPresent

const aliceUser = '1b0a32e8-144f-4f60-bcb6-112f71bd5316'
const aliceDevice = '50d6b08a-84ae-4bd7-829a-f40f38e9a2c1'
const bobUser = 'abfef0af-10d0-4655-b4c7-84b3b418e4b7'
const bobDevice = 'd44483ee-2c69-4eef-aeba-5ce92bc9181d'
const carolDevice = '47782869-4399-4534-9202-ae53bed6a0fa'
const conversationId = 'f6a5941b-c417-4e50-a69c-9a30bd7ed28c'

type V11Module = OpenMlsModule & {
  default(input: { module_or_path: Uint8Array }): Promise<unknown>
}

let v11: OpenMlsModule

function vault(indexedDb: IDBFactory): IndexedDbCryptoVault {
  return new IndexedDbCryptoVault(indexedDb, webcrypto.subtle as unknown as SubtleCrypto)
}

function runtime(indexedDb: IDBFactory = new IDBFactory()): DeviceCryptoRuntime {
  return new DeviceCryptoRuntime(v11, vault(indexedDb))
}

function messageId(index: number): string {
  return `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`
}

function text(value: string): Uint8Array {
  return new TextEncoder().encode(value)
}

async function establish(): Promise<{ alice: DeviceCryptoRuntime, bob: DeviceCryptoRuntime }> {
  const alice = runtime()
  const bob = runtime()
  await alice.provision({ userId: aliceUser, deviceId: aliceDevice })
  const bobIdentity = await bob.provision({ userId: bobUser, deviceId: bobDevice })
  const initial = await alice.stageInitialConversation({
    conversationId,
    keyPackages: [bobIdentity.keyPackage],
  })
  await alice.confirmPendingCommit({ conversationId, epoch: initial.epoch })
  await bob.joinConversation({
    conversationId,
    welcome: initial.welcome,
    ratchetTree: initial.ratchetTree,
  })
  return { alice, bob }
}

beforeAll(async () => {
  if (!v11Packaged) return
  const loaded = await import(/* @vite-ignore */ V11_MODULE.href) as V11Module
  await loaded.default({ module_or_path: await readFile(V11_WASM) })
  v11 = loaded
})

describe.skipIf(!v11Packaged)('device crypto runtime with the release OpenMLS v11 WASM', () => {
  it('keeps the creator on epoch 0 until the staged initial Commit is confirmed', async () => {
    const alice = runtime()
    const bob = runtime()
    try {
      await alice.provision({ userId: aliceUser, deviceId: aliceDevice })
      const bobIdentity = await bob.provision({ userId: bobUser, deviceId: bobDevice })
      const staged = await alice.stageInitialConversation({
        conversationId,
        keyPackages: [bobIdentity.keyPackage],
      })
      expect(staged.epoch).toBe(1)
      await expect(alice.inspectConversation({ conversationId }))
        .resolves.toMatchObject({ epoch: 0 })

      await expect(alice.confirmPendingCommit({ conversationId, epoch: 1 }))
        .resolves.toMatchObject({ epoch: 1 })
      // Exact retries after a lost response are idempotent.
      await expect(alice.confirmPendingCommit({ conversationId, epoch: 1 }))
        .resolves.toMatchObject({ epoch: 1 })
      await expect(bob.joinConversation({
        conversationId,
        welcome: staged.welcome,
        ratchetTree: staged.ratchetTree,
      })).resolves.toMatchObject({ epoch: 1 })

      const toBob = await alice.protectMessage({
        conversationId, clientMessageId: messageId(1), plaintext: text('hello bob'),
      })
      await expect(bob.unprotectMessage({
        conversationId, clientMessageId: messageId(1), ciphertext: toBob.ciphertext,
      })).resolves.toMatchObject({ plaintext: text('hello bob') })
      const toAlice = await bob.protectMessage({
        conversationId, clientMessageId: messageId(2), plaintext: text('hello alice'),
      })
      await expect(alice.unprotectMessage({
        conversationId, clientMessageId: messageId(2), ciphertext: toAlice.ciphertext,
      })).resolves.toMatchObject({ plaintext: text('hello alice') })
    } finally {
      bob.dispose()
      alice.dispose()
    }
  })

  it('removes a superseded staged initial group so the accepted Welcome can be joined', async () => {
    const alice = runtime()
    const bob = runtime()
    try {
      const aliceIdentity = await alice.provision({ userId: aliceUser, deviceId: aliceDevice })
      const bobIdentity = await bob.provision({ userId: bobUser, deviceId: bobDevice })
      const [bobPackage] = (await bob.generateKeyPackages({ count: 1 })).keyPackages
      await alice.stageInitialConversation({ conversationId, keyPackages: [bobPackage!] })
      await expect(alice.discardPendingCommit({ conversationId }))
        .resolves.toMatchObject({ discarded: true, epoch: null })
      await expect(alice.inspectConversation({ conversationId }))
        .resolves.toMatchObject({ epoch: null })

      const accepted = await bob.stageInitialConversation({
        conversationId,
        keyPackages: [aliceIdentity.keyPackage],
      })
      await bob.confirmPendingCommit({ conversationId, epoch: accepted.epoch })
      await expect(alice.joinConversation({
        conversationId,
        welcome: accepted.welcome,
        ratchetTree: accepted.ratchetTree,
      })).resolves.toMatchObject({ epoch: accepted.epoch })
      expect(bobIdentity.deviceId).toBe(bobDevice)
    } finally {
      bob.dispose()
      alice.dispose()
    }
  })

  it('discards a rejected membership Commit and follows the accepted one without forking', async () => {
    const { alice, bob } = await establish()
    const carol = runtime()
    try {
      const carolIdentity = await carol.provision({ userId: aliceUser, deviceId: carolDevice })
      const [carolSecondPackage] = (await carol.generateKeyPackages({ count: 1 })).keyPackages
      const roster = [aliceDevice, bobDevice, carolDevice]

      // Alice coordinated a generation that the server later superseded.
      await alice.stageConversationUpdate({
        conversationId,
        desiredDeviceIds: roster,
        keyPackages: [carolIdentity.keyPackage],
      })
      await expect(alice.inspectConversation({ conversationId }))
        .resolves.toMatchObject({ epoch: 1 })

      // Application messages of the current epoch stay readable while staged.
      const beforeRotation = await bob.protectMessage({
        conversationId, clientMessageId: messageId(10), plaintext: text('before rotation'),
      })
      await expect(alice.unprotectMessage({
        conversationId, clientMessageId: messageId(10), ciphertext: beforeRotation.ciphertext,
      })).resolves.toMatchObject({ plaintext: text('before rotation') })

      // The server accepted Bob's Commit for the replacement generation.
      const accepted = await bob.stageConversationUpdate({
        conversationId,
        desiredDeviceIds: roster,
        keyPackages: [carolSecondPackage!],
      })
      await bob.confirmPendingCommit({ conversationId, epoch: accepted.epoch })
      if (!accepted.welcome) throw new Error('expected a Welcome for the added leaf')

      await expect(alice.discardPendingCommit({ conversationId }))
        .resolves.toMatchObject({ discarded: true, epoch: 1 })
      await expect(alice.applyCommit({
        conversationId,
        commit: accepted.commit,
        desiredDeviceIds: roster,
      })).resolves.toMatchObject({ epoch: accepted.epoch })
      await carol.joinConversation({
        conversationId,
        welcome: accepted.welcome,
        ratchetTree: accepted.ratchetTree,
      })

      const afterRotation = await bob.protectMessage({
        conversationId, clientMessageId: messageId(11), plaintext: text('after rotation'),
      })
      await expect(alice.unprotectMessage({
        conversationId, clientMessageId: messageId(11), ciphertext: afterRotation.ciphertext,
      })).resolves.toMatchObject({ plaintext: text('after rotation') })
      await expect(carol.unprotectMessage({
        conversationId, clientMessageId: messageId(11), ciphertext: afterRotation.ciphertext,
      })).resolves.toMatchObject({ plaintext: text('after rotation') })
    } finally {
      carol.dispose()
      bob.dispose()
      alice.dispose()
    }
  })

  it('applies a competitor Commit even while an own Commit is still staged', async () => {
    const { alice, bob } = await establish()
    const carol = runtime()
    try {
      const carolIdentity = await carol.provision({ userId: aliceUser, deviceId: carolDevice })
      const [carolSecondPackage] = (await carol.generateKeyPackages({ count: 1 })).keyPackages
      const roster = [aliceDevice, bobDevice, carolDevice]
      await alice.stageConversationUpdate({
        conversationId, desiredDeviceIds: roster, keyPackages: [carolIdentity.keyPackage],
      })
      const accepted = await bob.stageConversationUpdate({
        conversationId, desiredDeviceIds: roster, keyPackages: [carolSecondPackage!],
      })
      await bob.confirmPendingCommit({ conversationId, epoch: accepted.epoch })
      await expect(alice.applyCommit({
        conversationId, commit: accepted.commit, desiredDeviceIds: roster,
      })).resolves.toMatchObject({ epoch: accepted.epoch })
      const message = await bob.protectMessage({
        conversationId, clientMessageId: messageId(12), plaintext: text('converged'),
      })
      await expect(alice.unprotectMessage({
        conversationId, clientMessageId: messageId(12), ciphertext: message.ciphertext,
      })).resolves.toMatchObject({ plaintext: text('converged') })
    } finally {
      carol.dispose()
      bob.dispose()
      alice.dispose()
    }
  })

  it('reports staged-Commit lifecycle conflicts and keeps the durable state usable', async () => {
    const { alice, bob } = await establish()
    const carol = runtime()
    try {
      const carolIdentity = await carol.provision({ userId: aliceUser, deviceId: carolDevice })
      const [carolSecondPackage] = (await carol.generateKeyPackages({ count: 1 })).keyPackages
      const roster = [aliceDevice, bobDevice, carolDevice]
      const staged = await alice.stageConversationUpdate({
        conversationId, desiredDeviceIds: roster, keyPackages: [carolIdentity.keyPackage],
      })
      await expect(alice.stageConversationUpdate({
        conversationId, desiredDeviceIds: roster, keyPackages: [carolSecondPackage!],
      })).rejects.toMatchObject({ code: 'conflict' })
      await expect(alice.confirmPendingCommit({ conversationId, epoch: staged.epoch + 5 }))
        .rejects.toMatchObject({ code: 'conflict' })
      await expect(alice.stageInitialConversation({
        conversationId, keyPackages: [carolSecondPackage!],
      })).rejects.toMatchObject({ code: 'conflict' })
      // No application message may be produced from a state with a staged Commit.
      await expect(alice.protectMessage({
        conversationId, clientMessageId: messageId(40), plaintext: text('blocked'),
      })).rejects.toBeTruthy()

      await expect(alice.discardPendingCommit({ conversationId }))
        .resolves.toMatchObject({ epoch: 1 })
      const message = await alice.protectMessage({
        conversationId, clientMessageId: messageId(41), plaintext: text('after discard'),
      })
      await expect(bob.unprotectMessage({
        conversationId, clientMessageId: messageId(41), ciphertext: message.ciphertext,
      })).resolves.toMatchObject({ plaintext: text('after discard') })
    } finally {
      carol.dispose()
      bob.dispose()
      alice.dispose()
    }
  })

  it('decrypts older messages of one sender after the newest one was opened first', async () => {
    const { alice, bob } = await establish()
    try {
      const sent = []
      for (let index = 1; index <= 10; index += 1) {
        sent.push(await alice.protectMessage({
          conversationId, clientMessageId: messageId(index), plaintext: text(`m${index}`),
        }))
      }
      await expect(bob.unprotectMessage({
        conversationId, clientMessageId: messageId(10), ciphertext: sent[9]!.ciphertext,
      })).resolves.toMatchObject({ plaintext: text('m10') })
      for (let index = 1; index <= 9; index += 1) {
        await expect(bob.unprotectMessage({
          conversationId,
          clientMessageId: messageId(index),
          ciphertext: sent[index - 1]!.ciphertext,
        })).resolves.toMatchObject({ plaintext: text(`m${index}`) })
      }
    } finally {
      bob.dispose()
      alice.dispose()
    }
  })

  it('restores v10 vaults and widens the out-of-order window of their existing groups', async () => {
    const wasmV10 = await readFile('public/crypto/v10/yv_chat_openmls_provider_bg.wasm')
    await initOpenMlsV10({ module_or_path: wasmV10 })
    const v10: OpenMlsModule = {
      default: initOpenMlsV10,
      DeviceBootstrap: DeviceBootstrapV10 as unknown as OpenMlsModule['DeviceBootstrap'],
      validatePublicKeyPackage: validatePublicKeyPackageV10,
    }
    const aliceDb = new IDBFactory()
    const bobDb = new IDBFactory()
    const aliceV10 = new DeviceCryptoRuntime(v10, vault(aliceDb))
    const bobV10 = new DeviceCryptoRuntime(v10, vault(bobDb))
    await aliceV10.provision({ userId: aliceUser, deviceId: aliceDevice })
    const bobIdentity = await bobV10.provision({ userId: bobUser, deviceId: bobDevice })
    const initial = await aliceV10.bootstrapConversation({
      conversationId, keyPackages: [bobIdentity.keyPackage],
    })
    await bobV10.joinConversation({
      conversationId, welcome: initial.welcome, ratchetTree: initial.ratchetTree,
    })
    aliceV10.dispose()
    bobV10.dispose()

    const alice = runtime(aliceDb)
    const bob = runtime(bobDb)
    try {
      await alice.restore({ userId: aliceUser, deviceId: aliceDevice })
      await bob.restore({ userId: bobUser, deviceId: bobDevice })
      const sent = []
      for (let index = 1; index <= 10; index += 1) {
        sent.push(await alice.protectMessage({
          conversationId, clientMessageId: messageId(20 + index), plaintext: text(`legacy ${index}`),
        }))
      }
      await bob.unprotectMessage({
        conversationId, clientMessageId: messageId(30), ciphertext: sent[9]!.ciphertext,
      })
      for (let index = 1; index <= 9; index += 1) {
        await expect(bob.unprotectMessage({
          conversationId,
          clientMessageId: messageId(20 + index),
          ciphertext: sent[index - 1]!.ciphertext,
        })).resolves.toMatchObject({ plaintext: text(`legacy ${index}`) })
      }
    } finally {
      bob.dispose()
      alice.dispose()
    }
  })
})
