"""Record reusable named equipment settings and planning-time review."""
from alembic import op
import sqlalchemy as sa

revision = '0010_batch_review'
down_revision = '0009_batch_plans'
branch_labels = depends_on = None


def upgrade():
    op.execute("""ALTER TABLE batch_plan
        ADD COLUMN profile_name text CHECK (length(btrim(profile_name)) BETWEEN 1 AND 80),
        ADD COLUMN review text[] NOT NULL DEFAULT '{}'
            CHECK (review <@ ARRAY['recipe', 'ingredients', 'equipment', 'volume']::text[])""")


def downgrade():
    connection = op.get_bind()
    connection.execute(sa.text('LOCK TABLE recipe_version, batch_plan IN ACCESS EXCLUSIVE MODE'))
    if connection.scalar(sa.text("""SELECT EXISTS (SELECT FROM batch_plan
        WHERE profile_name IS NOT NULL OR cardinality(review) > 0)""")):
        raise RuntimeError('Saved batch reviews require a reviewed data-preservation plan.')
    op.execute('ALTER TABLE batch_plan DROP COLUMN profile_name, DROP COLUMN review')
