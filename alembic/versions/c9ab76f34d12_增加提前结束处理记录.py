"""保存提前结束房间中每条预约的线下付款和预约资格决定。"""

from alembic import op
import sqlalchemy as sa

revision = "c9ab76f34d12"
down_revision = "b4e7d1a6c839"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("bookings", sa.Column("external_paid", sa.Boolean(), nullable=True))
    op.add_column("bookings", sa.Column("allow_rebook", sa.Boolean(), nullable=True))


def downgrade():
    op.drop_column("bookings", "allow_rebook")
    op.drop_column("bookings", "external_paid")
