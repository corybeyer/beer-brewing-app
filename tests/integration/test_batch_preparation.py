"""UI-06 preparation check, storage, upgrades and immutable history."""
from copy import deepcopy
from dataclasses import replace
from uuid import uuid4

from alembic import command
from sqlalchemy import text

from brewery_database.recipes import PostgresRecipeDraftStore
from tests.fixtures.batch_support import published_plan, setup
from tests.fixtures.recipe_http import PATH, RecipeHTTPTestCase


class BatchPreparationHTTPTests(RecipeHTTPTestCase):
    def setUp(self):
        super().setUp()
        self.version = self.create().json()['version_id']
        self.url = f'{PATH}/{self.version}/batch-plans'
        self.store = PostgresRecipeDraftStore(self.engine)
        draft = self.store.load(self.version).draft
        self.plan = published_plan(self.version)
        self.store.save(replace(draft, name='Porter', plan=self.plan), 1)
        self.store.publish(self.version, 2)

    def test_check_does_not_save_and_retries_keep_the_original_snapshot(self):
        payload = setup()
        check = self.client.post(self.url + '/check', json=payload)
        self.assertEqual(check.status_code, 200, check.text)
        self.assertEqual(check.json(), dict(version_id=self.version, creation_id=payload['creation_id'],
                                             ready=True, blockers=[]))
        self.assertEqual(self.client.get(self.url).json(), [])
        saved = self.client.post(self.url, json=payload)
        self.assertEqual(saved.status_code, 201, saved.text)
        self.assertEqual(saved.json(), dict(payload, version_id=self.version))
        self.assertEqual(self.client.post(self.url, json=payload).status_code, 200)
        changed = deepcopy(payload)
        changed['preparation']['layout']['vessels'][0]['input_source'] = 'sensor'
        self.assertEqual(self.client.post(self.url, json=changed).status_code, 409)
        changed['creation_id'] = str(uuid4())
        assessment = self.client.post(self.url + '/check', json=changed).json()
        self.assertFalse(assessment['ready'])
        self.assertIn('sensor', assessment['blockers'][0])
        self.assertEqual(self.client.post(self.url, json=changed).status_code, 201)
        self.assertEqual(self.client.get(self.url).json()[-1], saved.json())
        profiles = self.client.get(PATH + '/equipment/profiles').json()
        self.assertEqual(len(profiles), 2)
        self.assertEqual(profiles[-1]['layout'], payload['preparation']['layout'])
        self.assertNotIn('transfers', profiles[-1])
        self.assertEqual(self.store.load(self.version).draft.plan, self.plan)
        with self.assertRaisesRegex(RuntimeError, 'Batch preparation exists'):
            command.downgrade(self.config, '0011_batch_substitutions')

    def test_bad_references_quantities_and_overallocation_leave_no_plan(self):
        for group, field, bad in [('portions', 'quantity', '3'), ('portions', 'quantity', 0.1),
                                  ('portions', 'ingredient_id', 'other'), ('transfers', 'step_id', 'other'),
                                  ('transfers', 'source', 'hlt'), ('transfers', 'volume_ml', True),
                                  ('vessels', 'capacity_ml', 0), ('vessels', 'input_source', 'auto')]:
            payload = setup()
            prep = payload['preparation']
            (prep['layout'] if group == 'vessels' else prep)[group][0][field] = bad
            for endpoint in [self.url, self.url + '/check']:
                with self.subTest(field=field, bad=bad, endpoint=endpoint):
                    self.assertEqual(self.client.post(endpoint, json=payload).status_code, 422)
        self.assertEqual(self.client.get(self.url).json(), [])

    def test_legacy_plan_survives_upgrade_without_invented_equipment(self):
        command.downgrade(self.config, '0011_batch_substitutions')
        with self.engine.begin() as db:
            db.execute(text("""INSERT INTO batch_plan
                (creation_id, version_id, name, planned_date, volume_ml, equipment)
                VALUES (:id, :version, 'Older', CURRENT_DATE, 19000, 'Cooler')"""),
                {'id': uuid4(), 'version': self.version})
        command.upgrade(self.config, 'head')
        old = self.client.get(self.url).json()[0]
        self.assertIsNone(old['preparation'])
        self.assertEqual(old['equipment'], 'Cooler')

    def test_session_history_checks_confirmation_and_recovers_retries(self):
        payload = setup()
        path = PATH + '/batch-plans/'
        url = path + payload['creation_id'] + '/session'
        history = path + 'history?status='
        start = dict(action='start', confirmed=True)
        finish = dict(action='complete', confirmed=True)
        self.assertEqual(self.client.post(url, json=start).status_code, 404)
        command.downgrade(self.config, '0012_batch_preparation')
        saved = self.client.post(self.url, json=payload)
        command.upgrade(self.config, 'head')
        self.assertEqual(self.client.get(history+'planned').json()['items'][0]['plan'], saved.json())
        self.assertEqual(self.client.post(url, json=finish).status_code, 409)
        for invalid in [False, 1, 'yes']:
            self.assertEqual(self.client.post(url, json=dict(start, confirmed=invalid)).status_code, 422)
        active = self.client.post(url, json=start)
        self.assertEqual(active.status_code, 200, active.text)
        self.assertIsNone(active.json()['completed_at'])
        self.assertEqual(self.client.post(url, json=start).json(), active.json())
        self.assertEqual(self.client.get(history+'planned').json()['items'], [])
        self.assertEqual(self.client.get(history+'active').json()['items'][0]['started_at'], active.json()['started_at'])
        done = self.client.post(url, json=finish)
        self.assertIsNotNone(done.json()['completed_at'])
        self.assertEqual(self.client.post(url, json=finish).json(), done.json())
        self.assertEqual(self.client.post(url, json=start).status_code, 409)
        self.assertEqual(self.client.get(history+'completed').json()['items'][0]['plan'], saved.json())
        with self.assertRaisesRegex(RuntimeError, 'Brew sessions'):
            command.downgrade(self.config, '0012_batch_preparation')

    def test_incomplete_plans_remain_planned_and_history_paginates(self):
        for index in range(11):
            payload = dict(setup(), review=[], name=str(index))
            self.assertEqual(self.client.post(self.url, json=payload).status_code, 201)
        path = PATH + '/batch-plans/'
        response = self.client.post(path + payload['creation_id'] + '/session', json=dict(action='start', confirmed=True))
        self.assertEqual(response.status_code, 422)
        self.assertIn('Review ingredients', response.text)
        self.assertEqual(self.client.get(path+'history?status=active').json()['items'], [])
        first = self.client.get(path+'history').json()
        self.assertEqual(first['next_offset'], 10)
        self.assertEqual(len(first['items']), 10)
        self.assertEqual(self.client.get(path+'history?offset=10').json()['items'][0]['plan']['name'], '0')

    def test_two_clients_share_one_start_and_one_completion(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier
        from uuid import UUID
        from brewery_database.batch_plans import PostgresBatchPlans
        payload = setup()
        self.assertEqual(self.client.post(self.url, json=payload).status_code, 201)
        key = UUID(payload['creation_id'])
        plans = PostgresBatchPlans(self.engine)
        for action in ('start', 'complete'):
            barrier = Barrier(2)

            def confirm():
                barrier.wait(timeout=5)
                return plans.confirm(key, action)

            with ThreadPoolExecutor(max_workers=2) as workers:
                results = [workers.submit(confirm) for _ in range(2)]
                self.assertEqual(results[0].result(), results[1].result())
        self.assertEqual(len(plans.history(0, 'completed')['items']), 1)
