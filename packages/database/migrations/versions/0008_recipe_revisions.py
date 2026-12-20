"""Retain the published parent of each numbered draft revision."""
from alembic import context, op
import sqlalchemy as sa


revision = '0008_recipe_revisions'
down_revision = '0007_recipe_publication'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""ALTER TABLE recipe_version
        ADD CONSTRAINT recipe_version_recipe_id_key UNIQUE (recipe_id, id)""")
    op.execute("""CREATE TABLE recipe_version_lineage (
        version_id text PRIMARY KEY,
        recipe_id text NOT NULL,
        parent_version_id text NOT NULL,
        CHECK (parent_version_id <> version_id),
        FOREIGN KEY (recipe_id, version_id) REFERENCES recipe_version(recipe_id, id) ON DELETE RESTRICT,
        FOREIGN KEY (recipe_id, parent_version_id) REFERENCES recipe_version(recipe_id, id) ON DELETE RESTRICT
    )""")
    op.execute("""CREATE FUNCTION protect_recipe_version_lineage() RETURNS trigger
    LANGUAGE plpgsql AS $$
    DECLARE
        parent_number integer;
        child_number integer;
    BEGIN
        IF TG_OP <> 'INSERT' THEN
            RAISE EXCEPTION 'Recipe version lineage is immutable' USING ERRCODE = '23514';
        END IF;
        SELECT version_number INTO parent_number FROM recipe_version
            WHERE id = NEW.parent_version_id AND recipe_id = NEW.recipe_id AND status = 'published';
        SELECT version_number INTO child_number FROM recipe_version
            WHERE id = NEW.version_id AND recipe_id = NEW.recipe_id AND status = 'draft' FOR SHARE;
        IF parent_number IS NULL OR child_number IS NULL OR child_number <= parent_number THEN
            RAISE EXCEPTION 'Revision lineage requires an older published version of the same recipe'
                USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END
    $$""")
    op.execute("""CREATE TRIGGER recipe_version_lineage_guard
        BEFORE INSERT OR UPDATE OR DELETE ON recipe_version_lineage
        FOR EACH ROW EXECUTE FUNCTION protect_recipe_version_lineage()""")
    op.execute("""CREATE FUNCTION protect_numbered_recipe_revision() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
        IF NEW.version_number IS DISTINCT FROM OLD.version_number AND EXISTS (
            SELECT 1 FROM recipe_version_lineage WHERE version_id = OLD.id
        ) THEN
            RAISE EXCEPTION 'The number of a recipe revision is immutable' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END
    $$""")
    op.execute("""CREATE TRIGGER numbered_recipe_revision_guard
        BEFORE UPDATE OF version_number ON recipe_version
        FOR EACH ROW EXECUTE FUNCTION protect_numbered_recipe_revision()""")
    application = context.config.attributes.get('application_role')
    if application is not None:
        role = op.get_bind().dialect.identifier_preparer.quote_identifier(application)
        op.execute(f'GRANT SELECT, INSERT ON TABLE recipe_version_lineage TO {role}')


def downgrade() -> None:
    connection = op.get_bind()
    connection.execute(sa.text('LOCK TABLE recipe_version, recipe_version_lineage IN ACCESS EXCLUSIVE MODE'))
    if connection.execute(sa.text('SELECT EXISTS (SELECT 1 FROM recipe_version_lineage)')).scalar_one():
        raise RuntimeError('Recipe version lineage exists. Downgrade requires a reviewed data-preservation plan.')
    op.execute('DROP TRIGGER numbered_recipe_revision_guard ON recipe_version')
    op.execute('DROP FUNCTION protect_numbered_recipe_revision()')
    op.execute('DROP TABLE recipe_version_lineage')
    op.execute('DROP FUNCTION protect_recipe_version_lineage()')
    op.execute('ALTER TABLE recipe_version DROP CONSTRAINT recipe_version_recipe_id_key')
