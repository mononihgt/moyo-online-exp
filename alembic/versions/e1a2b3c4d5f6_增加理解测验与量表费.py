"""增加理解测验与量表费

Revision ID: e1a2b3c4d5f6
Revises: d2f4a6b8c0e1
Create Date: 2026-11-17 09:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "e1a2b3c4d5f6"
down_revision: Union[str, None] = "d2f4a6b8c0e1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "instruction_versions",
        sa.Column(
            "comprehension_questions_json",
            sa.JSON(),
            nullable=False,
            server_default=sa.text("'[]'"),
        ),
    )
    op.add_column(
        "room_participants",
        sa.Column("comprehension_passed_at", sa.DateTime(), nullable=True),
    )
    op.add_column(
        "map_group_versions",
        sa.Column(
            "scale_pay_cents",
            sa.Integer(),
            nullable=False,
            server_default=sa.text("0"),
        ),
    )
    op.add_column(
        "payments",
        sa.Column(
            "scale_pay_cents",
            sa.Integer(),
            nullable=False,
            server_default=sa.text("0"),
        ),
    )
    op.create_table(
        "comprehension_attempts",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("room_id", sa.String(length=36), nullable=False),
        sa.Column("room_participant_id", sa.String(length=36), nullable=False),
        sa.Column("attempt_number", sa.Integer(), nullable=False),
        sa.Column("client_msg_id", sa.String(length=80), nullable=False),
        sa.Column("answers_json", sa.JSON(), nullable=False),
        sa.Column("results_json", sa.JSON(), nullable=False),
        sa.Column("passed", sa.Boolean(), nullable=False),
        sa.Column("submitted_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["room_id"], ["rooms.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["room_participant_id"], ["room_participants.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "room_participant_id", "attempt_number", name="uq_comprehension_attempts_attempt"
        ),
        sa.UniqueConstraint(
            "room_participant_id", "client_msg_id", name="uq_comprehension_attempts_client_msg"
        ),
    )
    op.create_index(
        "ix_comprehension_attempts_room_participant",
        "comprehension_attempts",
        ["room_id", "room_participant_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_comprehension_attempts_room_participant", table_name="comprehension_attempts"
    )
    op.drop_table("comprehension_attempts")
    op.drop_column("payments", "scale_pay_cents")
    op.drop_column("map_group_versions", "scale_pay_cents")
    op.drop_column("room_participants", "comprehension_passed_at")
    op.drop_column("instruction_versions", "comprehension_questions_json")
