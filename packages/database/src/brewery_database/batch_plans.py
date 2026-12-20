"""Manual batch setup pinned to a published recipe."""
from sqlalchemy import bindparam, text
from sqlalchemy.dialects.postgresql import JSONB

from brewery_domain.batch_plans import require_published_version
from brewery_domain.batch_preparation import assess_preparation
from brewery_domain.recipes import DraftConflict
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
