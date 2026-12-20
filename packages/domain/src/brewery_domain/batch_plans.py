"""Batch changes refer to one ingredient in the frozen recipe (UI-06, AC-11)."""
from decimal import Decimal
from typing import Literal

from .recipe_plan import PlanIssue
from .recipes import DraftConflict, DraftNotFound, InvalidDraft


ReviewItem = Literal['recipe', 'ingredients', 'equipment', 'volume']


def require_published_version(status: str | None) -> None:
    if status is None:
        raise DraftNotFound('Recipe version not found.')
    if status != 'published':
        raise DraftConflict('Publish this version before planning a batch.')


def validate_replacement_quantity(quantity: Decimal) -> None:
    if not quantity.is_finite() or quantity <= 0:
        raise ValueError('Use a positive replacement quantity.')


def validate_review(items: list[ReviewItem]) -> None:
    if len(set(items)) != len(items):
        raise ValueError('Each review item can only be recorded once.')



def validate_substitution_sources(ingredient_ids: set[str], requested: list[str]) -> None:
    seen = set()
    issues = []
    for index, source in enumerate(requested):
        path = f'substitutions[{index}].ingredient_id'
        if source not in ingredient_ids:
            issues.append(PlanIssue('unknown_ingredient', path, 'Choose an ingredient from this recipe version.'))
        elif source in seen:
            issues.append(PlanIssue('duplicate_ingredient', path, 'Choose one replacement per ingredient.'))
        seen.add(source)
    if issues:
        raise InvalidDraft(tuple(issues))
