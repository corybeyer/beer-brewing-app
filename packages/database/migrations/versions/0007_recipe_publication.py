"""Allow checked publication and freeze published recipe versions."""
from alembic import op
import sqlalchemy as sa


revision = '0007_recipe_publication'
down_revision = '0006_step_timing'
branch_labels = None
depends_on = None

_CHILD_TABLES = (
    'recipe_ingredient', 'recipe_step', 'recipe_step_dependency', 'recipe_step_addition',
    'recipe_details', 'recipe_tag', 'recipe_volume_target',
)


def upgrade() -> None:
    op.execute("""ALTER TABLE recipe_version
        DROP CONSTRAINT recipe_version_status_check,
        ADD CONSTRAINT recipe_version_status_check CHECK (status IN ('draft', 'published'))""")
    op.execute("""CREATE FUNCTION protect_published_recipe_version() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
        IF TG_OP = 'INSERT' THEN
            IF NEW.status <> 'draft' THEN
                RAISE EXCEPTION 'New recipe versions must start as drafts' USING ERRCODE = '23514';
            END IF;
        ELSIF OLD.status = 'published' THEN
            RAISE EXCEPTION 'Published recipe versions are immutable' USING ERRCODE = '23514';
        ELSIF TG_OP = 'UPDATE' AND NEW.status = 'published' THEN
            IF NEW.edit_revision <> OLD.edit_revision + 1 OR NEW.name IS NULL OR
                ROW(NEW.id, NEW.recipe_id, NEW.version_number, NEW.name, NEW.description, NEW.created_at)
                    IS DISTINCT FROM
                ROW(OLD.id, OLD.recipe_id, OLD.version_number, OLD.name, OLD.description, OLD.created_at) THEN
                RAISE EXCEPTION 'Publication must preserve the saved version and increment its revision' USING ERRCODE = '23514';
            END IF;
        END IF;
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
    END
    $$""")
    op.execute("""CREATE FUNCTION protect_published_recipe_children() RETURNS trigger
    LANGUAGE plpgsql AS $$
    DECLARE
        version_ids text[];
        version_status text;
    BEGIN
        IF TG_OP = 'INSERT' THEN
            version_ids := ARRAY[NEW.version_id];
        ELSIF TG_OP = 'DELETE' THEN
            version_ids := ARRAY[OLD.version_id];
        ELSE
            version_ids := ARRAY[OLD.version_id, NEW.version_id];
        END IF;
        FOR version_status IN
            SELECT status FROM recipe_version WHERE id = ANY(version_ids) ORDER BY id FOR SHARE
        LOOP
            IF version_status = 'published' THEN
                RAISE EXCEPTION 'Published recipe plan data are immutable' USING ERRCODE = '23514';
            END IF;
        END LOOP;
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
    END
    $$""")
    op.execute("""CREATE TRIGGER published_recipe_version_guard
        BEFORE INSERT OR UPDATE OR DELETE ON recipe_version
        FOR EACH ROW EXECUTE FUNCTION protect_published_recipe_version()""")
    for table in _CHILD_TABLES:
        op.execute(f"""CREATE TRIGGER published_recipe_children_guard
            BEFORE INSERT OR UPDATE OR DELETE ON {table}
            FOR EACH ROW EXECUTE FUNCTION protect_published_recipe_children()""")


def downgrade() -> None:
    connection = op.get_bind()
    connection.execute(sa.text('LOCK TABLE recipe_version IN ACCESS EXCLUSIVE MODE'))
    if connection.execute(sa.text(
            "SELECT EXISTS (SELECT 1 FROM recipe_version WHERE status = 'published')")).scalar_one():
        raise RuntimeError('Published recipe versions exist. Downgrade requires a reviewed data-preservation plan.')
    for table in reversed(_CHILD_TABLES):
        op.execute(f'DROP TRIGGER published_recipe_children_guard ON {table}')
    op.execute('DROP TRIGGER published_recipe_version_guard ON recipe_version')
    op.execute('DROP FUNCTION protect_published_recipe_children()')
    op.execute('DROP FUNCTION protect_published_recipe_version()')
    op.execute("""ALTER TABLE recipe_version
        DROP CONSTRAINT recipe_version_status_check,
        ADD CONSTRAINT recipe_version_status_check CHECK (status = 'draft')""")
