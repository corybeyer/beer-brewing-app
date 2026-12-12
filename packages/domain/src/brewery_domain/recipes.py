"""Draft storage contract; no HTTP, database, or publication dependencies."""
from collections import Counter
from dataclasses import dataclass, replace
from decimal import Decimal
from typing import Literal, Protocol
from uuid import NAMESPACE_URL, UUID, uuid5

from .recipe_plan import Addition, Ingredient, PlanIssue, RecipePlan, Step, validate_plan
from .recipe_details import RecipeDetails


@dataclass(frozen=True)
class RecipeDraft:
    recipe_id: str
    version_number: int
    plan: RecipePlan
    name: str | None = None
    description: str | None = None


@dataclass(frozen=True)
class StoredDraft:
    draft: RecipeDraft
    edit_revision: int


@dataclass(frozen=True)
class RecipeOverview:
    recipe_id: str
    version_id: str
    version_number: int
    name: str | None
    description: str | None
    edit_revision: int
    status: Literal['draft', 'published'] = 'draft'


def overview(stored: StoredDraft) -> RecipeOverview:
    draft = stored.draft
    return RecipeOverview(draft.recipe_id, draft.plan.version_id, draft.version_number,
                          draft.name, draft.description, stored.edit_revision)


class InvalidDraft(ValueError):
    def __init__(self, issues: tuple[PlanIssue, ...]):
        self.issues = issues
        super().__init__('Recipe draft validation failed.')


class DraftConflict(ValueError):
    """The draft identity exists or the caller's edit revision is stale."""


class DraftNotFound(LookupError):
    """The selected draft does not exist."""


class RecipeStorageUnavailable(RuntimeError):
    """The adapter could not complete the operation; no driver details escape."""


def validate_draft(draft: RecipeDraft) -> tuple[PlanIssue, ...]:
    issues = list(validate_plan(draft.plan))
    if not draft.recipe_id or draft.recipe_id.strip() != draft.recipe_id:
        issues.append(PlanIssue('invalid_id', 'recipe_id', 'Supply a nonempty recipe identifier without surrounding whitespace.'))
    if type(draft.version_number) is not int or draft.version_number < 1:
        issues.append(PlanIssue('invalid_version', 'version_number', 'Version numbers must be positive integers.'))
    if draft.name is not None and not draft.name.strip():
        issues.append(PlanIssue('invalid_name', 'name', 'Supply a recipe name, or leave it absent.'))
    return tuple(issues)


class RecipeDraftStore(Protocol):
    def create(self, draft: RecipeDraft) -> StoredDraft: ...

    def load(self, version_id: str) -> StoredDraft | None: ...

    def save(self, draft: RecipeDraft, expected_revision: int) -> StoredDraft: ...

    def load_overview(self, version_id: str) -> RecipeOverview | None: ...

    def publish(self, version_id: str, expected_revision: int) -> RecipeOverview: ...

    def list_drafts(self, limit: int, offset: int, name_query: str = '',
                    include_published: bool = False) -> tuple[RecipeOverview, ...]: ...


class RecipeDetailsStore(Protocol):
    def load(self, version_id: str) -> tuple[int, RecipeDetails] | None: ...

    def save(self, version_id: str, expected_revision: int,
             details: RecipeDetails) -> tuple[int, RecipeDetails]: ...


class RecipeDraftService:
    def __init__(self, store: RecipeDraftStore):
        self.store = store

    def create_empty(self, creation_id: UUID) -> tuple[RecipeOverview, bool]:
        version_id = str(uuid5(NAMESPACE_URL, f'brewery:recipe-draft:{creation_id}:1'))
        draft = RecipeDraft(str(creation_id), 1, RecipePlan(version_id))
        try:
            return overview(self.store.create(draft)), True
        except DraftConflict:
            existing = self.store.load_overview(version_id)
            if existing is None or existing.recipe_id != str(creation_id) or existing.version_number != 1:
                raise
            return existing, False

    def load(self, version_id: str) -> RecipeOverview:
        value = self.store.load_overview(version_id)
        if value is None:
            raise DraftNotFound('The recipe version does not exist.')
        return value

    def publish(self, version_id: str, expected_revision: int) -> RecipeOverview:
        return self.store.publish(version_id, expected_revision)

    def update_overview(self, version_id: str, expected_revision: int,
                        name: str | None, description: str | None) -> RecipeOverview:
        current = self.store.load(version_id)
        if current is None:
            raise DraftNotFound('The recipe draft does not exist.')
        proposed = replace(current.draft, name=name, description=description)
        return overview(self.store.save(proposed, expected_revision))

    def load_ingredients(self, version_id: str) -> StoredDraft:
        stored = self.store.load(version_id)
        if stored is None:
            raise DraftNotFound('The recipe draft does not exist.')
        return stored

    def update_ingredients(self, version_id: str, expected_revision: int,
                           ingredients: tuple[Ingredient, ...]) -> StoredDraft:
        current = self.load_ingredients(version_id)
        plan = replace(current.draft.plan, ingredients=ingredients)
        return self.store.save(replace(current.draft, plan=plan), expected_revision)

    def load_steps(self, version_id: str) -> StoredDraft:
        stored = self.store.load(version_id)
        if stored is None:
            raise DraftNotFound('The recipe draft does not exist.')
        return stored

    def update_steps(self, version_id: str, expected_revision: int,
                     steps: tuple[Step, ...], additions: tuple[Addition, ...] | None = None, *,
                     preserve_timing: frozenset[str] = frozenset()) -> StoredDraft:
        current = self.load_steps(version_id)
        if current.edit_revision != expected_revision:
            raise DraftConflict('The recipe draft edit revision is stale.')
        original = current.draft.plan
        if preserve_timing:
            previous = {step.id: step for step in original.steps if step.id in preserve_timing}
            steps = tuple(replace(step, duration_seconds=previous[step.id].duration_seconds,
                                  offset_seconds=previous[step.id].offset_seconds)
                          if step.id in previous else step for step in steps)
        if additions is not None:
            existing = Counter((item, item.quantity.as_tuple().exponent)
                               for item in original.additions if item.quantity is not None)
            ingredients = {item.id: item for item in original.ingredients}
            issues = []
            for index, addition in enumerate(additions):
                amount = addition.quantity
                if not isinstance(amount, Decimal) or not amount.is_finite():
                    continue
                scale = amount.as_tuple().exponent
                stored_value = (addition, scale)
                if existing[stored_value]:
                    existing[stored_value] -= 1
                    continue
                path = f'additions[{index}].quantity'
                if amount.adjusted() >= 12 or scale < -12:
                    issues.append(PlanIssue('invalid_quantity', path,
                        'Use up to 12 integer digits and 12 decimal places for a portion amount.'))
                    continue
                ingredient = ingredients.get(addition.ingredient_id)
                if ingredient is not None and (
                        addition.unit is None or ingredient.unit is None or ingredient.quantity is None):
                    issues.append(PlanIssue('missing_ingredient_amount', path,
                        'Save the ingredient total and unit before assigning a portion amount.'))
            if issues:
                raise InvalidDraft(tuple(issues))
        plan = replace(original, steps=steps, additions=original.additions if additions is None else additions)
        return self.store.save(replace(current.draft, plan=plan), expected_revision)


class RecipeDetailsService:
    def __init__(self, store: RecipeDetailsStore):
        self.store = store

    def load(self, version_id: str) -> tuple[int, RecipeDetails]:
        result = self.store.load(version_id)
        if result is None:
            raise DraftNotFound('The recipe draft does not exist.')
        return result

    def update(self, version_id: str, expected_revision: int,
               details: RecipeDetails) -> tuple[int, RecipeDetails]:
        return self.store.save(version_id, expected_revision, details)
