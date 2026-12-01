"""Add link-based call rooms and bounded guest access.

Revision ID: 0031_call_rooms
Revises: 0030_year_retention
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0031_call_rooms"
down_revision: str | None = "0030_year_retention"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "call_rooms",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("owner_user_id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.String(length=80), nullable=True),
        sa.Column("link_secret_hash", sa.String(length=64), nullable=False),
        sa.Column("link_version", sa.Integer(), nullable=False),
        sa.Column("max_participants", sa.SmallInteger(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "char_length(link_secret_hash) = 64",
            name=op.f("ck_call_rooms_link_secret_hash_length"),
        ),
        sa.CheckConstraint("link_version >= 1", name=op.f("ck_call_rooms_link_version_positive")),
        sa.CheckConstraint(
            "max_participants BETWEEN 2 AND 4",
            name=op.f("ck_call_rooms_max_participants_range"),
        ),
        sa.CheckConstraint(
            "title IS NULL OR char_length(title) BETWEEN 1 AND 80",
            name=op.f("ck_call_rooms_title_length"),
        ),
        sa.CheckConstraint(
            "updated_at >= created_at",
            name=op.f("ck_call_rooms_updated_after_created"),
        ),
        sa.CheckConstraint(
            "expires_at IS NULL OR expires_at > created_at",
            name=op.f("ck_call_rooms_expires_after_created"),
        ),
        sa.ForeignKeyConstraint(
            ["owner_user_id"],
            ["users.id"],
            name=op.f("fk_call_rooms_owner_user_id_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_call_rooms")),
        sa.UniqueConstraint("link_secret_hash", name=op.f("uq_call_rooms_link_secret_hash")),
    )
    op.create_index(
        "ix_call_rooms_owner_created",
        "call_rooms",
        ["owner_user_id", "created_at"],
    )
    op.create_index("ix_call_rooms_expires_at", "call_rooms", ["expires_at"])

    op.create_table(
        "call_room_guests",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("room_id", sa.Uuid(), nullable=False),
        sa.Column("access_hash", sa.String(length=64), nullable=False),
        sa.Column("display_name", sa.String(length=40), nullable=False),
        sa.Column("link_version", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("admitted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "char_length(access_hash) = 64",
            name=op.f("ck_call_room_guests_access_hash_length"),
        ),
        sa.CheckConstraint(
            "char_length(display_name) BETWEEN 1 AND 40",
            name=op.f("ck_call_room_guests_display_name_length"),
        ),
        sa.CheckConstraint(
            "link_version >= 1",
            name=op.f("ck_call_room_guests_link_version_positive"),
        ),
        sa.CheckConstraint(
            "expires_at > created_at",
            name=op.f("ck_call_room_guests_expires_after_created"),
        ),
        sa.CheckConstraint(
            "admitted_at IS NULL OR admitted_at >= created_at",
            name=op.f("ck_call_room_guests_admitted_after_created"),
        ),
        sa.CheckConstraint(
            "revoked_at IS NULL OR revoked_at >= created_at",
            name=op.f("ck_call_room_guests_revoked_after_created"),
        ),
        sa.ForeignKeyConstraint(
            ["room_id"],
            ["call_rooms.id"],
            name=op.f("fk_call_room_guests_room_id_call_rooms"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_call_room_guests")),
        sa.UniqueConstraint("access_hash", name=op.f("uq_call_room_guests_access_hash")),
    )
    op.create_index(
        "ix_call_room_guests_room_created",
        "call_room_guests",
        ["room_id", "created_at"],
    )
    op.create_index("ix_call_room_guests_expires_at", "call_room_guests", ["expires_at"])


def downgrade() -> None:
    op.drop_index("ix_call_room_guests_expires_at", table_name="call_room_guests")
    op.drop_index("ix_call_room_guests_room_created", table_name="call_room_guests")
    op.drop_table("call_room_guests")
    op.drop_index("ix_call_rooms_expires_at", table_name="call_rooms")
    op.drop_index("ix_call_rooms_owner_created", table_name="call_rooms")
    op.drop_table("call_rooms")
