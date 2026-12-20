"""Batch planning invariants independent of HTTP and persistence."""
from decimal import Decimal
import unittest

from brewery_domain.batch_plans import (
    require_published_version, validate_replacement_quantity, validate_review, validate_substitution_sources,
)
from brewery_domain.recipes import DraftConflict, DraftNotFound, InvalidDraft


class BatchPlanTests(unittest.TestCase):
    def test_only_published_versions_can_supply_plans(self):
        require_published_version('published')
        with self.assertRaises(DraftNotFound):
            require_published_version(None)
        with self.assertRaises(DraftConflict):
            require_published_version('draft')

    def test_reviews_can_be_partial_but_must_be_unique(self):
        validate_review([])
        validate_review(['ingredients', 'volume'])
        with self.assertRaises(ValueError):
            validate_review(['equipment', 'equipment'])

    def test_replacement_quantities_are_positive_and_finite(self):
        validate_replacement_quantity(Decimal('0.000000000001'))
        for value in ('0', '-1', 'NaN', 'Infinity'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                validate_replacement_quantity(Decimal(value))

    def test_substitution_errors_point_to_duplicate_and_unknown_rows(self):
        with self.assertRaises(InvalidDraft) as error:
            validate_substitution_sources({'malt'}, ['malt', 'malt', 'other'])
        self.assertEqual([(issue.code, issue.path) for issue in error.exception.issues], [
            ('duplicate_ingredient', 'substitutions[1].ingredient_id'),
            ('unknown_ingredient', 'substitutions[2].ingredient_id'),
        ])
