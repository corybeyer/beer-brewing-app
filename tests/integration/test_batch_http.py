"""Batch API integration against PostgreSQL."""
from dataclasses import replace
from uuid import uuid4
from decimal import Decimal

from alembic import command
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from brewery_database.recipes import PostgresRecipeDraftStore
from brewery_domain.recipe_plan import Ingredient, RecipePlan, Step
from tests.fixtures.recipe_http import PATH, RecipeHTTPTestCase


class BatchHTTPTests(RecipeHTTPTestCase):
    def test_manual_plan_stays_with_original_after_revision_and_retries(self):
        version = self.create().json()['version_id']
        base = f'{PATH}/{version}'
        url = base + '/batch-plans'
        setup = {'creation_id': str(uuid4()), 'name': 'Winter ale', 'equipment': 'Cooler mash tun',
                 'planned_date': '2027-01-01', 'volume_ml': 18927}
        self.assertEqual(self.client.post(url, json=setup).status_code, 409)
        self.assertEqual(self.client.get(PATH + '/missing/batch-plans').status_code, 404)
        store = PostgresRecipeDraftStore(self.engine)
        plan = RecipePlan(version,
            ingredients=(Ingredient('malt', version, Decimal('4'), 'kg', 'Pale malt', 'grain'),),
            steps=(Step('mash', version, title='Mash', instructions='Mix grain and water.'),))
        store.save(replace(store.load(version).draft, plan=plan, name='Original'), 1)
        store.publish(version, 2)
        for invalid in [{'equipment': '  '}, {'planned_date': '2027-02-29'}, {'volume_ml': 0}, {'volume_ml': True}]:
            self.assertEqual(self.client.post(url, json={**setup, **invalid}).status_code, 422)
        saved = self.client.post(url, json=setup)
        self.assertEqual(saved.status_code, 201, saved.text)
        self.assertEqual(saved.json(), dict(setup, version_id=version, review=[], profile_name=None, substitutions=[], preparation=None))
        self.assertEqual(self.client.post(url, json=setup).status_code, 200)
        self.assertEqual(self.client.post(url, json=dict(setup, volume_ml=10000)).status_code, 409)
        child = self.client.post(base + '/revisions', json={'creation_id': str(uuid4())}).json()['version_id']
        copy = store.load(child).draft
        altered = replace(copy.plan, ingredients=(replace(copy.plan.ingredients[0], quantity=Decimal('5')),))
        store.save(replace(copy, name='Stronger', plan=altered), 1)
        store.publish(child, 2)
        self.assertEqual(self.client.get(f'{PATH}/{child}/batch-plans').json(), [])
        self.assertEqual(self.client.get(url).json(), [saved.json()])
        self.assertEqual(store.load(saved.json()['version_id']).draft.plan, plan)
        with self.assertRaises(IntegrityError), self.engine.begin() as connection:
            connection.execute(text("UPDATE batch_plan SET name = 'Changed'"))
        with self.assertRaisesRegex(RuntimeError, 'Saved batch plans'):
            command.downgrade(self.config, '0008_recipe_revisions')

    def test_batch_substitutions_are_exact_local_and_immutable(self):
        from tests.fixtures.proposal_support import seed_proposal
        seed_proposal(self.engine)
        store = PostgresRecipeDraftStore(self.engine)
        store.publish('v1', 1)
        original = store.load('v1')
        plans = PATH + '/v1/batch-plans'
        setup = dict(creation_id=str(uuid4()), name='Hoppy', equipment='Kettle',
                     planned_date='2027-02-01', volume_ml=19000)
        swap = dict(ingredient_id='hops', name='Cascade', quantity='0.123456789012', notes='Local supply')
        for invalid in [dict(ingredient_id='missing'), dict(name='  '), dict(quantity='0'),
                        dict(quantity='0.1234567890123'), dict(quantity=2), dict(unit='kg')]:
            self.assertEqual(self.client.post(plans, json=dict(setup, substitutions=[{**swap, **invalid}])).status_code, 422)
        self.assertEqual(self.client.post(plans, json=dict(setup, substitutions=[swap, swap])).status_code, 422)
        self.assertEqual(self.client.get(plans).json(), [])
        with self.assertRaisesRegex(IntegrityError, 'distinct recipe ingredient'), self.engine.begin() as connection:
            connection.execute(text("""INSERT INTO batch_plan
                (creation_id, version_id, name, planned_date, volume_ml, equipment, substitutions)
                VALUES (:id, 'v1', 'Invalid', CURRENT_DATE, 19000, 'Pot',
                        jsonb_build_array(jsonb_build_object('ingredient_id', 'missing')))"""), {'id': uuid4()})
        payload = dict(setup, substitutions=[swap, dict(swap, ingredient_id='extract', name='Amber DME')])
        result = self.client.post(plans, json=payload)
        self.assertEqual(result.status_code, 201, result.text)
        self.assertEqual(result.json()['substitutions'], payload['substitutions'])
        self.assertEqual(self.client.post(plans, json=payload).status_code, 200)
        self.assertEqual(self.client.post(plans, json=setup).status_code, 409)
        self.assertEqual(self.client.get(plans).json(), [result.json()])
        self.assertEqual(store.load('v1'), original)
        with self.assertRaisesRegex(RuntimeError, 'Saved substitutions'):
            command.downgrade(self.config, '0010_batch_review')

    def test_equipment_presets_and_reviews_preserve_each_snapshot(self):
        from tests.fixtures.proposal_support import seed_proposal
        seed_proposal(self.engine)
        PostgresRecipeDraftStore(self.engine).publish('v1', 1)
        plans = PATH + '/v1/batch-plans'
        profiles = PATH + '/equipment/profiles'
        command.downgrade(self.config, '0009_batch_plans')
        with self.engine.begin() as connection:
            connection.execute(text("""INSERT INTO batch_plan
                (creation_id, version_id, name, planned_date, volume_ml, equipment)
                VALUES (:id, 'v1', 'Old', CURRENT_DATE, 19000, 'Pot')"""), {'id': uuid4()})
        command.upgrade(self.config, 'head')
        original = self.client.get(plans).json()[0]
        self.assertEqual(original['review'], [])
        self.assertEqual(original['substitutions'], [])
        self.assertIsNone(original['profile_name'])
        self.assertEqual(self.client.get(profiles).json(), [])
        setup = dict(creation_id=str(uuid4()), name='New', equipment='Cooler', profile_name='Garage',
                     review=['recipe', 'equipment'], planned_date='2027-02-01', volume_ml=19000)
        for invalid in [{'review': ['volume', 'volume']}, {'review': ['started']}, {'profile_name': '  '}]:
            self.assertEqual(self.client.post(plans, json={**setup, **invalid}).status_code, 422)
        first = self.client.post(plans, json=setup)
        self.assertEqual(first.status_code, 201, first.text)
        self.assertEqual(self.client.post(plans, json=setup).status_code, 200)
        self.assertEqual(self.client.post(plans, json=dict(setup, review=[])).status_code, 409)
        for _ in range(2):
            changed = dict(setup, creation_id=str(uuid4()), equipment='Kettle', review=[])
            self.assertEqual(self.client.post(plans, json=changed).status_code, 201)
        self.assertEqual(self.client.get(profiles).json(), [
            {'layout': None, 'profile_name': 'Garage', 'equipment': 'Kettle'}, {'layout': None, 'profile_name': 'Garage', 'equipment': 'Cooler'}])
        self.assertEqual(self.client.get(plans).json()[-2:], [first.json(), original])
        with self.assertRaisesRegex(RuntimeError, 'Saved batch reviews'):
            command.downgrade(self.config, '0009_batch_plans')
