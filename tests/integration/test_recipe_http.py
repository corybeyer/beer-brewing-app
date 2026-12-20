"""The v1 overview API uses real PostgreSQL and preserves the stored plan."""
from dataclasses import replace
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4
from unittest.mock import patch
from decimal import Decimal

from alembic import command
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from brewery_api.api import create_app
from brewery_database.recipes import PostgresRecipeDraftStore
from brewery_database.catalogue import PostgresFermentableCatalog
from brewery_domain.recipe_plan import Addition, Ingredient, RecipePlan, Step
from tests.fixtures.postgres_support import PostgreSQLTestCase
from tests.fixtures.catalogue_support import grain


PATH = '/api/v1/recipe-drafts'


class RecipeHTTPTestCase(PostgreSQLTestCase):
    def setUp(self):
        super().setUp()
        command.upgrade(self.config, 'head')
        self.client = TestClient(create_app(), base_url='http://localhost')
        self.client.__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)

    def create(self, key=None):
        return self.client.post(PATH, json={'creation_id': key or str(uuid4())})


class RecipeHTTPTests(RecipeHTTPTestCase):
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

    def test_name_search_filters_before_paging_and_treats_wildcards_as_text(self):
        for name in ('Dark % Lager', 'Dark _ Lager', 'Pale Ale', None):
            draft = self.create().json()
            if name is not None:
                response = self.client.patch(f"{PATH}/{draft['version_id']}/overview",
                    json={'expected_revision': 1, 'name': name, 'description': 'Dark'})
                self.assertEqual(response.status_code, 200, response.text)
        query = {'q': '  DARK  ', 'limit': 1}
        first = self.client.get(PATH, params=query).json()
        self.assertEqual(first['next_offset'], 1)
        second = self.client.get(PATH, params={**query, 'offset': 1}).json()
        self.assertEqual({first['items'][0]['name'], second['items'][0]['name']}, {'Dark % Lager', 'Dark _ Lager'})
        self.assertIsNone(second['next_offset'])
        for wildcard in ('%', '_'):
            self.assertEqual([item['name'] for item in self.client.get(PATH, params={'q': wildcard}).json()['items']],
                             [f'Dark {wildcard} Lager'])
        self.assertEqual(self.client.get(PATH, params={'q': '\x00'}).status_code, 422)
        self.assertEqual(self.client.get(PATH, params={'q': 'x' * 201}).status_code, 422)

    def test_grain_conversion_preview_and_explicit_apply(self):
        catalogue = PostgresFermentableCatalog(self.engine)
        self.assertEqual(self.client.get(f'{PATH}/catalogue/grains').json(), [])
        profile = grain()
        catalogue.append(profile)
        listed = self.client.get(f'{PATH}/catalogue/grains')
        self.assertEqual(listed.status_code, 200)
        self.assertEqual(listed.json()[0]['revision_id'], profile.revision_id)

        draft = self.create().json()
        store = PostgresRecipeDraftStore(self.engine)
        current = store.load(draft['version_id'])
        plan = RecipePlan(draft['version_id'],
            (Ingredient('extract', draft['version_id'], Decimal('3'), 'lb', 'Manual extract', 'other'),),
            (Step('mash', draft['version_id'], title='Review mash'),),
            (Addition(draft['version_id'], 'mash', 'extract', Decimal('1.5'), 'lb'),))
        current = store.save(replace(current.draft, plan=plan), current.edit_revision)
        response = self.client.post(f"{PATH}/{draft['version_id']}/conversion-proposals", json={
            'expected_revision': current.edit_revision, 'proposal_id': str(uuid4()),
            'source_ingredient_id': 'extract', 'target_revision_id': profile.revision_id,
            'source_potential_ppg': '45', 'source_recovery': '1', 'source_provenance': 'Explicit extract assumption',
            'target_potential_ppg': None, 'target_recovery': '0.75', 'target_provenance': 'Explicit mash recovery',
            'comparison_point': 'kettle', 'target_unit': 'lb'})
        self.assertEqual(response.status_code, 201, response.text)
        preview = response.json()
        self.assertTrue(preview['target_amount'])
        self.assertEqual(preview['source_ingredient_id'], 'extract')
        applied = self.client.post(f"{PATH}/{draft['version_id']}/conversion-proposals/{preview['proposal_id']}/apply",
                                   json={'expected_revision': current.edit_revision})
        self.assertEqual(applied.status_code, 200, applied.text)
        self.assertEqual(applied.json()['edit_revision'], current.edit_revision + 1)
        saved = store.load(draft['version_id'])
        self.assertEqual(saved.draft.plan.ingredients[0].id, preview['target_ingredient_id'])
        self.assertEqual(saved.draft.plan.additions[0].ingredient_id, preview['target_ingredient_id'])
        replay = self.client.post(f"{PATH}/{draft['version_id']}/conversion-proposals/{preview['proposal_id']}/apply",
                                  json={'expected_revision': applied.json()['edit_revision']})
        self.assertEqual(replay.status_code, 409)

    def test_idempotent_create_returns_current_draft_after_retry(self):
        key = str(uuid4())
        first = self.create(key)
        self.assertEqual(first.status_code, 201)
        draft = first.json()
        self.assertIsNone(draft['name'])
        self.assertEqual(draft['status'], 'draft')
        self.assertEqual(self.create(key).json(), draft)
        self.assertEqual(self.create(key).status_code, 200)
        changed = self.client.patch(f"{PATH}/{draft['version_id']}/overview", json={
            'expected_revision': 1, 'name': 'Pale ale', 'description': 'My notes'})
        self.assertEqual(changed.status_code, 200)
        self.assertEqual(self.create(key).json(), changed.json())
        with self.engine.connect() as connection:
            self.assertEqual(connection.execute(text('SELECT count(*) FROM recipe_version')).scalar_one(), 1)

    def test_overview_update_preserves_ingredients_and_steps(self):
        data = self.create().json()
        store = PostgresRecipeDraftStore(self.engine)
        original = store.load(data['version_id'])
        plan = replace(original.draft.plan, ingredients=(Ingredient('yeast', data['version_id']),),
                       steps=(Step('pitch', data['version_id'], title='Pitch yeast'),))
        stored = store.save(replace(original.draft, plan=plan), 1)
        response = self.client.patch(f"{PATH}/{data['version_id']}/overview", json={
            'expected_revision': stored.edit_revision, 'name': 'Custom recipe', 'description': None})
        self.assertEqual(response.status_code, 200)
        current = store.load(data['version_id'])
        self.assertEqual(current.draft.plan, plan)
        self.assertEqual(current.draft.name, 'Custom recipe')
        self.assertEqual(current.edit_revision, 3)
        self.assertEqual(response.headers['cache-control'], 'no-store')

    def test_simultaneous_create_retries_produce_one_draft(self):
        key = str(uuid4())
        barrier = Barrier(2)

        def create():
            barrier.wait(timeout=5)
            return self.create(key)

        with ThreadPoolExecutor(max_workers=2) as workers:
            futures = [workers.submit(create) for _ in range(2)]
            results = [future.result(timeout=10) for future in futures]
        self.assertEqual(sorted(response.status_code for response in results), [200, 201])
        self.assertEqual(results[0].json(), results[1].json())

    def test_conflicts_keep_newer_data_and_invalid_payloads_save_nothing(self):
        draft = self.create().json()
        endpoint = f"{PATH}/{draft['version_id']}/overview"
        body = {'expected_revision': 1, 'name': 'First writer', 'description': None}
        self.assertEqual(self.client.patch(endpoint, json=body).status_code, 200)
        conflict = self.client.patch(endpoint, json={**body, 'name': 'Stale writer'})
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(conflict.json()['error']['code'], 'conflict')
        for fields in ({'name': ' '}, {'expected_revision': True}, {'expected_revision': '2'},
                       {'name': 123}, {'name': 'x' * 201}, {'description': 'x' * 10001},
                       {'ingredients': []}, {'status': 'published'}):
            with self.subTest(fields=fields):
                response = self.client.patch(endpoint, json={**body, 'expected_revision': 2, **fields})
                self.assertEqual(response.status_code, 422)
                self.assertEqual(response.json()['error']['code'], 'validation_error')
        self.assertEqual(self.client.get(f"{PATH}/{draft['version_id']}").json()['name'], 'First writer')
        self.assertEqual(self.client.get(f'{PATH}/missing').status_code, 404)

    def test_bounded_library_lists_metadata_with_pagination(self):
        for _ in range(3):
            self.create()
        first = self.client.get(PATH, params={'limit': 2}).json()
        self.assertEqual(len(first['items']), 2)
        self.assertEqual(first['next_offset'], 2)
        second = self.client.get(PATH, params={'limit': 2, 'offset': 2}).json()
        self.assertEqual(len(second['items']), 1)
        self.assertIsNone(second['next_offset'])
        self.assertNotEqual(first['items'][0]['version_id'], second['items'][0]['version_id'])
        self.assertNotIn('ingredients', first['items'][0])
        for parameters in ({'limit': 0}, {'limit': 101}, {'offset': -1}):
            self.assertEqual(self.client.get(PATH, params=parameters).status_code, 422)

    def test_foreign_browser_requests_and_hosts_are_rejected_before_writes(self):
        for headers in ({'Origin': 'https://evil.example'}, {'Origin': 'null'},
                        {'Origin': 'http://localhost.evil.example'}, {'Sec-Fetch-Site': 'cross-site'},
                        {'Host': 'evil.example'}, {'Host': 'localhost@evil.example'}):
            with self.subTest(headers=headers):
                response = self.client.post(PATH, headers=headers, json={'creation_id': str(uuid4())})
                self.assertEqual(response.status_code, 403)
        valid = self.client.post(PATH, headers={'Origin': 'http://localhost', 'Sec-Fetch-Site': 'same-origin'},
                                 json={'creation_id': str(uuid4())})
        self.assertEqual(valid.status_code, 201)
        proxy = self.client.post(PATH, headers={'Host': '127.0.0.1:5174', 'Origin': 'http://127.0.0.1:5174'},
                                 json={'creation_id': str(uuid4())})
        self.assertEqual(proxy.status_code, 201)
        self.assertEqual(self.client.post(PATH, headers={'Origin': 'http://localhost:8080'},
                                         json={'creation_id': str(uuid4())}).status_code, 403)
        for host in ('appHomebrew:8080', '192.168.1.10:8080', '100.117.8.59:8080', '[::1]:8080'):
            self.assertEqual(self.client.get(PATH, headers={'Host': host}).status_code, 200)

    def test_json_and_streamed_body_limits_are_enforced(self):
        self.assertEqual(self.client.post(PATH, content='{}', headers={'Content-Type': 'text/plain'}).status_code, 415)
        for content in ('x' * 32769, iter([b'x' * 16000, b'x' * 17000])):
            self.assertEqual(self.client.post(PATH, content=content, headers={'Content-Type': 'application/json'}).status_code, 413)
        invalid = self.client.post(PATH, content='{', headers={'Content-Type': 'application/json'})
        self.assertEqual(invalid.status_code, 422)
        self.assertEqual(self.client.post(PATH, json={'creation_id': 'bad'}).status_code, 422)
        malformed = self.client.post(PATH, content=b'\xff', headers={'Content-Type': 'application/json'})
        self.assertEqual(malformed.status_code, 400)
        self.assertEqual(malformed.json()['error']['code'], 'invalid_request')

    def test_unavailable_database_is_sanitized_and_health_stays_live(self):
        unavailable = self.url.set(database='missing_' + uuid4().hex)
        with patch.dict('os.environ', {'DATABASE_URL': unavailable.render_as_string(hide_password=False)}):
            with TestClient(create_app(), base_url='http://localhost') as client:
                for response in (client.get(PATH), client.post(PATH, json={'creation_id': str(uuid4())}),
                                 client.get(f'{PATH}/missing/ingredients'),
                                 client.patch(f'{PATH}/missing/ingredients', json={'expected_revision': 1, 'ingredients': []})):
                    self.assertEqual(response.status_code, 503)
                    self.assertEqual(response.json()['error']['code'], 'unavailable')
                    self.assertNotIn(self.url.username, response.text)
                    self.assertNotIn(self.url.password, response.text)
                self.assertEqual(client.get('/health').status_code, 200)
