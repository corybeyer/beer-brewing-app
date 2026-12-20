"""Keep manual setup with an immutable published recipe."""
from alembic import context, op
import sqlalchemy as sa

revision = '0009_batch_plans'
down_revision = '0008_recipe_revisions'
branch_labels = depends_on = None


def upgrade():
    op.execute("""CREATE TABLE batch_plan (
        creation_id uuid PRIMARY KEY,
        version_id text NOT NULL REFERENCES recipe_version(id) ON DELETE RESTRICT,
        name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
        planned_date date NOT NULL,
        volume_ml integer NOT NULL CHECK (volume_ml > 0),
        equipment text NOT NULL CHECK (length(btrim(equipment)) BETWEEN 1 AND 1000),
        created_at timestamptz NOT NULL DEFAULT now()
    )""")
    op.execute('CREATE INDEX batch_plan_history ON batch_plan(version_id, created_at DESC, creation_id)')
    op.execute("""CREATE FUNCTION guard_batch_plan() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
        IF TG_OP <> 'INSERT' THEN
            RAISE EXCEPTION 'Batch plans are immutable' USING ERRCODE = '23514';
        END IF;
        PERFORM 1 FROM recipe_version WHERE id = NEW.version_id AND status = 'published' FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Batch plans require publication' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END $$""")
    op.execute("""CREATE TRIGGER batch_plan_guard BEFORE INSERT OR UPDATE OR DELETE ON batch_plan
        FOR EACH ROW EXECUTE FUNCTION guard_batch_plan()""")
    application = context.config.attributes.get('application_role')
    if application is not None:
        role = op.get_bind().dialect.identifier_preparer.quote_identifier(application)
        op.execute(f'GRANT SELECT, INSERT ON TABLE batch_plan TO {role}')


def downgrade():
    connection = op.get_bind()
    connection.execute(sa.text('LOCK TABLE recipe_version, batch_plan IN ACCESS EXCLUSIVE MODE'))
    if connection.scalar(sa.text('SELECT EXISTS (SELECT FROM batch_plan)')):
        raise RuntimeError('Saved batch plans require a reviewed data-preservation plan.')
    op.execute('DROP TABLE batch_plan')
    op.execute('DROP FUNCTION guard_batch_plan()')
