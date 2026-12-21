"""Record brewer-confirmed start and completion separately from immutable plans."""
from alembic import context, op
import sqlalchemy as sa

revision = '0013_brew_sessions'
down_revision = '0012_batch_preparation'
branch_labels = depends_on = None


def upgrade():
    op.execute("""CREATE TABLE brew_session (
        creation_id uuid PRIMARY KEY REFERENCES batch_plan(creation_id) ON DELETE RESTRICT,
        started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        completed_at timestamptz CHECK (completed_at >= started_at)
    )""")
    op.execute("""CREATE TABLE brew_event (
        creation_id uuid NOT NULL REFERENCES brew_session(creation_id) ON DELETE RESTRICT,
        sequence integer NOT NULL CHECK (sequence > 0),
        event_id uuid NOT NULL,
        recorded_at timestamptz NOT NULL,
        payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND payload ? 'action'),
        PRIMARY KEY (creation_id, sequence),
        UNIQUE (creation_id, event_id)
    )""")
    application = context.config.attributes.get('application_role')
    if application is not None:
        role = op.get_bind().dialect.identifier_preparer.quote_identifier(application)
        op.execute(f'GRANT SELECT, INSERT ON brew_event TO {role}')
        op.execute(f'GRANT SELECT, INSERT (creation_id), UPDATE (completed_at) ON brew_session TO {role}')


def downgrade():
    connection = op.get_bind()
    connection.execute(sa.text('LOCK TABLE brew_session IN ACCESS EXCLUSIVE MODE'))
    if connection.scalar(sa.text('SELECT EXISTS (SELECT FROM brew_session)')):
        raise RuntimeError('Brew sessions require a reviewed data-preservation plan.')
    op.execute('DROP TABLE brew_event')
    op.execute('DROP TABLE brew_session')
