//! MLS conversation state owned by one device bootstrap.
//!
//! The delivery service only receives the opaque outputs of this module. Group
//! secrets, sender ratchets and application plaintext remain in this crate and
//! are persisted only as part of the sealed provider snapshot.

use std::collections::{HashMap, HashSet};

use openmls::{
    framing::errors::{MessageDecryptionError, SecretTreeError},
    key_packages::{KeyPackage, KeyPackageIn},
    prelude::{
        GroupId, LeafNodeIndex, MlsGroup, MlsGroupJoinConfig, MlsMessageBodyIn, MlsMessageIn,
        MlsMessageOut, ProcessMessageError, ProcessedMessageContent, ProtocolVersion,
        RatchetTreeIn, SenderRatchetConfiguration, StagedCommit, StagedWelcome, ValidationError,
        PURE_CIPHERTEXT_WIRE_FORMAT_POLICY,
    },
};
use openmls_traits::OpenMlsProvider;
use thiserror::Error;
use tls_codec::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{DeviceBootstrap, CIPHERSUITE, CREDENTIAL_IDENTITY_LENGTH, CREDENTIAL_SCHEMA_VERSION};

const APPLICATION_AAD_LABEL: &[u8] = b"yv-chat-mls-v2\0";
const MAX_WIRE_BYTES: usize = 1024 * 1024;
const MAX_APPLICATION_BYTES: usize = 256 * 1024;
const MAX_ADD_MEMBERS: usize = 49;
// OpenMLS 0.8 exposes a count-bounded policy rather than a time-based one.
// Retained server history is drained into the encrypted device-local content
// cache before every epoch advance; this window is an additional guard against
// message/Commit reordering, not a replacement for the 30-day server TTL.
const MAX_PAST_EPOCHS: usize = 128;
// OpenMLS defaults to an out-of-order window of only five generations per
// sender ratchet. yv-chat legitimately decrypts one sender out of order:
// latest-page history loads, notification jumps and the QR history relay all
// share the sender's application ratchet. Skipped generations keep their
// message keys only while inside this window, so the bound trades a little
// forward secrecy for skipped (not yet read) messages against permanent loss.
// The window is per sender ratchet and per retained epoch; in-order processing
// stores only `null` placeholders. See the size rationale in the ADR/report:
// the worst realistic sealed snapshot stays far below MAX_SNAPSHOT_BYTES.
const OUT_OF_ORDER_TOLERANCE: u32 = 1_000;
// A receiver may skip forward this many generations of one sender in a single
// step. Only the last OUT_OF_ORDER_TOLERANCE skipped keys are retained.
const MAXIMUM_FORWARD_DISTANCE: u32 = 5_000;

#[derive(Debug, Error, Clone, Copy, PartialEq, Eq)]
pub enum ConversationError {
    #[error("invalid conversation identifier")]
    InvalidConversationId,
    #[error("invalid client message identifier")]
    InvalidMessageId,
    #[error("MLS group already exists")]
    GroupAlreadyExists,
    #[error("MLS group is not available")]
    GroupNotFound,
    #[error("invalid MLS key package")]
    InvalidKeyPackage,
    #[error("invalid MLS welcome")]
    InvalidWelcome,
    #[error("invalid MLS ratchet tree")]
    InvalidRatchetTree,
    #[error("MLS group membership update failed")]
    MembershipUpdateFailed,
    #[error("MLS group state persistence failed")]
    StorageUnavailable,
    #[error("MLS wire message serialization failed")]
    SerializationFailed,
    #[error("MLS application message is invalid")]
    InvalidApplicationMessage,
    #[error("MLS message keys are unavailable")]
    MessageKeysUnavailable,
    #[error("MLS application message AAD does not match server routing")]
    AadMismatch,
    #[error("MLS application payload is too large")]
    PayloadTooLarge,
    #[error("MLS group already has a pending commit")]
    PendingCommitExists,
    #[error("MLS pending commit is not available")]
    PendingCommitUnavailable,
}

#[derive(Debug, PartialEq, Eq)]
pub struct AddMembersOutput {
    pub commit: Vec<u8>,
    pub welcome: Vec<u8>,
    pub ratchet_tree: Vec<u8>,
    pub epoch: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub struct UpdateMembersOutput {
    pub commit: Vec<u8>,
    pub welcome: Vec<u8>,
    pub ratchet_tree: Vec<u8>,
    pub epoch: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub struct ProtectedApplicationMessage {
    pub ciphertext: Vec<u8>,
    pub epoch: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub struct LocalConversationState {
    pub epoch: u64,
    pub device_ids: Vec<String>,
}

impl DeviceBootstrap {
    /// Return only public membership metadata from the sealed local group.
    ///
    /// This is used to rebuild an outer crash-recovery checkpoint. It never
    /// exports tree secrets, ratchets, private keys, or serialized MLS state.
    pub fn inspect_conversation(
        &self,
        conversation_id: &str,
    ) -> Result<Option<LocalConversationState>, ConversationError> {
        let group_id = canonical_group_id(conversation_id)?;
        let Some(group) = MlsGroup::load(self._provider.storage(), &group_id)
            .map_err(|_| ConversationError::StorageUnavailable)?
        else {
            return Ok(None);
        };
        let members = group.members().collect::<Vec<_>>();
        let mut device_ids = members
            .iter()
            .map(|member| credential_device_id(member.credential.serialized_content()))
            .collect::<Result<Vec<_>, _>>()?;
        let unique = device_ids.iter().copied().collect::<HashSet<_>>();
        if unique.len() != device_ids.len() {
            return Err(ConversationError::MembershipUpdateFailed);
        }
        device_ids.sort_unstable();
        Ok(Some(LocalConversationState {
            epoch: group.epoch().as_u64(),
            device_ids: device_ids
                .into_iter()
                .map(|device_id| device_id.hyphenated().to_string())
                .collect(),
        }))
    }

    pub(crate) fn device_signature_key(
        &self,
        conversation_id: &str,
        user_id: &str,
        device_id: &str,
    ) -> Result<Vec<u8>, ConversationError> {
        let expected = crate::encode_credential_identity(user_id, device_id)
            .map_err(|_| ConversationError::MembershipUpdateFailed)?;
        let group = self.load_group(conversation_id)?;
        let matches = group
            .members()
            .filter(|member| member.credential.serialized_content() == expected)
            .map(|member| member.signature_key.as_slice().to_vec())
            .collect::<Vec<_>>();
        if matches.len() != 1 {
            return Err(ConversationError::MembershipUpdateFailed);
        }
        Ok(matches[0].clone())
    }

    pub fn create_conversation(&mut self, conversation_id: &str) -> Result<u64, ConversationError> {
        let group_id = canonical_group_id(conversation_id)?;
        if MlsGroup::load(self._provider.storage(), &group_id)
            .map_err(|_| ConversationError::StorageUnavailable)?
            .is_some()
        {
            return Err(ConversationError::GroupAlreadyExists);
        }
        let group = MlsGroup::builder()
            .with_group_id(group_id)
            .ciphersuite(CIPHERSUITE)
            .with_wire_format_policy(PURE_CIPHERTEXT_WIRE_FORMAT_POLICY)
            .max_past_epochs(MAX_PAST_EPOCHS)
            .sender_ratchet_configuration(sender_ratchet_configuration())
            .build(&self._provider, &self.signer, self.credential.clone())
            .map_err(|_| ConversationError::StorageUnavailable)?;
        Ok(group.epoch().as_u64())
    }

    /// Add members and atomically advance the creator's local epoch.
    ///
    /// The caller must durably route the returned Commit/Welcome before
    /// advertising the generation as ready. Any outer persistence failure must
    /// discard this in-memory value instead of checkpointing it.
    pub fn add_members_and_merge(
        &mut self,
        conversation_id: &str,
        serialized_key_packages: &[Vec<u8>],
    ) -> Result<AddMembersOutput, ConversationError> {
        let key_packages = self.parse_add_key_packages(serialized_key_packages)?;
        let mut group = self.load_group_for_update(conversation_id)?;
        let (commit, welcome) = self.stage_add_commit(&mut group, &key_packages)?;
        group
            .merge_pending_commit(&self._provider)
            .map_err(|_| ConversationError::MembershipUpdateFailed)?;
        let ratchet_tree = group
            .export_ratchet_tree()
            .tls_serialize_detached()
            .map_err(|_| ConversationError::SerializationFailed)?;
        Ok(AddMembersOutput {
            commit,
            welcome,
            ratchet_tree,
            epoch: group.epoch().as_u64(),
        })
    }

    /// Create the group and stage its first Commit without merging it.
    ///
    /// The returned epoch, Welcome and ratchet tree describe the state after
    /// [`DeviceBootstrap::confirm_pending_commit`]. Until the delivery service
    /// accepts this Commit, the local group stays at epoch 0 with only the own
    /// leaf; [`DeviceBootstrap::discard_pending_commit`] deletes it again.
    pub fn stage_initial_members(
        &mut self,
        conversation_id: &str,
        serialized_key_packages: &[Vec<u8>],
    ) -> Result<AddMembersOutput, ConversationError> {
        let key_packages = self.parse_add_key_packages(serialized_key_packages)?;
        self.create_conversation(conversation_id)?;
        let staged = self
            .load_group_for_update(conversation_id)
            .and_then(|mut group| {
                let (commit, welcome) = self.stage_add_commit(&mut group, &key_packages)?;
                let (ratchet_tree, epoch) = self.staged_tree_and_epoch(&group)?;
                Ok(AddMembersOutput {
                    commit,
                    welcome,
                    ratchet_tree,
                    epoch,
                })
            });
        if staged.is_err() {
            // Never leave a lonely epoch-0 group behind a failed staging call.
            let _ = self.delete_group(conversation_id);
        }
        staged
    }

    /// Advance an existing group to exactly the requested device roster.
    pub fn update_members_and_merge(
        &mut self,
        conversation_id: &str,
        desired_device_ids: &[String],
        serialized_key_packages: &[Vec<u8>],
    ) -> Result<UpdateMembersOutput, ConversationError> {
        let desired = parse_desired_device_ids(desired_device_ids)?;
        let mut group = self.load_group_for_update(conversation_id)?;
        let (commit, welcome) =
            self.stage_roster_commit(&mut group, &desired, serialized_key_packages)?;
        group
            .merge_pending_commit(&self._provider)
            .map_err(|_| ConversationError::MembershipUpdateFailed)?;
        ensure_group_roster(&group, &desired)?;
        let ratchet_tree = group
            .export_ratchet_tree()
            .tls_serialize_detached()
            .map_err(|_| ConversationError::SerializationFailed)?;
        Ok(UpdateMembersOutput {
            commit,
            welcome,
            ratchet_tree,
            epoch: group.epoch().as_u64(),
        })
    }

    /// Stage a roster Commit for an existing group without merging it.
    ///
    /// The local group keeps its current epoch until the delivery service has
    /// accepted this exact Commit and the caller invokes
    /// [`DeviceBootstrap::confirm_pending_commit`]. If the service orders a
    /// competing Commit instead, [`DeviceBootstrap::discard_pending_commit`] or
    /// [`DeviceBootstrap::apply_commit_and_merge`] drops the staged one, so the
    /// coordinator never forks into an epoch nobody else has.
    pub fn stage_members_update(
        &mut self,
        conversation_id: &str,
        desired_device_ids: &[String],
        serialized_key_packages: &[Vec<u8>],
    ) -> Result<UpdateMembersOutput, ConversationError> {
        let desired = parse_desired_device_ids(desired_device_ids)?;
        let mut group = self.load_group_for_update(conversation_id)?;
        let (commit, welcome) =
            self.stage_roster_commit(&mut group, &desired, serialized_key_packages)?;
        let (ratchet_tree, epoch) = self.staged_tree_and_epoch(&group)?;
        Ok(UpdateMembersOutput {
            commit,
            welcome,
            ratchet_tree,
            epoch,
        })
    }

    /// Merge the own staged Commit after the delivery service accepted it.
    ///
    /// Idempotent for crash recovery: when no Commit is pending and the group
    /// is already at `expected_epoch`, the earlier merge is reported again.
    pub fn confirm_pending_commit(
        &mut self,
        conversation_id: &str,
        expected_epoch: u64,
    ) -> Result<u64, ConversationError> {
        let mut group = self.load_group_for_update(conversation_id)?;
        let Some(pending_epoch) = group.pending_commit().map(|staged| staged.epoch().as_u64())
        else {
            return if group.epoch().as_u64() == expected_epoch {
                Ok(expected_epoch)
            } else {
                Err(ConversationError::PendingCommitUnavailable)
            };
        };
        if pending_epoch != expected_epoch {
            return Err(ConversationError::PendingCommitUnavailable);
        }
        group
            .merge_pending_commit(&self._provider)
            .map_err(|_| ConversationError::MembershipUpdateFailed)?;
        let epoch = group.epoch().as_u64();
        if epoch != expected_epoch {
            return Err(ConversationError::MembershipUpdateFailed);
        }
        Ok(epoch)
    }

    /// Drop the own staged Commit after the delivery service superseded it.
    ///
    /// A staged initial group (epoch 0, only the own leaf) is deleted, because
    /// no other device can ever reference it. Idempotent when nothing is
    /// pending or the group does not exist.
    pub fn discard_pending_commit(
        &mut self,
        conversation_id: &str,
    ) -> Result<(), ConversationError> {
        let group_id = canonical_group_id(conversation_id)?;
        let Some(group) = MlsGroup::load(self._provider.storage(), &group_id)
            .map_err(|_| ConversationError::StorageUnavailable)?
        else {
            return Ok(());
        };
        if group.epoch().as_u64() == 0 && group.members().count() == 1 {
            return self.delete_group(conversation_id);
        }
        let mut group = self.load_group_for_update(conversation_id)?;
        clear_own_pending_commit(&mut group, &self._provider)
    }

    /// Authenticate, apply, and verify a coordinator Commit on an existing leaf.
    pub fn apply_commit_and_merge(
        &mut self,
        conversation_id: &str,
        serialized_commit: &[u8],
        desired_device_ids: &[String],
    ) -> Result<u64, ConversationError> {
        let desired = parse_desired_device_ids(desired_device_ids)?;
        let own_device_id = credential_device_id(self.credential.credential.serialized_content())?;
        if !desired.contains(&own_device_id) {
            return Err(ConversationError::MembershipUpdateFailed);
        }
        let message = parse_message(serialized_commit, ConversationError::MembershipUpdateFailed)?
            .try_into_protocol_message()
            .map_err(|_| ConversationError::MembershipUpdateFailed)?;
        let mut group = self.load_group_for_update(conversation_id)?;
        // The delivery service ordered another coordinator's Commit for this
        // epoch. An own staged Commit can never be accepted any more; drop it
        // (and its by-value proposals) before processing the winning Commit.
        clear_own_pending_commit(&mut group, &self._provider)?;
        let processed = group
            .process_message(&self._provider, message)
            .map_err(|_| ConversationError::MembershipUpdateFailed)?;
        let staged = match processed.into_content() {
            ProcessedMessageContent::StagedCommitMessage(staged) => staged,
            _ => return Err(ConversationError::MembershipUpdateFailed),
        };
        group
            .merge_staged_commit(&self._provider, *staged)
            .map_err(|_| ConversationError::MembershipUpdateFailed)?;
        ensure_group_roster(&group, &desired)?;
        Ok(group.epoch().as_u64())
    }

    pub fn join_conversation(
        &mut self,
        conversation_id: &str,
        serialized_welcome: &[u8],
        serialized_ratchet_tree: &[u8],
    ) -> Result<u64, ConversationError> {
        let expected_group_id = canonical_group_id(conversation_id)?;
        if MlsGroup::load(self._provider.storage(), &expected_group_id)
            .map_err(|_| ConversationError::StorageUnavailable)?
            .is_some()
        {
            return Err(ConversationError::GroupAlreadyExists);
        }
        let welcome_message = parse_message(serialized_welcome, ConversationError::InvalidWelcome)?;
        let welcome = match welcome_message.extract() {
            MlsMessageBodyIn::Welcome(welcome) => welcome,
            _ => return Err(ConversationError::InvalidWelcome),
        };
        let ratchet_tree = parse_ratchet_tree(serialized_ratchet_tree)?;
        let join_config = conversation_join_config();
        // RFC 9420 §7.3 permits receiving a signed tree after a leaf's
        // original KeyPackage lifetime has elapsed. Fresh Add proposals still
        // pass strict package validation at their sender.
        let staged = StagedWelcome::build_from_welcome(&self._provider, &join_config, welcome)
            .map_err(|_| ConversationError::InvalidWelcome)?
            .with_ratchet_tree(ratchet_tree)
            .skip_lifetime_validation()
            .build()
            .map_err(|_| ConversationError::InvalidWelcome)?;
        if staged.group_context().group_id() != &expected_group_id
            || staged.group_context().ciphersuite() != CIPHERSUITE
        {
            return Err(ConversationError::InvalidWelcome);
        }
        let group = staged
            .into_group(&self._provider)
            .map_err(|_| ConversationError::InvalidWelcome)?;
        Ok(group.epoch().as_u64())
    }

    /// Replace a stale local group with a fresh Welcome for the same device.
    ///
    /// The caller must use this only after an authorized generation gap proves
    /// that this leaf was removed and later added again. If joining fails, the
    /// outer runtime discards this mutated instance and restores its last sealed
    /// snapshot, so an invalid Welcome cannot durably erase the old group.
    pub fn rejoin_conversation(
        &mut self,
        conversation_id: &str,
        serialized_welcome: &[u8],
        serialized_ratchet_tree: &[u8],
    ) -> Result<u64, ConversationError> {
        let group_id = canonical_group_id(conversation_id)?;
        if let Some(mut group) = MlsGroup::load(self._provider.storage(), &group_id)
            .map_err(|_| ConversationError::StorageUnavailable)?
        {
            group
                .delete(self._provider.storage())
                .map_err(|_| ConversationError::StorageUnavailable)?;
        }
        self.join_conversation(conversation_id, serialized_welcome, serialized_ratchet_tree)
    }

    pub fn protect_application_message(
        &mut self,
        conversation_id: &str,
        client_message_id: &str,
        plaintext: &[u8],
    ) -> Result<ProtectedApplicationMessage, ConversationError> {
        if plaintext.is_empty() || plaintext.len() > MAX_APPLICATION_BYTES {
            return Err(ConversationError::PayloadTooLarge);
        }
        let mut group = self.load_group_for_update(conversation_id)?;
        group.set_aad(application_aad(conversation_id, client_message_id)?);
        let epoch = group.epoch().as_u64();
        let ciphertext = group
            .create_message(&self._provider, &self.signer, plaintext)
            .map_err(|_| ConversationError::InvalidApplicationMessage)?
            .tls_serialize_detached()
            .map_err(|_| ConversationError::SerializationFailed)?;
        Ok(ProtectedApplicationMessage { ciphertext, epoch })
    }

    pub fn unprotect_application_message(
        &mut self,
        conversation_id: &str,
        client_message_id: &str,
        ciphertext: &[u8],
    ) -> Result<Vec<u8>, ConversationError> {
        let expected_aad = application_aad(conversation_id, client_message_id)?;
        let mut group = self.load_group_for_update(conversation_id)?;
        let message = parse_message(ciphertext, ConversationError::InvalidApplicationMessage)?
            .try_into_protocol_message()
            .map_err(|_| ConversationError::InvalidApplicationMessage)?;
        let processed =
            group
                .process_message(&self._provider, message)
                .map_err(|error| match error {
                    ProcessMessageError::ValidationError(
                        ValidationError::WrongEpoch
                        | ValidationError::NoPastEpochData
                        | ValidationError::CannotDecryptOwnMessage
                        | ValidationError::UnableToDecrypt(MessageDecryptionError::SecretTreeError(
                            SecretTreeError::TooDistantInThePast,
                        )),
                    ) => ConversationError::MessageKeysUnavailable,
                    _ => ConversationError::InvalidApplicationMessage,
                })?;
        if processed.aad() != expected_aad {
            return Err(ConversationError::AadMismatch);
        }
        match processed.into_content() {
            ProcessedMessageContent::ApplicationMessage(message) => Ok(message.into_bytes()),
            _ => Err(ConversationError::InvalidApplicationMessage),
        }
    }

    fn load_group(&self, conversation_id: &str) -> Result<MlsGroup, ConversationError> {
        let group_id = canonical_group_id(conversation_id)?;
        MlsGroup::load(self._provider.storage(), &group_id)
            .map_err(|_| ConversationError::StorageUnavailable)?
            .ok_or(ConversationError::GroupNotFound)
    }

    /// Load a group for a state-changing operation and bring its persisted
    /// join configuration up to the current policy.
    ///
    /// Groups created by older provider builds carry OpenMLS' default sender
    /// ratchet window (5) and possibly `max_past_epochs = 0`. The sender ratchet
    /// window is read from this configuration on every decrypt, so the upgrade
    /// takes effect immediately. OpenMLS 0.8.1 sizes the past-epoch secret store
    /// only at group creation/join; `max_past_epochs` is persisted for
    /// consistency but cannot resize an existing legacy store.
    fn load_group_for_update(&self, conversation_id: &str) -> Result<MlsGroup, ConversationError> {
        let mut group = self.load_group(conversation_id)?;
        let desired = conversation_join_config();
        if group.configuration() != &desired {
            group
                .set_configuration(self._provider.storage(), &desired)
                .map_err(|_| ConversationError::StorageUnavailable)?;
        }
        Ok(group)
    }

    fn delete_group(&self, conversation_id: &str) -> Result<(), ConversationError> {
        let group_id = canonical_group_id(conversation_id)?;
        if let Some(mut group) = MlsGroup::load(self._provider.storage(), &group_id)
            .map_err(|_| ConversationError::StorageUnavailable)?
        {
            group
                .delete(self._provider.storage())
                .map_err(|_| ConversationError::StorageUnavailable)?;
        }
        Ok(())
    }

    fn parse_add_key_packages(
        &self,
        serialized_key_packages: &[Vec<u8>],
    ) -> Result<Vec<KeyPackage>, ConversationError> {
        if serialized_key_packages.is_empty() || serialized_key_packages.len() > MAX_ADD_MEMBERS {
            return Err(ConversationError::InvalidKeyPackage);
        }
        serialized_key_packages
            .iter()
            .map(|serialized| parse_key_package(&self._provider, serialized))
            .collect()
    }

    /// Create an Add Commit and leave it as the group's pending commit.
    fn stage_add_commit(
        &self,
        group: &mut MlsGroup,
        key_packages: &[KeyPackage],
    ) -> Result<(Vec<u8>, Vec<u8>), ConversationError> {
        if group.pending_commit().is_some() {
            return Err(ConversationError::PendingCommitExists);
        }
        let (commit, welcome, _) = group
            .add_members(&self._provider, &self.signer, key_packages)
            .map_err(|_| ConversationError::MembershipUpdateFailed)?;
        Ok((serialize_message(&commit)?, serialize_message(&welcome)?))
    }

    /// Create a remove/add Commit for the exact roster and leave it pending.
    fn stage_roster_commit(
        &self,
        group: &mut MlsGroup,
        desired: &HashSet<Uuid>,
        serialized_key_packages: &[Vec<u8>],
    ) -> Result<(Vec<u8>, Vec<u8>), ConversationError> {
        let own_device_id = credential_device_id(self.credential.credential.serialized_content())?;
        if !desired.contains(&own_device_id) {
            return Err(ConversationError::MembershipUpdateFailed);
        }
        if group.pending_commit().is_some() {
            return Err(ConversationError::PendingCommitExists);
        }
        let members = group.members().collect::<Vec<_>>();
        let current = members
            .iter()
            .map(|member| {
                credential_device_id(member.credential.serialized_content())
                    .map(|device_id| (device_id, member.index))
            })
            .collect::<Result<HashMap<_, _>, _>>()?;
        if current.len() != members.len() {
            return Err(ConversationError::MembershipUpdateFailed);
        }
        let current_ids = current.keys().copied().collect::<HashSet<_>>();
        let added = desired
            .difference(&current_ids)
            .copied()
            .collect::<HashSet<_>>();
        let removed = current_ids
            .difference(desired)
            .copied()
            .collect::<HashSet<_>>();
        if added.is_empty() && removed.is_empty() {
            return Err(ConversationError::MembershipUpdateFailed);
        }

        let mut packages = serialized_key_packages
            .iter()
            .map(|serialized| {
                let package = parse_key_package(&self._provider, serialized)?;
                let device_id =
                    credential_device_id(package.leaf_node().credential().serialized_content())?;
                Ok((device_id, package))
            })
            .collect::<Result<Vec<_>, ConversationError>>()?;
        packages.sort_by_key(|(device_id, _)| *device_id);
        let package_devices = packages
            .iter()
            .map(|(device_id, _)| *device_id)
            .collect::<HashSet<_>>();
        if packages.len() != package_devices.len() || package_devices != added {
            return Err(ConversationError::InvalidKeyPackage);
        }

        let mut removals = removed
            .iter()
            .map(|device_id| (*device_id, current[device_id]))
            .collect::<Vec<_>>();
        removals.sort_by_key(|(device_id, _)| *device_id);
        let removed_indices = removals
            .iter()
            .map(|(_, index)| *index)
            .collect::<HashSet<_>>();
        // Stale by-value proposals from an earlier, abandoned attempt must not
        // be swept into this Commit.
        group
            .clear_pending_proposals(self._provider.storage())
            .map_err(|_| ConversationError::StorageUnavailable)?;
        for (_, index) in removals {
            group
                .propose_remove_member_by_value(&self._provider, &self.signer, index)
                .map_err(|_| ConversationError::MembershipUpdateFailed)?;
        }
        for (_, package) in packages {
            group
                .propose_add_member_by_value(&self._provider, &self.signer, package)
                .map_err(|_| ConversationError::MembershipUpdateFailed)?;
        }
        let (commit, welcome, _) = group
            .commit_to_pending_proposals(&self._provider, &self.signer)
            .map_err(|_| ConversationError::MembershipUpdateFailed)?;
        let staged = group
            .pending_commit()
            .ok_or(ConversationError::MembershipUpdateFailed)?;
        ensure_staged_roster(staged, &added, &removed_indices)?;
        let commit = serialize_message(&commit)?;
        let welcome = welcome
            .map(|message| serialize_message(&message))
            .transpose()?
            .unwrap_or_default();
        Ok((commit, welcome))
    }

    /// Export the post-commit ratchet tree and epoch of the own staged Commit.
    ///
    /// Welcome recipients need the tree of the epoch the Commit creates, which
    /// OpenMLS exposes from the staged diff applied to the current tree.
    fn staged_tree_and_epoch(&self, group: &MlsGroup) -> Result<(Vec<u8>, u64), ConversationError> {
        let staged = group
            .pending_commit()
            .ok_or(ConversationError::PendingCommitUnavailable)?;
        let tree = staged
            .export_ratchet_tree(self._provider.crypto(), group.export_ratchet_tree())
            .map_err(|_| ConversationError::SerializationFailed)?
            .ok_or(ConversationError::PendingCommitUnavailable)?
            .tls_serialize_detached()
            .map_err(|_| ConversationError::SerializationFailed)?;
        Ok((tree, staged.epoch().as_u64()))
    }
}

fn conversation_join_config() -> MlsGroupJoinConfig {
    MlsGroupJoinConfig::builder()
        .wire_format_policy(PURE_CIPHERTEXT_WIRE_FORMAT_POLICY)
        .max_past_epochs(MAX_PAST_EPOCHS)
        .sender_ratchet_configuration(sender_ratchet_configuration())
        .build()
}

fn sender_ratchet_configuration() -> SenderRatchetConfiguration {
    SenderRatchetConfiguration::new(OUT_OF_ORDER_TOLERANCE, MAXIMUM_FORWARD_DISTANCE)
}

/// Clear an own staged Commit together with its by-value proposals.
fn clear_own_pending_commit(
    group: &mut MlsGroup,
    provider: &impl OpenMlsProvider,
) -> Result<(), ConversationError> {
    if group.pending_commit().is_none() && group.pending_proposals().next().is_none() {
        return Ok(());
    }
    group
        .clear_pending_commit(provider.storage())
        .map_err(|_| ConversationError::StorageUnavailable)?;
    group
        .clear_pending_proposals(provider.storage())
        .map_err(|_| ConversationError::StorageUnavailable)
}

fn ensure_staged_roster(
    staged: &StagedCommit,
    added: &HashSet<Uuid>,
    removed_indices: &HashSet<LeafNodeIndex>,
) -> Result<(), ConversationError> {
    let staged_added = staged
        .add_proposals()
        .map(|proposal| {
            credential_device_id(
                proposal
                    .add_proposal()
                    .key_package()
                    .leaf_node()
                    .credential()
                    .serialized_content(),
            )
        })
        .collect::<Result<HashSet<_>, _>>()?;
    let staged_removed = staged
        .remove_proposals()
        .map(|proposal| proposal.remove_proposal().removed())
        .collect::<HashSet<_>>();
    if staged_added != *added
        || staged_removed != *removed_indices
        || staged.update_proposals().next().is_some()
        || staged.psk_proposals().next().is_some()
    {
        return Err(ConversationError::MembershipUpdateFailed);
    }
    Ok(())
}

fn serialize_message(message: &MlsMessageOut) -> Result<Vec<u8>, ConversationError> {
    message
        .tls_serialize_detached()
        .map_err(|_| ConversationError::SerializationFailed)
}

fn parse_desired_device_ids(values: &[String]) -> Result<HashSet<Uuid>, ConversationError> {
    if values.is_empty() || values.len() > MAX_ADD_MEMBERS + 1 {
        return Err(ConversationError::MembershipUpdateFailed);
    }
    let desired = values
        .iter()
        .map(|value| canonical_uuid(value, ConversationError::MembershipUpdateFailed))
        .collect::<Result<HashSet<_>, _>>()?;
    if desired.len() != values.len() {
        return Err(ConversationError::MembershipUpdateFailed);
    }
    Ok(desired)
}

fn credential_device_id(identity: &[u8]) -> Result<Uuid, ConversationError> {
    if identity.len() != CREDENTIAL_IDENTITY_LENGTH || identity[0] != CREDENTIAL_SCHEMA_VERSION {
        return Err(ConversationError::MembershipUpdateFailed);
    }
    Uuid::from_slice(&identity[17..33]).map_err(|_| ConversationError::MembershipUpdateFailed)
}

fn ensure_group_roster(group: &MlsGroup, desired: &HashSet<Uuid>) -> Result<(), ConversationError> {
    let actual = group
        .members()
        .map(|member| credential_device_id(member.credential.serialized_content()))
        .collect::<Result<HashSet<_>, _>>()?;
    if actual != *desired {
        return Err(ConversationError::MembershipUpdateFailed);
    }
    Ok(())
}

fn canonical_uuid(value: &str, error: ConversationError) -> Result<Uuid, ConversationError> {
    let parsed = Uuid::parse_str(value).map_err(|_| error)?;
    if parsed.hyphenated().to_string() != value {
        return Err(error);
    }
    Ok(parsed)
}

fn canonical_group_id(conversation_id: &str) -> Result<GroupId, ConversationError> {
    let id = canonical_uuid(conversation_id, ConversationError::InvalidConversationId)?;
    Ok(GroupId::from_slice(id.as_bytes()))
}

fn application_aad(
    conversation_id: &str,
    client_message_id: &str,
) -> Result<Vec<u8>, ConversationError> {
    let conversation = canonical_uuid(conversation_id, ConversationError::InvalidConversationId)?;
    let message = canonical_uuid(client_message_id, ConversationError::InvalidMessageId)?;
    let mut aad = Vec::with_capacity(APPLICATION_AAD_LABEL.len() + 32);
    aad.extend_from_slice(APPLICATION_AAD_LABEL);
    aad.extend_from_slice(conversation.as_bytes());
    aad.extend_from_slice(message.as_bytes());
    Ok(aad)
}

fn parse_key_package(
    provider: &impl OpenMlsProvider,
    serialized: &[u8],
) -> Result<KeyPackage, ConversationError> {
    if serialized.is_empty() || serialized.len() > MAX_WIRE_BYTES {
        return Err(ConversationError::InvalidKeyPackage);
    }
    let mut input = serialized;
    let package = KeyPackageIn::tls_deserialize(&mut input)
        .map_err(|_| ConversationError::InvalidKeyPackage)?
        .validate(provider.crypto(), ProtocolVersion::Mls10)
        .map_err(|_| ConversationError::InvalidKeyPackage)?;
    if !input.is_empty() || package.ciphersuite() != CIPHERSUITE {
        return Err(ConversationError::InvalidKeyPackage);
    }
    Ok(package)
}

fn parse_message(
    serialized: &[u8],
    error: ConversationError,
) -> Result<MlsMessageIn, ConversationError> {
    if serialized.is_empty() || serialized.len() > MAX_WIRE_BYTES {
        return Err(error);
    }
    let mut input = serialized;
    let message = MlsMessageIn::tls_deserialize(&mut input).map_err(|_| error)?;
    if !input.is_empty() {
        return Err(error);
    }
    Ok(message)
}

fn parse_ratchet_tree(serialized: &[u8]) -> Result<RatchetTreeIn, ConversationError> {
    if serialized.is_empty() || serialized.len() > MAX_WIRE_BYTES {
        return Err(ConversationError::InvalidRatchetTree);
    }
    let mut input = serialized;
    let tree = RatchetTreeIn::tls_deserialize(&mut input)
        .map_err(|_| ConversationError::InvalidRatchetTree)?;
    if !input.is_empty() {
        return Err(ConversationError::InvalidRatchetTree);
    }
    Ok(tree)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALICE_USER: &str = "1b0a32e8-144f-4f60-bcb6-112f71bd5316";
    const ALICE_DEVICE: &str = "50d6b08a-84ae-4bd7-829a-f40f38e9a2c1";
    const BOB_USER: &str = "abfef0af-10d0-4655-b4c7-84b3b418e4b7";
    const BOB_DEVICE: &str = "d44483ee-2c69-4eef-aeba-5ce92bc9181d";
    const CHARLIE_USER: &str = "f26cf4db-07c7-41c5-9925-01da4a7f7b22";
    const CHARLIE_DEVICE: &str = "47782869-4399-4534-9202-ae53bed6a0fa";
    const CONVERSATION: &str = "f6a5941b-c417-4e50-a69c-9a30bd7ed28c";
    const MESSAGE_ONE: &str = "538998bb-1943-4cf3-beb1-8b87cadf0fc1";
    const MESSAGE_TWO: &str = "784ace60-fba9-445d-b1e4-df34d56ad053";

    fn joined_pair() -> (DeviceBootstrap, DeviceBootstrap) {
        let mut alice = DeviceBootstrap::generate(ALICE_USER, ALICE_DEVICE).unwrap();
        let mut bob = DeviceBootstrap::generate(BOB_USER, BOB_DEVICE).unwrap();
        assert_eq!(alice.create_conversation(CONVERSATION).unwrap(), 0);
        let added = alice
            .add_members_and_merge(CONVERSATION, &[bob.key_package().to_vec()])
            .unwrap();
        assert_eq!(added.epoch, 1);
        assert!(!added.commit.is_empty());
        assert_eq!(
            bob.join_conversation(CONVERSATION, &added.welcome, &added.ratchet_tree)
                .unwrap(),
            1,
        );
        (alice, bob)
    }

    #[test]
    fn conversation_inspection_is_public_canonical_and_handles_missing_group() {
        let missing = DeviceBootstrap::generate(ALICE_USER, ALICE_DEVICE).unwrap();
        assert_eq!(missing.inspect_conversation(CONVERSATION).unwrap(), None);

        let (alice, bob) = joined_pair();
        let mut expected = vec![ALICE_DEVICE.to_owned(), BOB_DEVICE.to_owned()];
        expected.sort();
        assert_eq!(
            alice.inspect_conversation(CONVERSATION).unwrap(),
            Some(LocalConversationState {
                epoch: 1,
                device_ids: expected.clone(),
            }),
        );
        assert_eq!(
            bob.inspect_conversation(CONVERSATION).unwrap(),
            Some(LocalConversationState {
                epoch: 1,
                device_ids: expected,
            }),
        );
    }

    #[test]
    fn alice_and_bob_exchange_ciphertext_with_exact_outer_aad() {
        let (mut alice, mut bob) = joined_pair();
        let protected = alice
            .protect_application_message(CONVERSATION, MESSAGE_ONE, b"hello bob")
            .unwrap();
        assert_eq!(protected.epoch, 1);
        assert!(!protected
            .ciphertext
            .windows(9)
            .any(|part| part == b"hello bob"));
        assert_eq!(
            bob.unprotect_application_message(CONVERSATION, MESSAGE_ONE, &protected.ciphertext,)
                .unwrap(),
            b"hello bob",
        );
    }

    #[test]
    fn receiver_tolerates_the_bounded_hidden_history_relay_generation_gap() {
        let (mut alice, mut bob) = joined_pair();
        for index in 1..=20 {
            let relay_chunk_id = format!("00000000-0000-4000-8000-{index:012}");
            alice
                .protect_application_message(
                    CONVERSATION,
                    &relay_chunk_id,
                    b"opaque history relay chunk",
                )
                .unwrap();
        }
        let visible = alice
            .protect_application_message(CONVERSATION, MESSAGE_TWO, b"visible after relay")
            .unwrap();
        assert_eq!(
            bob.unprotect_application_message(CONVERSATION, MESSAGE_TWO, &visible.ciphertext)
                .unwrap(),
            b"visible after relay",
        );
    }

    #[test]
    fn wrong_message_routing_aad_fails_closed() {
        let (mut alice, mut bob) = joined_pair();
        let protected = alice
            .protect_application_message(CONVERSATION, MESSAGE_ONE, b"bound payload")
            .unwrap();
        assert_eq!(
            bob.unprotect_application_message(CONVERSATION, MESSAGE_TWO, &protected.ciphertext,),
            Err(ConversationError::AadMismatch),
        );
    }

    #[test]
    fn sealed_snapshot_restores_group_and_sender_ratchet_state() {
        let (mut alice, bob) = joined_pair();
        let first = alice
            .protect_application_message(CONVERSATION, MESSAGE_ONE, b"first")
            .unwrap();
        let alice_snapshot = alice.snapshot_for_sealing(9).unwrap();
        let bob_snapshot = bob.snapshot_for_sealing(4).unwrap();
        let (mut restored_alice, alice_revision) = DeviceBootstrap::restore_from_unsealed_snapshot(
            &alice_snapshot,
            ALICE_USER,
            ALICE_DEVICE,
        )
        .unwrap();
        let (mut restored_bob, bob_revision) =
            DeviceBootstrap::restore_from_unsealed_snapshot(&bob_snapshot, BOB_USER, BOB_DEVICE)
                .unwrap();
        assert_eq!((alice_revision, bob_revision), (9, 4));
        assert_eq!(
            restored_bob
                .unprotect_application_message(CONVERSATION, MESSAGE_ONE, &first.ciphertext)
                .unwrap(),
            b"first",
        );
        let second = restored_alice
            .protect_application_message(CONVERSATION, MESSAGE_TWO, b"after restore")
            .unwrap();
        assert_eq!(
            restored_bob
                .unprotect_application_message(CONVERSATION, MESSAGE_TWO, &second.ciphertext)
                .unwrap(),
            b"after restore",
        );
        let bob_after_receive = restored_bob.snapshot_for_sealing(5).unwrap();
        let (mut twice_restored_bob, revision) = DeviceBootstrap::restore_from_unsealed_snapshot(
            &bob_after_receive,
            BOB_USER,
            BOB_DEVICE,
        )
        .unwrap();
        assert_eq!(revision, 5);
        assert_eq!(
            twice_restored_bob.unprotect_application_message(
                CONVERSATION,
                MESSAGE_TWO,
                &second.ciphertext,
            ),
            Err(ConversationError::InvalidApplicationMessage),
        );
    }

    #[test]
    fn rejects_trailing_or_wrong_group_welcome_data() {
        let mut alice = DeviceBootstrap::generate(ALICE_USER, ALICE_DEVICE).unwrap();
        let mut bob = DeviceBootstrap::generate(BOB_USER, BOB_DEVICE).unwrap();
        alice.create_conversation(CONVERSATION).unwrap();
        let added = alice
            .add_members_and_merge(CONVERSATION, &[bob.key_package().to_vec()])
            .unwrap();
        let mut trailing = added.welcome.clone();
        trailing.push(0);
        assert_eq!(
            bob.join_conversation(CONVERSATION, &trailing, &added.ratchet_tree),
            Err(ConversationError::InvalidWelcome),
        );
        assert_eq!(
            bob.join_conversation(MESSAGE_ONE, &added.welcome, &added.ratchet_tree),
            Err(ConversationError::InvalidWelcome),
        );
    }

    #[test]
    fn roster_commit_adds_and_removes_leaves_without_recreating_the_group() {
        let (mut alice, mut bob) = joined_pair();
        let mut charlie = DeviceBootstrap::generate(CHARLIE_USER, CHARLIE_DEVICE).unwrap();
        let with_charlie = vec![
            ALICE_DEVICE.to_owned(),
            BOB_DEVICE.to_owned(),
            CHARLIE_DEVICE.to_owned(),
        ];
        let added = alice
            .update_members_and_merge(
                CONVERSATION,
                &with_charlie,
                &[charlie.key_package().to_vec()],
            )
            .unwrap();
        assert_eq!(added.epoch, 2);
        assert!(!added.welcome.is_empty());
        assert_eq!(
            bob.apply_commit_and_merge(CONVERSATION, &added.commit, &with_charlie)
                .unwrap(),
            2,
        );
        assert_eq!(
            charlie
                .join_conversation(CONVERSATION, &added.welcome, &added.ratchet_tree)
                .unwrap(),
            2,
        );
        assert_eq!(
            bob.apply_commit_and_merge(CONVERSATION, &added.commit, &with_charlie),
            Err(ConversationError::MembershipUpdateFailed),
        );

        let without_bob = vec![ALICE_DEVICE.to_owned(), CHARLIE_DEVICE.to_owned()];
        let removed = alice
            .update_members_and_merge(CONVERSATION, &without_bob, &[])
            .unwrap();
        assert_eq!(removed.epoch, 3);
        assert!(removed.welcome.is_empty());
        assert_eq!(
            charlie
                .apply_commit_and_merge(CONVERSATION, &removed.commit, &without_bob)
                .unwrap(),
            3,
        );
        let future = alice
            .protect_application_message(CONVERSATION, MESSAGE_TWO, b"future epoch")
            .unwrap();
        assert_eq!(
            charlie
                .unprotect_application_message(CONVERSATION, MESSAGE_TWO, &future.ciphertext)
                .unwrap(),
            b"future epoch",
        );
        assert_eq!(
            bob.unprotect_application_message(CONVERSATION, MESSAGE_TWO, &future.ciphertext),
            Err(ConversationError::MessageKeysUnavailable),
        );

        let bob_rejoin_package = bob.generate_key_packages(1).unwrap().remove(0);
        let restored_roster = vec![
            ALICE_DEVICE.to_owned(),
            BOB_DEVICE.to_owned(),
            CHARLIE_DEVICE.to_owned(),
        ];
        let readded = alice
            .update_members_and_merge(CONVERSATION, &restored_roster, &[bob_rejoin_package])
            .unwrap();
        assert_eq!(readded.epoch, 4);
        assert_eq!(
            charlie
                .apply_commit_and_merge(CONVERSATION, &readded.commit, &restored_roster)
                .unwrap(),
            4,
        );
        assert_eq!(
            bob.rejoin_conversation(CONVERSATION, &readded.welcome, &readded.ratchet_tree)
                .unwrap(),
            4,
        );
        let after_rejoin = alice
            .protect_application_message(CONVERSATION, MESSAGE_ONE, b"after rejoin")
            .unwrap();
        assert_eq!(
            bob.unprotect_application_message(CONVERSATION, MESSAGE_ONE, &after_rejoin.ciphertext,)
                .unwrap(),
            b"after rejoin",
        );
    }

    #[test]
    fn unread_previous_epoch_survives_roster_commit_and_sealed_reload() {
        let (mut alice, mut bob) = joined_pair();
        let unread = alice
            .protect_application_message(CONVERSATION, MESSAGE_ONE, b"unread before logout")
            .unwrap();
        assert_eq!(unread.epoch, 1);

        let charlie = DeviceBootstrap::generate(CHARLIE_USER, CHARLIE_DEVICE).unwrap();
        let roster = vec![
            ALICE_DEVICE.to_owned(),
            BOB_DEVICE.to_owned(),
            CHARLIE_DEVICE.to_owned(),
        ];
        let update = alice
            .update_members_and_merge(CONVERSATION, &roster, &[charlie.key_package().to_vec()])
            .unwrap();
        assert_eq!(
            bob.apply_commit_and_merge(CONVERSATION, &update.commit, &roster)
                .unwrap(),
            2,
        );

        let snapshot = bob.snapshot_for_sealing(12).unwrap();
        let (mut restored, revision) =
            DeviceBootstrap::restore_from_unsealed_snapshot(&snapshot, BOB_USER, BOB_DEVICE)
                .unwrap();
        assert_eq!(revision, 12);
        assert_eq!(
            restored
                .unprotect_application_message(CONVERSATION, MESSAGE_ONE, &unread.ciphertext)
                .unwrap(),
            b"unread before logout",
        );
    }

    fn message_id(index: usize) -> String {
        format!("00000000-0000-4000-8000-{index:012}")
    }

    fn stored_group(device: &DeviceBootstrap) -> MlsGroup {
        MlsGroup::load(
            device._provider.storage(),
            &canonical_group_id(CONVERSATION).unwrap(),
        )
        .unwrap()
        .unwrap()
    }

    fn largest_storage_value(device: &DeviceBootstrap) -> usize {
        device
            ._provider
            .storage()
            .values
            .read()
            .unwrap()
            .values()
            .map(Vec::len)
            .max()
            .unwrap_or(0)
    }

    /// Recreate the state written by provider builds before the ratchet
    /// window policy: OpenMLS default sender ratchet and no past epochs.
    fn legacy_joined_pair() -> (DeviceBootstrap, DeviceBootstrap) {
        let alice = DeviceBootstrap::generate(ALICE_USER, ALICE_DEVICE).unwrap();
        let bob = DeviceBootstrap::generate(BOB_USER, BOB_DEVICE).unwrap();
        let mut group = MlsGroup::builder()
            .with_group_id(canonical_group_id(CONVERSATION).unwrap())
            .ciphersuite(CIPHERSUITE)
            .with_wire_format_policy(PURE_CIPHERTEXT_WIRE_FORMAT_POLICY)
            .build(&alice._provider, &alice.signer, alice.credential.clone())
            .unwrap();
        let bob_package = parse_key_package(&alice._provider, bob.key_package()).unwrap();
        let (_, welcome, _) = group
            .add_members(&alice._provider, &alice.signer, &[bob_package])
            .unwrap();
        group.merge_pending_commit(&alice._provider).unwrap();
        let tree = group
            .export_ratchet_tree()
            .tls_serialize_detached()
            .unwrap();
        let welcome = match parse_message(
            &welcome.tls_serialize_detached().unwrap(),
            ConversationError::InvalidWelcome,
        )
        .unwrap()
        .extract()
        {
            MlsMessageBodyIn::Welcome(welcome) => welcome,
            _ => unreachable!(),
        };
        let legacy_join = MlsGroupJoinConfig::builder()
            .wire_format_policy(PURE_CIPHERTEXT_WIRE_FORMAT_POLICY)
            .build();
        StagedWelcome::build_from_welcome(&bob._provider, &legacy_join, welcome)
            .unwrap()
            .with_ratchet_tree(parse_ratchet_tree(&tree).unwrap())
            .build()
            .unwrap()
            .into_group(&bob._provider)
            .unwrap();
        (alice, bob)
    }

    #[test]
    fn new_groups_persist_the_current_join_policy() {
        let (alice, bob) = joined_pair();
        assert_eq!(
            stored_group(&alice).configuration(),
            &conversation_join_config()
        );
        assert_eq!(
            stored_group(&bob).configuration(),
            &conversation_join_config()
        );
        assert_eq!(
            conversation_join_config()
                .sender_ratchet_configuration()
                .out_of_order_tolerance(),
            OUT_OF_ORDER_TOLERANCE,
        );
    }

    #[test]
    fn out_of_order_window_keeps_skipped_keys_inside_tolerance() {
        let (mut alice, mut bob) = joined_pair();
        // Generation T + 1 is decrypted first; generations 2..=T stay in the
        // window and generations 0..=1 are beyond it.
        let total = OUT_OF_ORDER_TOLERANCE as usize + 2;
        let messages = (0..total)
            .map(|index| {
                alice
                    .protect_application_message(CONVERSATION, &message_id(index), b"page")
                    .unwrap()
                    .ciphertext
            })
            .collect::<Vec<_>>();
        let newest = total - 1;
        bob.unprotect_application_message(CONVERSATION, &message_id(newest), &messages[newest])
            .unwrap();
        for index in (2..newest).rev() {
            assert_eq!(
                bob.unprotect_application_message(
                    CONVERSATION,
                    &message_id(index),
                    &messages[index],
                )
                .unwrap(),
                b"page",
                "generation {index} must remain decryptable",
            );
        }
        for index in [0, 1] {
            assert_eq!(
                bob.unprotect_application_message(
                    CONVERSATION,
                    &message_id(index),
                    &messages[index],
                ),
                Err(ConversationError::MessageKeysUnavailable),
            );
        }
    }

    #[test]
    fn a_full_skipped_window_stays_far_below_the_storage_bounds() {
        let (mut alice, mut bob) = joined_pair();
        let total = OUT_OF_ORDER_TOLERANCE as usize + 1;
        let mut newest = Vec::new();
        for index in 0..total {
            newest = alice
                .protect_application_message(CONVERSATION, &message_id(index), b"skipped")
                .unwrap()
                .ciphertext;
        }
        bob.unprotect_application_message(CONVERSATION, &message_id(total - 1), &newest)
            .unwrap();
        // Measured ~150 KB for 1000 retained skipped keys of one sender.
        assert!(largest_storage_value(&bob) < crate::snapshot::MAX_STORAGE_VALUE_BYTES / 16);
        assert!(
            bob.snapshot_for_sealing(1).unwrap().len() < crate::snapshot::MAX_SNAPSHOT_BYTES / 128
        );
    }

    #[test]
    fn legacy_group_config_is_upgraded_by_the_next_state_change_only() {
        let (mut alice, mut bob) = legacy_joined_pair();
        assert_eq!(
            stored_group(&bob)
                .configuration()
                .sender_ratchet_configuration()
                .out_of_order_tolerance(),
            5,
        );
        let messages = (0..12)
            .map(|index| {
                alice
                    .protect_application_message(CONVERSATION, &message_id(index), b"legacy")
                    .unwrap()
                    .ciphertext
            })
            .collect::<Vec<_>>();
        bob.inspect_conversation(CONVERSATION).unwrap().unwrap();
        assert_ne!(
            stored_group(&bob).configuration(),
            &conversation_join_config()
        );

        bob.unprotect_application_message(CONVERSATION, &message_id(11), &messages[11])
            .unwrap();
        assert_eq!(
            stored_group(&bob).configuration(),
            &conversation_join_config()
        );
        for (index, ciphertext) in messages.iter().enumerate().take(11) {
            assert_eq!(
                bob.unprotect_application_message(CONVERSATION, &message_id(index), ciphertext)
                    .unwrap(),
                b"legacy",
            );
        }
        let snapshot = bob.snapshot_for_sealing(3).unwrap();
        let (restored, _) =
            DeviceBootstrap::restore_from_unsealed_snapshot(&snapshot, BOB_USER, BOB_DEVICE)
                .unwrap();
        assert_eq!(
            stored_group(&restored).configuration(),
            &conversation_join_config()
        );
    }

    #[test]
    fn staged_update_confirms_to_the_advertised_epoch_and_tree() {
        let (mut alice, mut bob) = joined_pair();
        let mut charlie = DeviceBootstrap::generate(CHARLIE_USER, CHARLIE_DEVICE).unwrap();
        let roster = vec![
            ALICE_DEVICE.to_owned(),
            BOB_DEVICE.to_owned(),
            CHARLIE_DEVICE.to_owned(),
        ];
        let staged = alice
            .stage_members_update(CONVERSATION, &roster, &[charlie.key_package().to_vec()])
            .unwrap();
        assert_eq!(staged.epoch, 2);
        assert!(!staged.welcome.is_empty());
        assert_eq!(
            alice
                .inspect_conversation(CONVERSATION)
                .unwrap()
                .unwrap()
                .epoch,
            1
        );
        assert_eq!(
            alice.stage_members_update(CONVERSATION, &roster, &[]),
            Err(ConversationError::PendingCommitExists),
        );

        // Current-epoch traffic keeps working while the Commit is pending.
        let current = bob
            .protect_application_message(CONVERSATION, MESSAGE_ONE, b"while pending")
            .unwrap();
        assert_eq!(current.epoch, 1);
        assert_eq!(
            alice
                .unprotect_application_message(CONVERSATION, MESSAGE_ONE, &current.ciphertext)
                .unwrap(),
            b"while pending",
        );

        // The advertised tree is the post-commit tree a new leaf needs.
        assert_eq!(
            charlie
                .join_conversation(CONVERSATION, &staged.welcome, &staged.ratchet_tree)
                .unwrap(),
            2,
        );
        assert_eq!(
            bob.apply_commit_and_merge(CONVERSATION, &staged.commit, &roster)
                .unwrap(),
            2,
        );
        assert_eq!(
            alice.confirm_pending_commit(CONVERSATION, 3),
            Err(ConversationError::PendingCommitUnavailable),
        );
        assert_eq!(alice.confirm_pending_commit(CONVERSATION, 2).unwrap(), 2);
        assert_eq!(alice.confirm_pending_commit(CONVERSATION, 2).unwrap(), 2);
        assert_eq!(
            alice.confirm_pending_commit(CONVERSATION, 3),
            Err(ConversationError::PendingCommitUnavailable),
        );
        assert_eq!(
            stored_group(&alice)
                .export_ratchet_tree()
                .tls_serialize_detached()
                .unwrap(),
            staged.ratchet_tree,
        );

        let after = alice
            .protect_application_message(CONVERSATION, MESSAGE_TWO, b"after confirm")
            .unwrap();
        assert_eq!(after.epoch, 2);
        for receiver in [&mut bob, &mut charlie] {
            assert_eq!(
                receiver
                    .unprotect_application_message(CONVERSATION, MESSAGE_TWO, &after.ciphertext)
                    .unwrap(),
                b"after confirm",
            );
        }
    }

    #[test]
    fn staged_initial_group_confirms_or_is_deleted_by_discard() {
        let mut alice = DeviceBootstrap::generate(ALICE_USER, ALICE_DEVICE).unwrap();
        let mut bob = DeviceBootstrap::generate(BOB_USER, BOB_DEVICE).unwrap();
        let staged = alice
            .stage_initial_members(CONVERSATION, &[bob.key_package().to_vec()])
            .unwrap();
        assert_eq!(staged.epoch, 1);
        assert_eq!(
            alice
                .inspect_conversation(CONVERSATION)
                .unwrap()
                .unwrap()
                .epoch,
            0
        );
        assert_eq!(
            alice.stage_initial_members(CONVERSATION, &[bob.key_package().to_vec()]),
            Err(ConversationError::GroupAlreadyExists),
        );

        // Superseded before the server accepted it: nothing local survives.
        alice.discard_pending_commit(CONVERSATION).unwrap();
        assert_eq!(alice.inspect_conversation(CONVERSATION).unwrap(), None);
        alice.discard_pending_commit(CONVERSATION).unwrap();

        let bob_package = bob.generate_key_packages(1).unwrap().remove(0);
        let staged = alice
            .stage_initial_members(CONVERSATION, &[bob_package])
            .unwrap();
        assert_eq!(
            bob.join_conversation(CONVERSATION, &staged.welcome, &staged.ratchet_tree)
                .unwrap(),
            1,
        );
        assert_eq!(alice.confirm_pending_commit(CONVERSATION, 1).unwrap(), 1);
        let message = alice
            .protect_application_message(CONVERSATION, MESSAGE_ONE, b"first epoch")
            .unwrap();
        assert_eq!(
            bob.unprotect_application_message(CONVERSATION, MESSAGE_ONE, &message.ciphertext)
                .unwrap(),
            b"first epoch",
        );
        // A real group is never deleted by a stray discard.
        alice.discard_pending_commit(CONVERSATION).unwrap();
        assert_eq!(
            alice
                .inspect_conversation(CONVERSATION)
                .unwrap()
                .unwrap()
                .epoch,
            1
        );
    }

    #[test]
    fn superseded_staged_commit_never_forks_the_coordinator() {
        for explicit_discard in [false, true] {
            let (mut alice, mut bob) = joined_pair();
            let mut charlie = DeviceBootstrap::generate(CHARLIE_USER, CHARLIE_DEVICE).unwrap();
            let competitor_package = charlie.generate_key_packages(1).unwrap().remove(0);
            let roster = vec![
                ALICE_DEVICE.to_owned(),
                BOB_DEVICE.to_owned(),
                CHARLIE_DEVICE.to_owned(),
            ];
            alice
                .stage_members_update(CONVERSATION, &roster, &[charlie.key_package().to_vec()])
                .unwrap();
            // The delivery service orders Bob's Commit for the same epoch.
            let accepted = bob
                .update_members_and_merge(CONVERSATION, &roster, &[competitor_package])
                .unwrap();
            if explicit_discard {
                alice.discard_pending_commit(CONVERSATION).unwrap();
                assert_eq!(
                    alice
                        .inspect_conversation(CONVERSATION)
                        .unwrap()
                        .unwrap()
                        .epoch,
                    1
                );
            }
            assert_eq!(
                alice
                    .apply_commit_and_merge(CONVERSATION, &accepted.commit, &roster)
                    .unwrap(),
                2,
            );
            assert_eq!(
                charlie
                    .join_conversation(CONVERSATION, &accepted.welcome, &accepted.ratchet_tree)
                    .unwrap(),
                2,
            );
            let message = bob
                .protect_application_message(CONVERSATION, MESSAGE_ONE, b"winner epoch")
                .unwrap();
            assert_eq!(
                alice
                    .unprotect_application_message(CONVERSATION, MESSAGE_ONE, &message.ciphertext)
                    .unwrap(),
                b"winner epoch",
            );

            // No stale proposal leaks into Alice's next Commit.
            let without_charlie = vec![ALICE_DEVICE.to_owned(), BOB_DEVICE.to_owned()];
            let next = alice
                .stage_members_update(CONVERSATION, &without_charlie, &[])
                .unwrap();
            assert_eq!(
                bob.apply_commit_and_merge(CONVERSATION, &next.commit, &without_charlie)
                    .unwrap(),
                3,
            );
            assert_eq!(alice.confirm_pending_commit(CONVERSATION, 3).unwrap(), 3);
            let after = alice
                .protect_application_message(CONVERSATION, MESSAGE_TWO, b"next epoch")
                .unwrap();
            assert_eq!(
                bob.unprotect_application_message(CONVERSATION, MESSAGE_TWO, &after.ciphertext)
                    .unwrap(),
                b"next epoch",
            );
        }
    }

    #[test]
    fn discarded_update_can_be_restaged_with_a_fresh_package() {
        let (mut alice, mut bob) = joined_pair();
        let mut charlie = DeviceBootstrap::generate(CHARLIE_USER, CHARLIE_DEVICE).unwrap();
        let roster = vec![
            ALICE_DEVICE.to_owned(),
            BOB_DEVICE.to_owned(),
            CHARLIE_DEVICE.to_owned(),
        ];
        alice
            .stage_members_update(CONVERSATION, &roster, &[charlie.key_package().to_vec()])
            .unwrap();
        alice.discard_pending_commit(CONVERSATION).unwrap();
        alice.discard_pending_commit(CONVERSATION).unwrap();
        // Proposals were cleared too, so current-epoch sending works again.
        let current = alice
            .protect_application_message(CONVERSATION, MESSAGE_ONE, b"after discard")
            .unwrap();
        assert_eq!(current.epoch, 1);
        assert_eq!(
            bob.unprotect_application_message(CONVERSATION, MESSAGE_ONE, &current.ciphertext)
                .unwrap(),
            b"after discard",
        );
        let fresh = charlie.generate_key_packages(1).unwrap().remove(0);
        let staged = alice
            .stage_members_update(CONVERSATION, &roster, &[fresh])
            .unwrap();
        assert_eq!(staged.epoch, 2);
        assert_eq!(
            bob.apply_commit_and_merge(CONVERSATION, &staged.commit, &roster)
                .unwrap(),
            2,
        );
        assert_eq!(
            charlie
                .join_conversation(CONVERSATION, &staged.welcome, &staged.ratchet_tree)
                .unwrap(),
            2,
        );
        assert_eq!(alice.confirm_pending_commit(CONVERSATION, 2).unwrap(), 2);
    }

    #[test]
    fn pending_commit_survives_sealed_snapshot_restore() {
        for confirm in [true, false] {
            let (mut alice, mut bob) = joined_pair();
            let charlie = DeviceBootstrap::generate(CHARLIE_USER, CHARLIE_DEVICE).unwrap();
            let roster = vec![
                ALICE_DEVICE.to_owned(),
                BOB_DEVICE.to_owned(),
                CHARLIE_DEVICE.to_owned(),
            ];
            let staged = alice
                .stage_members_update(CONVERSATION, &roster, &[charlie.key_package().to_vec()])
                .unwrap();
            let snapshot = alice.snapshot_for_sealing(7).unwrap();
            let (mut restored, revision) = DeviceBootstrap::restore_from_unsealed_snapshot(
                &snapshot,
                ALICE_USER,
                ALICE_DEVICE,
            )
            .unwrap();
            assert_eq!(revision, 7);
            assert!(stored_group(&restored).pending_commit().is_some());
            let two = vec![ALICE_DEVICE.to_owned(), BOB_DEVICE.to_owned()];
            if confirm {
                assert_eq!(restored.confirm_pending_commit(CONVERSATION, 2).unwrap(), 2);
                bob.apply_commit_and_merge(CONVERSATION, &staged.commit, &roster)
                    .unwrap();
            } else {
                restored.discard_pending_commit(CONVERSATION).unwrap();
                let state = restored
                    .inspect_conversation(CONVERSATION)
                    .unwrap()
                    .unwrap();
                assert_eq!(state.epoch, 1);
                let mut expected = two.clone();
                expected.sort();
                assert_eq!(state.device_ids, expected);
            }
            let message = restored
                .protect_application_message(CONVERSATION, MESSAGE_TWO, b"restored coordinator")
                .unwrap();
            assert_eq!(message.epoch, if confirm { 2 } else { 1 });
            assert_eq!(
                bob.unprotect_application_message(CONVERSATION, MESSAGE_TWO, &message.ciphertext)
                    .unwrap(),
                b"restored coordinator",
            );
        }
    }
}
