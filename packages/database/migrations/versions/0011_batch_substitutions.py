"""Keep batch-only ingredient changes in the immutable plan."""
from alembic import op
import sqlalchemy as sa

revision = '0011_batch_substitutions'
down_revision = '0010_batch_review'
branch_labels = depends_on = None


def upgrade():
    op.execute("""ALTER TABLE batch_plan ADD COLUMN substitutions jsonb NOT NULL DEFAULT '[]'
        CHECK (jsonb_typeof(substitutions) = 'array' AND jsonb_array_length(substitutions) <= 100)""")
    op.execute("""CREATE FUNCTION check_batch_ingredients() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
        IF (SELECT count(DISTINCT i.id) FROM jsonb_array_elements(NEW.substitutions) AS s
            JOIN recipe_ingredient i ON i.version_id = NEW.version_id AND i.id = s->>'ingredient_id')
            <> jsonb_array_length(NEW.substitutions) THEN
            RAISE EXCEPTION 'Each substitution requires a distinct recipe ingredient' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END $$""")
    op.execute("""CREATE TRIGGER batch_ingredient_guard BEFORE INSERT ON batch_plan
        FOR EACH ROW EXECUTE FUNCTION check_batch_ingredients()""")


def downgrade():
    connection = op.get_bind()
    connection.execute(sa.text('LOCK TABLE recipe_version, batch_plan IN ACCESS EXCLUSIVE MODE'))
    if connection.scalar(sa.text("SELECT EXISTS (SELECT FROM batch_plan WHERE substitutions <> '[]')")):
        raise RuntimeError('Saved substitutions require a reviewed data-preservation plan.')
    op.execute('DROP TRIGGER batch_ingredient_guard ON batch_plan')
    op.execute('DROP FUNCTION check_batch_ingredients()')
    op.execute('ALTER TABLE batch_plan DROP COLUMN substitutions')
