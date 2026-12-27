from alembic import op
import sqlalchemy as sa


revision = "b4e7d1a6c839"
down_revision = "a3b5c7d9e1f2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "game_rule_profile_versions",
        sa.Column("logistics_constant", sa.Integer(), nullable=False, server_default="6"),
    )


def downgrade() -> None:
    op.drop_column("game_rule_profile_versions", "logistics_constant")
