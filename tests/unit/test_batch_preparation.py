"""Pure batch readiness checks for UI-06, AC-04, AC-08 and AC-11."""
import unittest

from brewery_domain.batch_preparation import assess_preparation
from brewery_domain.recipes import InvalidDraft
from tests.fixtures.batch_support import published_plan, setup


class BatchPreparationTests(unittest.TestCase):
    def setUp(self):
        self.plan = published_plan()
        self.fields = setup()
        self.prep = self.fields['preparation']
        self.layout = self.prep['layout']

    def check(self):
        return assess_preparation(self.plan, self.fields)

    def test_exact_split_matches_changed_total_without_rewriting_the_recipe(self):
        self.assertEqual(self.check(), [])
        self.prep['portions'][1]['quantity'] = '0.1'
        self.assertTrue(any('remaining Dark malt' in note for note in self.check()))
        self.prep['portions'][1]['quantity'] = '0.100000000002'
        with self.assertRaises(InvalidDraft) as error:
            self.check()
        self.assertEqual(error.exception.issues[0].code, 'over_allocated')
        self.assertEqual(self.plan, published_plan())

    def test_sensor_selection_cannot_imply_live_input(self):
        self.layout['vessels'][1]['input_source'] = 'sensor'
        self.assertTrue(any('no verified sensor' in note for note in self.check()))
        self.layout['vessels'][1]['input_source'] = 'manual'
        self.assertEqual(self.check(), [])

    def test_capacity_review_and_routes_can_block_readiness_together(self):
        self.fields['review'] = ['recipe', 'equipment']
        self.layout['vessels'][1]['capacity_ml'] = 18000
        self.prep['transfers'].pop()
        notes = self.check()
        self.assertIn('Review ingredients.', notes)
        self.assertIn('Review volume.', notes)
        self.assertTrue(any('capacity is below' in note for note in notes))
        self.assertTrue(any('exceeds' in note for note in notes))
        self.assertTrue(any('to fermenter' in note for note in notes))

    def test_split_delivery_must_match_batch_volume(self):
        last = self.prep['transfers'][-1]
        last['volume_ml'] = 10000
        self.assertTrue(any('total transferred' in note for note in self.check()))
        self.prep['transfers'].append(dict(last, step_id='boil', volume_ml=9000))
        self.assertEqual(self.check(), [])
        last['volume_ml'] = 19000
        self.assertTrue(any('total transferred' in note for note in self.check()))

    def test_duplicate_roles_connections_and_assignments_are_invalid(self):
        for rows in (self.layout['vessels'], self.layout['connections'], self.prep['transfers']):
            rows.append(rows[0])
            with self.assertRaises(InvalidDraft):
                self.check()
            rows.pop()

    def test_only_resolved_vessel_and_recipe_references_are_accepted(self):
        for row, field, value in [
            (self.layout['connections'][0], 'target', 'mash'),
            (self.layout['connections'][0], 'target', 'hlt'),
            (self.prep['transfers'][0], 'source', 'fermenter'),
            (self.prep['transfers'][0], 'step_id', 'unknown'),
            (self.prep['portions'][0], 'step_id', 'unknown'),
            (self.prep['portions'][0], 'ingredient_id', 'unknown'),
            (self.prep['portions'][0], 'quantity', '0'),
        ]:
            original = row[field]
            row[field] = value
            with self.subTest(field=field, value=value), self.assertRaises(InvalidDraft):
                self.check()
            row[field] = original
