"""Atomically copy a published plan and its details into a numbered draft."""
from uuid import NAMESPACE_URL, UUID, uuid5

import sqlalchemy as sa

from brewery_domain.recipe_details import RecipeDetails
from brewery_domain.recipe_publication import copy_recipe_version
from brewery_domain.recipes import DraftConflict, DraftNotFound, RecipeOverview

from .recipe_details import _read_details, _write_details
from .recipes import _overview_row, _storage_errors, _stored, _validate, _version, _write_plan


_lineage = sa.Table('recipe_version_lineage', sa.MetaData(),
    sa.Column('version_id', sa.Text, primary_key=True), sa.Column('recipe_id', sa.Text),
    sa.Column('parent_version_id', sa.Text))
_MAX_VERSION_NUMBER = 2147483647


class PostgresRecipeRevisionStore:
    def __init__(self, engine):
        self.engine = engine

    @_storage_errors
    def create(self, source_version_id: str, creation_id: UUID) -> tuple[RecipeOverview, bool]:
        if not isinstance(creation_id, UUID) or creation_id.version != 4:
            raise ValueError('Supply a version 4 creation UUID.')
        new_id = str(uuid5(NAMESPACE_URL, f'brewery:recipe-revision:{source_version_id}:{creation_id}'))
        with self.engine.begin() as connection:
            source = connection.execute(sa.select(_version).where(
                _version.c.id == source_version_id)).mappings().one_or_none()
            if source is None:
                raise DraftNotFound('The source recipe version does not exist.')
            if source['status'] != 'published':
                raise DraftConflict('Publish the source version before creating a revision.')
            recipe_id = source['recipe_id']
            # Serialize numbering across different source versions of the same recipe.
            connection.execute(sa.select(sa.func.pg_advisory_xact_lock(
                sa.func.hashtextextended(f'brewery:recipe-revision:{recipe_id}', 0))))
            existing = connection.execute(sa.select(_version).where(_version.c.id == new_id)).mappings().one_or_none()
            if existing is not None:
                parent = connection.execute(sa.select(_lineage.c.parent_version_id).where(
                    _lineage.c.version_id == new_id)).scalar_one_or_none()
                if existing['recipe_id'] != recipe_id or parent != source_version_id:
                    raise DraftConflict('The revision identity already exists.')
                return _overview_row(existing), False
            last_number = connection.execute(sa.select(sa.func.max(_version.c.version_number)).where(
                _version.c.recipe_id == recipe_id)).scalar_one()
            if last_number >= _MAX_VERSION_NUMBER:
                raise DraftConflict('This recipe has reached the version number limit.')
            draft = copy_recipe_version(_stored(connection, source).draft, new_id, last_number + 1)
            _validate(draft)
            row = connection.execute(_version.insert().values(
                id=new_id, recipe_id=recipe_id, version_number=draft.version_number,
                status='draft', name=draft.name, description=draft.description,
            ).returning(_version)).mappings().one()
            _write_plan(connection, draft.plan)
            details = _read_details(connection, source_version_id)
            if details != RecipeDetails():
                _write_details(connection, new_id, details)
            connection.execute(_lineage.insert().values(
                version_id=new_id, recipe_id=recipe_id, parent_version_id=source_version_id,
            ))
            return _overview_row(row), True
