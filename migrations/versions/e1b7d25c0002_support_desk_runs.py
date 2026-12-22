"""Saved support desk runs. Additive only."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "e1b7d25c0002"
down_revision = "d9f11a080001"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "desk_runs",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("workspace_id", UUID(as_uuid=True), sa.ForeignKey("workspaces.id"), nullable=False),
        sa.Column("created_by", UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("case_id", sa.String(40), nullable=False),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column("model", sa.String(120), nullable=False),
        sa.Column("state", sa.String(20), nullable=False),
        sa.Column("steps", JSONB(), nullable=False, server_default="[]"),
        sa.Column("result", JSONB(), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("incident_id", UUID(as_uuid=True), sa.ForeignKey("incidents.id"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint("state IN ('queued', 'running', 'done', 'failed')", name="ck_desk_run_state"),
    )
    op.create_index("ix_desk_runs_workspace", "desk_runs", ["workspace_id", "created_at"])


def downgrade():
    op.drop_table("desk_runs")
