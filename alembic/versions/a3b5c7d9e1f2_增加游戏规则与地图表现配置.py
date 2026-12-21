from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "a3b5c7d9e1f2"
down_revision: Union[str, None] = "f2b3c4d5e6a7"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "game_rule_profiles",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("name"),
    )
    op.create_table(
        "game_rule_profile_versions",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("game_rule_profile_id", sa.String(length=36), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("selection_mode", sa.String(length=20), nullable=False),
        sa.Column("selection_limit", sa.Integer(), nullable=True),
        sa.Column("weight_mode", sa.String(length=20), nullable=True),
        sa.Column("logistics_mode", sa.String(length=20), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("content_hash", sa.String(length=80), nullable=True),
        sa.Column("published_at", sa.DateTime(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["game_rule_profile_id"],
            ["game_rule_profiles.id"],
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "game_rule_profile_id",
            "version",
            name="uq_game_rule_profile_versions_profile_version",
        ),
    )
    op.create_index(
        "ix_game_rule_profile_versions_status",
        "game_rule_profile_versions",
        ["status"],
    )
    op.add_column(
        "map_group_versions",
        sa.Column("game_rule_profile_version_id", sa.String(length=36), nullable=True),
    )
    op.add_column(
        "map_group_versions",
        sa.Column("presentation_json", sa.JSON(), nullable=True),
    )
    op.create_index(
        "ix_map_group_versions_game_rule_profile_version_id",
        "map_group_versions",
        ["game_rule_profile_version_id"],
    )
    op.create_foreign_key(
        "fk_map_group_versions_game_rule_profile_version_id",
        "map_group_versions",
        "game_rule_profile_versions",
        ["game_rule_profile_version_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.add_column("maps", sa.Column("surface_json", sa.JSON(), nullable=True))
    op.add_column("maps", sa.Column("divider_json", sa.JSON(), nullable=True))
    op.add_column("maps", sa.Column("divider_asset_id", sa.String(length=36), nullable=True))
    op.create_foreign_key(
        "fk_maps_divider_asset_id",
        "maps",
        "media_assets",
        ["divider_asset_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.add_column("turns", sa.Column("resolution_details_json", sa.JSON(), nullable=True))
    op.add_column("turn_submissions", sa.Column("segments_json", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("turn_submissions", "segments_json")
    op.drop_column("turns", "resolution_details_json")
    op.drop_constraint("fk_maps_divider_asset_id", "maps", type_="foreignkey")
    op.drop_column("maps", "divider_asset_id")
    op.drop_column("maps", "divider_json")
    op.drop_column("maps", "surface_json")
    op.drop_constraint(
        "fk_map_group_versions_game_rule_profile_version_id",
        "map_group_versions",
        type_="foreignkey",
    )
    op.drop_index(
        "ix_map_group_versions_game_rule_profile_version_id",
        table_name="map_group_versions",
    )
    op.drop_column("map_group_versions", "presentation_json")
    op.drop_column("map_group_versions", "game_rule_profile_version_id")
    op.drop_index(
        "ix_game_rule_profile_versions_status",
        table_name="game_rule_profile_versions",
    )
    op.drop_table("game_rule_profile_versions")
    op.drop_table("game_rule_profiles")
