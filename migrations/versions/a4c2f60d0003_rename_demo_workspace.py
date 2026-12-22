"""Show the demo workspace under the product's new name. Its slug stays the same."""
from alembic import op

revision = "a4c2f60d0003"
down_revision = "e1b7d25c0002"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("UPDATE workspaces SET name = 'Demo company' WHERE slug = 'northstar-demo' AND name = 'Northstar Demo'")


def downgrade():
    op.execute("UPDATE workspaces SET name = 'Northstar Demo' WHERE slug = 'northstar-demo' AND name = 'Demo company'")
