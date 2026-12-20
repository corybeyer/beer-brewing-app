"""Preserve vessel, transfer and portion snapshots with the immutable batch plan."""
from alembic import op
import sqlalchemy as sa

revision = '0012_batch_preparation'
down_revision = '0011_batch_substitutions'
branch_labels = depends_on = None


def upgrade():
    op.execute("""ALTER TABLE batch_plan ADD COLUMN preparation jsonb
        CHECK (preparation IS NULL OR (
            jsonb_typeof(preparation) = 'object' AND preparation ?& ARRAY['layout','transfers','portions']
            AND jsonb_typeof(preparation->'layout') = 'object'
            AND (preparation->'layout') ?& ARRAY['vessels','connections']
            AND jsonb_typeof(preparation->'layout'->'vessels') = 'array'
            AND jsonb_typeof(preparation->'layout'->'connections') = 'array'
            AND jsonb_typeof(preparation->'transfers') = 'array'
            AND jsonb_typeof(preparation->'portions') = 'array'
        ))""")


def downgrade():
    connection = op.get_bind()
    connection.execute(sa.text('LOCK TABLE recipe_version, batch_plan IN ACCESS EXCLUSIVE MODE'))
    if connection.scalar(sa.text('SELECT EXISTS (SELECT FROM batch_plan WHERE preparation IS NOT NULL)')):
        raise RuntimeError('Batch preparation exists. Downgrade requires a reviewed data-preservation plan.')
    op.execute('ALTER TABLE batch_plan DROP COLUMN preparation')
