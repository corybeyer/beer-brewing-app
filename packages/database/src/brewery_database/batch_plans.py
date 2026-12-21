"""Manual batch setup pinned to a published recipe."""
from sqlalchemy import bindparam, text
from sqlalchemy.dialects.postgresql import JSONB

from brewery_domain.batch_plans import require_published_version
from brewery_domain.batch_preparation import assess_preparation, require_ready
from brewery_domain.recipes import DraftConflict, DraftNotFound
from .recipes import _read_plan, _storage_errors


class PostgresBatchPlans:
    def __init__(self, engine):
        self.engine = engine

    @staticmethod
    def _published(connection, version_id):
        status = connection.scalar(text('SELECT status FROM recipe_version WHERE id = :id'), {'id': version_id})
        require_published_version(status)

    @_storage_errors
    def check(self, version_id, fields):
        with self.engine.connect() as connection:
            self._published(connection, version_id)
            return assess_preparation(_read_plan(connection, version_id), fields)

    @_storage_errors
    def save(self, version_id, fields):
        values = {'profile_name': None, 'review': [], 'substitutions': [], 'preparation': None,
                  **fields, 'version_id': version_id}
        with self.engine.begin() as connection:
            self._published(connection, version_id)
            assess_preparation(_read_plan(connection, version_id), values)
            created = connection.scalar(text("""
                INSERT INTO batch_plan (creation_id, version_id, name, planned_date, volume_ml, equipment, profile_name, review, substitutions, preparation)
                VALUES (:creation_id, :version_id, :name, :planned_date, :volume_ml, :equipment, :profile_name, CAST(:review AS text[]), :substitutions, :preparation)
                ON CONFLICT (creation_id) DO NOTHING RETURNING creation_id
            """).bindparams(bindparam("substitutions", type_=JSONB),
                             bindparam("preparation", type_=JSONB(none_as_null=True))), values)
            if created is None:
                saved = connection.execute(text("""
                    SELECT creation_id, version_id, name, planned_date, volume_ml, equipment, profile_name, review, substitutions, preparation
                    FROM batch_plan WHERE creation_id = :creation_id
                """), values).mappings().one()
                if saved != values:
                    raise DraftConflict('This request already saved a different batch plan.')
            return values, created is not None

    @_storage_errors
    def recent(self, version_id):
        with self.engine.connect() as connection:
            self._published(connection, version_id)
            return connection.execute(text("""
                SELECT creation_id, version_id, name, planned_date, volume_ml, equipment, profile_name, review, substitutions, preparation
                FROM batch_plan WHERE version_id = :id ORDER BY created_at DESC, creation_id LIMIT 50
            """), {'id': version_id}).mappings().all()

    @_storage_errors
    def profiles(self):
        with self.engine.connect() as connection:
            return connection.execute(text("""
                SELECT profile_name, equipment, preparation->'layout' AS layout FROM batch_plan WHERE profile_name IS NOT NULL
                GROUP BY profile_name, equipment, preparation->'layout'
                ORDER BY max(created_at) DESC, profile_name, equipment, preparation->'layout'
                LIMIT 50
            """)).mappings().all()

    @_storage_errors
    def history(self, offset, status):
        with self.engine.connect() as connection:
            rows = connection.execute(text("""
                SELECT b.*, s.started_at, s.completed_at FROM batch_plan b
                LEFT JOIN brew_session s USING (creation_id)
                WHERE :status = 'all' OR :status = CASE WHEN s.started_at IS NULL THEN 'planned'
                    WHEN s.completed_at IS NULL THEN 'active' ELSE 'completed' END
                ORDER BY b.created_at DESC, b.creation_id LIMIT 11 OFFSET :offset
            """), dict(offset=offset, status=status)).mappings().all()
            return dict(items=[dict(plan={k: v for k, v in row.items()
                                          if k not in ('started_at', 'completed_at', 'created_at')},
                                    started_at=row.started_at, completed_at=row.completed_at)
                               for row in rows[:10]],
                        next_offset=offset + 10 if len(rows) > 10 else None)

    @_storage_errors
    def confirm(self, creation_id, action):
        params = dict(id=creation_id)
        with self.engine.begin() as connection:
            plan = connection.execute(text('SELECT * FROM batch_plan WHERE creation_id = :id'),
                                      params).mappings().one_or_none()
            if plan is None:
                raise DraftNotFound('Unknown batch.')
            if action == 'start':
                require_ready(_read_plan(connection, plan.version_id), plan)
                connection.execute(text("""INSERT INTO brew_session (creation_id) VALUES (:id)
                    ON CONFLICT DO NOTHING"""), params)
            else:
                connection.execute(text("""UPDATE brew_session SET completed_at = clock_timestamp()
                    WHERE creation_id = :id AND completed_at IS NULL"""), params)
            session = connection.execute(text('SELECT * FROM brew_session WHERE creation_id = :id'),
                                         params).mappings().one_or_none()
            if session is None or (action == 'start' and session.completed_at is not None):
                raise DraftConflict('Review the current brew session.')
            return session
