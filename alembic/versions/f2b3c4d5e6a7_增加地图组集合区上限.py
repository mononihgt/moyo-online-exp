from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "f2b3c4d5e6a7"
down_revision: Union[str, None] = "e1a2b3c4d5f6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "map_group_versions",
        sa.Column("max_selection_cells", sa.Integer(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("map_group_versions", "max_selection_cells")
