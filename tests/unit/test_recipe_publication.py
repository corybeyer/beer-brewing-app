from dataclasses import replace
from decimal import Decimal
import unittest

from brewery_domain.recipe_plan import Addition, Ingredient, RecipePlan, Step
from brewery_domain.recipe_publication import publication_issues
from brewery_domain.recipes import RecipeDraft, validate_draft


class RecipePublicationTests(unittest.TestCase):
    def complete_draft(self):
        ingredients = (Ingredient('hops', 'v1', Decimal('2'), 'oz', 'Cascade', 'hops'),)
        steps = (Step('boil', 'v1', title='Boil', instructions='Bring the wort to a boil.', duration_seconds=3600),
                 Step('hops', 'v1', anchor_step_id='boil', title='Add hops',
                      instructions='Stir in the measured hops.', offset_seconds=0))
        portions = (Addition('v1', 'hops', 'hops', Decimal('2'), 'oz'),)
        return RecipeDraft('recipe', 1, RecipePlan('v1', ingredients, steps, portions), 'Pale ale')

    def test_empty_draft_can_save_but_fails_the_publication_check(self):
        draft = RecipeDraft('recipe', 1, RecipePlan('v1'))
        self.assertEqual(validate_draft(draft), ())
        self.assertEqual([item.path for item in publication_issues(draft)], ['name', 'ingredients', 'steps'])

    def test_complete_recipe_passes_with_optional_fields_absent(self):
        self.assertEqual(publication_issues(self.complete_draft()), ())

    def test_missing_details_and_scheduled_values_are_actionable(self):
        draft = self.complete_draft()
        plan = replace(draft.plan,
            ingredients=(Ingredient('hops', 'v1', name='   '),),
            steps=(draft.plan.steps[0], replace(draft.plan.steps[1], title=None, instructions='  ', offset_seconds=None)),
            additions=(Addition('v1', 'hops', 'hops'),))
        self.assertEqual(validate_draft(replace(draft, plan=plan)), ())
        issues = publication_issues(replace(draft, plan=plan))
        self.assertEqual([issue.path for issue in issues], [
            'ingredients[0].name', 'ingredients[0].category', 'ingredients[0].quantity', 'ingredients[0].unit',
            'steps[1].title', 'steps[1].instructions', 'steps[1].timing.offset_seconds',
            'additions[0].quantity', 'additions[0].unit',
        ])
        self.assertTrue(all(issue.code == 'required_for_publication' for issue in issues))

    def test_structural_rules_still_apply(self):
        draft = self.complete_draft()
        steps = (draft.plan.steps[0], replace(draft.plan.steps[1], offset_seconds=3601))
        issues = publication_issues(replace(draft, plan=replace(draft.plan, steps=steps)))
        self.assertEqual([issue.code for issue in issues], ['offset_after_anchor'])
