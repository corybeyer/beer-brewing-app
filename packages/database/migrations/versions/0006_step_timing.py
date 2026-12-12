"""Optional planned duration and anchor-start offset on recipe steps."""
from alembic import op
import sqlalchemy as sa


revision = '0006_step_timing'
down_revision = '0005_recipe_details'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""ALTER TABLE recipe_step
        ADD COLUMN duration_seconds integer CHECK (duration_seconds BETWEEN 0 AND 604800),
        ADD COLUMN offset_seconds integer CHECK (offset_seconds BETWEEN 0 AND 604800),
        ADD CONSTRAINT step_offset_requires_anchor CHECK (offset_seconds IS NULL OR anchor_step_id IS NOT NULL)""")


def downgrade() -> None:
    connection = op.get_bind()
    connection.execute(sa.text('LOCK TABLE recipe_version, recipe_step, conversion_proposal IN ACCESS EXCLUSIVE MODE'))
    occupied = connection.execute(sa.text("""SELECT EXISTS (
        SELECT 1 FROM recipe_step WHERE duration_seconds IS NOT NULL OR offset_seconds IS NOT NULL
    ) OR EXISTS (
        SELECT 1 FROM conversion_proposal
        WHERE jsonb_path_exists(document, '$.fields.original.fields.draft.fields.plan.fields.steps[*].fields.duration_seconds')
        OR jsonb_path_exists(document, '$.fields.proposed.fields.plan.fields.steps[*].fields.duration_seconds')
    )""")).scalar_one()
    if occupied:
        raise RuntimeError('Recipe step timing exists. Downgrade requires a reviewed data-preservation plan.')
    op.execute('ALTER TABLE recipe_step DROP CONSTRAINT step_offset_requires_anchor, '
               'DROP COLUMN offset_seconds, DROP COLUMN duration_seconds')
