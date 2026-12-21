"""Persisted UI-01 timeline, repeat confirmations and cross-batch boundaries."""
from uuid import uuid4

from tests.fixtures.batch_support import save_ready_batch
from tests.fixtures.recipe_http import RecipeHTTPTestCase, PATH


class BrewDayTests(RecipeHTTPTestCase):
    def setUp(self):
        super().setUp()
        self.plans, self.key = save_ready_batch(self.engine)
        self.path = f'{PATH}/batch-plans/{self.key}/events'
        self.plans.confirm(self.key, 'start')
        self.count = 0

    def record(self, action, status=200, **fields):
        body = dict(event_id=str(uuid4()), expected_count=self.count, confirmed=True,
                    command=dict(action=action, **fields))
        response = self.client.post(self.path, json=body)
        self.assertEqual(response.status_code, status, response.text)
        if status == 200:
            self.count += 1
            self.assertEqual(len(response.json()['events']), self.count)
        return body

    def test_timeline_recovers_actions_and_protects_completed_sessions(self):
        self.record('start_step', step_id='mash')
        self.record('start_step', step_id='boil')
        self.record('pause', step_id='mash')
        self.record('addition', 422, step_id='mash', item_index=0)
        self.record('transfer', step_id='boil', item_index=0)
        self.record('resume', step_id='mash')
        self.record('finish_step', 422, step_id='mash')
        self.record('addition', 422, step_id='mash', item_index=1)
        self.record('addition', step_id='mash', item_index=0)
        self.record('addition', 422, step_id='mash', item_index=0)
        self.record('finish_step', step_id='mash')
        self.record('reading', vessel='kettle', purpose='Pre-boil', value='1.046', unit='SG')
        body = self.record('note', note='Foam falling')
        events = self.client.get(self.path).json()['events']
        self.assertEqual(events[3]['item']['volume_ml'], 19000)
        self.assertEqual(events[5]['item']['quantity'], '2.999999999999')
        self.assertEqual(events[-2]['value'], '1.046')
        self.assertEqual(self.client.post(self.path, json=body).json()['events'], events)
        self.assertEqual(self.client.post(self.path, json=dict(body, event_id=str(uuid4()))).status_code, 409)
        body['command']['note'] = 'Different'
        self.assertEqual(self.client.post(self.path, json=body).status_code, 409)
        self.plans.confirm(self.key, 'complete')
        self.record('note', 409, note='Closed')
        self.assertEqual(self.client.get(self.path).json()['events'], events)

    def test_invalid_events_do_not_change_history(self):
        self.record('start_step', 422, step_id='foreign')
        self.record('reading', 422, purpose='Mash', vessel='hlt', value='70', unit='°C')
        self.record('reading', 422, purpose='Mash', vessel='mash', value='-1', unit='SG')
        self.record('reading', 422, purpose='Mash', vessel='mash', value='NaN', unit='°C')
        self.record('note', 422, note='  ')
        self.record('note', 422, note='test', step_id='mash')
        self.record('pause', 422, step_id='boil')
        self.assertEqual(self.client.get(self.path).json()['events'], [])

    def test_simultaneous_devices_cannot_record_the_same_portion_twice(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier
        from brewery_database.brew_day import PostgresBrewDay
        from brewery_domain.recipes import DraftConflict

        self.record('start_step', step_id='mash')
        barrier = Barrier(2)
        store = PostgresBrewDay(self.engine)

        def confirm():
            barrier.wait(timeout=5)
            try:
                store.timeline(self.key, dict(event_id=uuid4(), expected_count=1,
                                             command=dict(action='addition', step_id='mash', item_index=0)))
                return 'saved'
            except DraftConflict:
                return 'conflict'

        with ThreadPoolExecutor(max_workers=2) as workers:
            results = [workers.submit(confirm) for _ in range(2)]
            self.assertCountEqual([job.result() for job in results], ['saved', 'conflict'])
        self.assertEqual(len(store.timeline(self.key)['events']), 2)
