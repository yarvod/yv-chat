"""Link-based call room and guest access ORM models."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column

from messenger.infrastructure.persistence.models.base import Base


class CallRoomModel(Base):
    __tablename__ = "call_rooms"
    __table_args__ = (
        CheckConstraint("char_length(link_secret_hash) = 64", name="link_secret_hash_length"),
        CheckConstraint("link_version >= 1", name="link_version_positive"),
        CheckConstraint("max_participants BETWEEN 2 AND 4", name="max_participants_range"),
        CheckConstraint(
            "title IS NULL OR char_length(title) BETWEEN 1 AND 80",
            name="title_length",
        ),
        CheckConstraint("updated_at >= created_at", name="updated_after_created"),
        CheckConstraint(
            "expires_at IS NULL OR expires_at > created_at",
            name="expires_after_created",
        ),
        Index("ix_call_rooms_owner_created", "owner_user_id", "created_at"),
        Index("ix_call_rooms_expires_at", "expires_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    owner_user_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    title: Mapped[str | None] = mapped_column(String(80), nullable=True)
    link_secret_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    link_version: Mapped[int] = mapped_column(Integer, nullable=False)
    max_participants: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class CallRoomGuestModel(Base):
    __tablename__ = "call_room_guests"
    __table_args__ = (
        CheckConstraint("char_length(access_hash) = 64", name="access_hash_length"),
        CheckConstraint(
            "char_length(display_name) BETWEEN 1 AND 40",
            name="display_name_length",
        ),
        CheckConstraint("link_version >= 1", name="link_version_positive"),
        CheckConstraint("expires_at > created_at", name="expires_after_created"),
        CheckConstraint(
            "admitted_at IS NULL OR admitted_at >= created_at",
            name="admitted_after_created",
        ),
        CheckConstraint(
            "revoked_at IS NULL OR revoked_at >= created_at",
            name="revoked_after_created",
        ),
        Index("ix_call_room_guests_room_created", "room_id", "created_at"),
        Index("ix_call_room_guests_expires_at", "expires_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    room_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("call_rooms.id", ondelete="CASCADE"),
        nullable=False,
    )
    access_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    display_name: Mapped[str] = mapped_column(String(40), nullable=False)
    link_version: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    admitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
