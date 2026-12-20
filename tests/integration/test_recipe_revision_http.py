"""Revision API integration against PostgreSQL."""
from dataclasses import replace
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4
from unittest.mock import patch
from decimal import Decimal

from alembic import command
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from brewery_database.recipes import PostgresRecipeDraftStore
from brewery_domain.recipe_plan import Addition, Ingredient, RecipePlan, Step
from tests.fixtures.recipe_http import PATH, RecipeHTTPTestCase


class RevisionHTTPTests(RecipeHTTPTestCase):
    def test_revision_copies_the_plan_and_details_and_allocates_distinct_versions(self):
        draft = self.create().json()
        parent = draft['version_id']
        base = f'{PATH}/{parent}'
        store = PostgresRecipeDraftStore(self.engine)
        original = store.load(parent)
        plan = RecipePlan(parent,
            ingredients=(Ingredient('malt', parent, Decimal('4'), 'kg', 'Pale malt', 'grain'),),
            steps=(Step('mash', parent, title='Mash', instructions='Mash the grain.', duration_seconds=3600),
                   Step('addition', parent, ('mash',), 'mash', 'Add grain', 'Stir in the grain.', offset_seconds=0)),
            additions=(Addition(parent, 'addition', 'malt', Decimal('4'), 'kg'),))
        store.save(replace(original.draft, plan=plan, name='Pale ale', description='Original notes'), 1)
        details = {'source': 'Brew log', 'tags': ['test'], 'volume_targets': [
            {'purpose': 'fermenter', 'amount': '19.25', 'unit': 'L'}]}
        self.assertEqual(self.client.patch(base + '/details', json={'expected_revision': 2, **details}).status_code, 200)
        request = {'creation_id': str(uuid4())}
        self.assertEqual(self.client.post(base + '/revisions', json=request).status_code, 409)
        command.downgrade(self.config, '0007_recipe_publication')
        published = self.client.post(base + '/publish', json={'expected_revision': 3})
        self.assertEqual(published.status_code, 200, published.text)
        source = published.json()
        command.upgrade(self.config, 'head')
        self.assertEqual(self.client.get(base).json(), source)
        barrier = Barrier(2)

        def retry():
            barrier.wait(timeout=5)
            return self.client.post(base + '/revisions', json=request)

        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(lambda _: retry(), range(2)))
        self.assertEqual(sorted(response.status_code for response in responses), [200, 201])
        child = responses[0].json()
        self.assertEqual(child, responses[1].json())
        self.assertEqual((child['recipe_id'], child['version_number'], child['edit_revision'], child['status']),
                         (source['recipe_id'], 2, 1, 'draft'))
        copy_id = child['version_id']
        copy = store.load(copy_id).draft
        self.assertEqual(copy.description, 'Original notes')
        self.assertEqual(copy.plan.steps[1].anchor_step_id, 'mash')
        self.assertEqual(copy.plan.steps[0].duration_seconds, 3600)
        self.assertEqual(copy.plan.steps[1].offset_seconds, 0)
        self.assertEqual(copy.plan.additions[0].quantity, Decimal('4'))
        self.assertTrue(all(item.version_id == copy_id for item in (*copy.plan.ingredients, *copy.plan.steps, *copy.plan.additions)))
        self.assertEqual(self.client.get(f'{PATH}/{copy_id}/details').json(),
                         {'version_id': copy_id, 'edit_revision': 1, **details})
        with self.engine.connect() as connection:
            self.assertEqual(connection.execute(text('SELECT parent_version_id FROM recipe_version_lineage '
                'WHERE version_id = :version'), {'version': copy_id}).scalar_one(), parent)
        with self.assertRaises(IntegrityError), self.engine.begin() as connection:
            connection.execute(text('DELETE FROM recipe_version_lineage WHERE version_id = :version'), {'version': copy_id})
        with self.assertRaisesRegex(IntegrityError, 'number of a recipe revision is immutable'), self.engine.begin() as connection:
            connection.execute(text('UPDATE recipe_version SET version_number = 10 WHERE id = :version'), {'version': copy_id})
        with self.assertRaisesRegex(RuntimeError, 'Recipe version lineage exists'):
            command.downgrade(self.config, '0007_recipe_publication')

        response = self.client.patch(f'{PATH}/{copy_id}/overview', json={
            'expected_revision': 1, 'name': 'New draft name', 'description': 'New notes'})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.client.get(base).json(), source)
        self.assertEqual(store.load(parent).draft.plan, plan)
        self.assertEqual(self.client.post(base + '/revisions', json=request).json(), response.json())

        published_copy = self.client.post(f'{PATH}/{copy_id}/publish', json={'expected_revision': 2})
        self.assertEqual(published_copy.status_code, 200, published_copy.text)
        barrier = Barrier(2)

        def create_from(source_id):
            barrier.wait(timeout=5)
            return self.client.post(f'{PATH}/{source_id}/revisions', json={'creation_id': str(uuid4())})

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(create_from, source_id) for source_id in (parent, copy_id)]
            distinct = [future.result(timeout=10) for future in futures]
        for response in distinct:
            self.assertEqual(response.status_code, 201, response.text)
        self.assertEqual(sorted(response.json()['version_number'] for response in distinct), [3, 4])
        with self.engine.connect() as connection:
            for source_id, response in zip((parent, copy_id), distinct, strict=True):
                recorded = connection.execute(text('SELECT parent_version_id FROM recipe_version_lineage '
                    'WHERE version_id = :version'), {'version': response.json()['version_id']}).scalar_one()
                self.assertEqual(recorded, source_id)

    def test_revision_copy_failure_rolls_back_number_and_lineage(self):
        draft = self.create().json()
        version = draft['version_id']
        store = PostgresRecipeDraftStore(self.engine)
        original = store.load(version)
        plan = RecipePlan(version,
            ingredients=(Ingredient('malt', version, Decimal('4'), 'kg', 'Pale malt', 'grain'),),
            steps=(Step('mash', version, title='Mash', instructions='Mash the grain.'),))
        store.save(replace(original.draft, plan=plan, name='A draft'), 1)
        self.assertEqual(self.client.post(f'{PATH}/{version}/publish', json={'expected_revision': 2}).status_code, 200)
        endpoint = f'{PATH}/{version}/revisions'
        body = {'creation_id': str(uuid4())}
        with patch('brewery_database.recipe_revisions._write_plan', side_effect=SQLAlchemyError('fixture failure')):
            self.assertEqual(self.client.post(endpoint, json=body).status_code, 503)
        self.assertEqual(self.client.get(PATH, params={'include_published': True}).json()['items'][0]['status'], 'published')
        with self.engine.connect() as connection:
            self.assertEqual(connection.execute(text('SELECT count(*) FROM recipe_version')).scalar_one(), 1)
            self.assertEqual(connection.execute(text('SELECT count(*) FROM recipe_version_lineage')).scalar_one(), 0)
        retry = self.client.post(endpoint, json=body)
        self.assertEqual(retry.status_code, 201, retry.text)
        self.assertEqual(retry.json()['version_number'], 2)
