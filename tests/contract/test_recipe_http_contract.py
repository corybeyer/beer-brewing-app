"""Published v1 schemas must match the implemented transport models."""
import json
from pathlib import Path
import unittest

from brewery_api.batch_http import BrewTimelineV1, BrewEventRequestV1, BatchHistoryV1, BatchConfirmationV1, BrewSessionV1, BatchCheckV1, BatchPlanV1, BatchSetupV1, EquipmentPresetV1
from brewery_api.conversion_http import ApplyConversionV1, ConversionRequestV1, ConversionResponseV1, GrainProfileV1
from brewery_api.recipe_boundary import RecipeErrorV1
from brewery_api.recipe_models import CreateDraftV1, RecipeOverviewV1
from brewery_api.recipe_http import (
    DraftPageV1, IngredientsV1, PublicationCheckV1, PublishRecipeV1, RecipeDetailsV1, StepsV1,
    UpdateIngredientsV1, UpdateOverviewV1, UpdateRecipeDetailsV1, UpdateStepsV1,
)


class HTTPContractTests(unittest.TestCase):
    def check_schemas(self, feature, models):
        folder = Path(__file__).resolve().parents[2] / 'packages/communications/contracts' / feature / 'v1'
        self.assertEqual({p.name for p in folder.glob('*.schema.json')}, {f'{name}.schema.json' for name in models})
        for name, model in models.items():
            with self.subTest(schema=name):
                self.assertEqual(json.loads((folder / f'{name}.schema.json').read_text()), {
                    '$schema': 'https://json-schema.org/draft/2020-12/schema', **model.model_json_schema()})

    def test_recipes(self):
        self.check_schemas('recipes', {
            'create-draft': CreateDraftV1, 'update-overview': UpdateOverviewV1, 'overview': RecipeOverviewV1,
            'publication-check': PublicationCheckV1, 'publish-recipe': PublishRecipeV1, 'draft-page': DraftPageV1,
            'ingredients': IngredientsV1, 'update-ingredients': UpdateIngredientsV1, 'error': RecipeErrorV1,
            'steps': StepsV1, 'update-steps': UpdateStepsV1, 'recipe-details': RecipeDetailsV1,
            'update-recipe-details': UpdateRecipeDetailsV1,
        })

    def test_batches(self):
        self.check_schemas('batches', {
            'brew-event-request': BrewEventRequestV1, 'brew-timeline': BrewTimelineV1,
            'batch-history': BatchHistoryV1, 'batch-confirmation': BatchConfirmationV1, 'brew-session': BrewSessionV1,
            'batch-check': BatchCheckV1, 'batch-setup': BatchSetupV1, 'batch-plan': BatchPlanV1, 'equipment-preset': EquipmentPresetV1,
        })

    def test_conversions(self):
        self.check_schemas('conversions', {
            'create-conversion': ConversionRequestV1, 'apply-conversion': ApplyConversionV1,
            'conversion-preview': ConversionResponseV1, 'grain-profile': GrainProfileV1,
        })
