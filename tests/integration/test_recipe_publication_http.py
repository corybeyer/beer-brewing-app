"""Publication API integration against PostgreSQL."""
from dataclasses import replace
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4
from decimal import Decimal

from alembic import command
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from brewery_database.recipes import PostgresRecipeDraftStore
from brewery_domain.recipe_plan import Ingredient, RecipePlan, Step
from tests.fixtures.recipe_http import PATH, RecipeHTTPTestCase


class PublicationHTTPTests(RecipeHTTPTestCase):
    def test_publish_revalidates_atomically_and_freezes_the_saved_version(self):
        created = self.client.post(PATH, json={'creation_id': str(uuid4())}).json()
        version = created['version_id']
        base = f'{PATH}/{version}'
        initial = self.client.post(base + '/publish', json={'expected_revision': 1})
        self.assertEqual(initial.status_code, 422, initial.text)
        self.assertEqual(self.client.get(base).json(), created)
        store = PostgresRecipeDraftStore(self.engine)
        original = store.load(version)
        plan = RecipePlan(version,
            ingredients=(Ingredient('malt', version, Decimal('4'), 'kg', 'Pale malt', 'grain'),),
            steps=(Step('mash', version, title='Mash', instructions='Mix crushed grain with hot water.'),))
        saved = store.save(replace(original.draft, name='Pale ale', plan=plan), 1)
        details = self.client.patch(base + '/details', json={'expected_revision': 2,
            'source': 'My brewing notes', 'tags': ['test'], 'volume_targets': []})
        self.assertEqual(details.status_code, 200, details.text)
        self.assertEqual(self.client.post(base + '/publish', json={'expected_revision': 2}).status_code, 409)
        barrier = Barrier(2)

        def publish():
            barrier.wait(timeout=5)
            return self.client.post(base + '/publish', json={'expected_revision': 3})

        with ThreadPoolExecutor(max_workers=2) as pool:
            published = list(pool.map(lambda _: publish(), range(2)))
        for response in published:
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual((response.json()['status'], response.json()['edit_revision']), ('published', 4))
        self.assertEqual(published[0].json(), published[1].json())
        self.assertEqual(self.client.get(base).json(), published[0].json())
        self.assertEqual(self.client.get(PATH).json()['items'], [])
        self.assertEqual(self.client.get(PATH, params={'q': 'ALE', 'include_published': True}).json()['items'],
                         [published[0].json()])
        self.assertEqual(self.client.post(PATH, json={'creation_id': created['recipe_id']}).json(), published[0].json())

        for path, fields in (
            ('overview', {'name': 'Changed', 'description': None}),
            ('ingredients', {'ingredients': []}),
            ('steps', {'steps': []}),
            ('details', {'source': None, 'tags': [], 'volume_targets': []}),
        ):
            response = self.client.patch(base + '/' + path, json={'expected_revision': 4, **fields})
            self.assertEqual(response.status_code, 409, response.text)
        for statement in (
            "UPDATE recipe_version SET status = 'draft' WHERE id = :version",
            "UPDATE recipe_ingredient SET quantity = 5 WHERE version_id = :version",
            "DELETE FROM recipe_step WHERE version_id = :version",
            "UPDATE recipe_details SET source = 'Changed' WHERE version_id = :version",
            "INSERT INTO recipe_tag (version_id, position, tag) VALUES (:version, 2, 'changed')",
        ):
            with self.assertRaises(IntegrityError), self.engine.begin() as connection:
                connection.execute(text(statement), {'version': version})
        self.assertEqual(store.load(version).draft, saved.draft)
        self.assertEqual(self.client.get(base + '/details').json()['source'], 'My brewing notes')
        with self.assertRaisesRegex(RuntimeError, 'Published recipe versions exist'):
            command.downgrade(self.config, '0006_step_timing')
        self.assertEqual(self.client.get(base).json(), published[0].json())

    def test_publication_migration_keeps_existing_drafts(self):
        command.downgrade(self.config, '0006_step_timing')
        draft = self.create().json()
        version = draft['version_id']
        endpoint = f'{PATH}/{version}'
        store = PostgresRecipeDraftStore(self.engine)
        original = store.load(version)
        plan = RecipePlan(version,
            ingredients=(Ingredient('malt', version, Decimal('4.125'), 'kg', 'Pale malt', 'grain'),),
            steps=(Step('mash', version, title='Mash', instructions='Mix crushed grain with hot water.',
                        duration_seconds=3600),))
        store.save(replace(original.draft, plan=plan, name='Pale ale'), 1)
        details = self.client.patch(endpoint + '/details', json={'expected_revision': 2,
            'source': 'Brew notes', 'tags': ['pale'], 'volume_targets': []})
        self.assertEqual(details.status_code, 200, details.text)
        saved = store.load(version)
        overview = self.client.get(endpoint).json()
        command.upgrade(self.config, 'head')
        self.assertEqual(self.client.get(endpoint).json(), overview)
        self.assertEqual(store.load(version), saved)
        self.assertEqual(self.client.get(endpoint + '/details').json(), details.json())

    def test_publication_check_is_read_only_and_bound_to_the_saved_revision(self):
        draft = self.create().json()
        version = draft['version_id']
        endpoint = f'{PATH}/{version}/publication-check'
        response = self.client.get(endpoint, params={'expected_revision': 1})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers['cache-control'], 'no-store')
        self.assertFalse(response.json()['checks_pass'])
        self.assertEqual([issue['path'] for issue in response.json()['issues']], ['name', 'ingredients', 'steps'])
        store = PostgresRecipeDraftStore(self.engine)
        original = store.load(version)
        plan = RecipePlan(version,
            ingredients=(Ingredient('malt', version, Decimal('4'), 'kg', 'Pale malt', 'grain'),),
            steps=(Step('mash', version, title='Mash', instructions='Mix crushed grain with hot water.'),))
        saved = store.save(replace(original.draft, plan=plan, name='Pale ale'), 1)
        self.assertEqual(self.client.get(endpoint, params={'expected_revision': 1}).status_code, 409)
        self.assertEqual(self.client.get(endpoint, params={'expected_revision': 2}).json(),
            {'version_id': version, 'edit_revision': 2, 'checks_pass': True, 'issues': []})
        self.assertEqual(store.load(version), saved)
        overview = self.client.get(f'{PATH}/{version}').json()
        self.assertEqual((overview['status'], overview['edit_revision']), ('draft', 2))
        self.assertEqual(self.client.get(endpoint).status_code, 422)
        self.assertEqual(self.client.get(f'{PATH}/absent/publication-check', params={'expected_revision': 1}).status_code, 404)
