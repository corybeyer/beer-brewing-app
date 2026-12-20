"""Review the supported fields in a saved recipe draft before publication."""
from dataclasses import replace

from .recipe_plan import PlanIssue
from .recipes import DraftConflict, DraftNotFound, RecipeDraft, RecipeDraftStore, validate_draft


def check_saved_publication(store: RecipeDraftStore, version_id: str, expected_revision: int) -> tuple[PlanIssue, ...]:
    stored = store.load(version_id)
    if stored is None:
        raise DraftNotFound('The recipe draft does not exist.')
    if stored.edit_revision != expected_revision:
        raise DraftConflict('The recipe draft edit revision is stale.')
    return publication_issues(stored.draft)


def publication_issues(draft: RecipeDraft) -> tuple[PlanIssue, ...]:
    issues = list(validate_draft(draft))

    def missing(path: str, message: str) -> None:
        issues.append(PlanIssue('required_for_publication', path, message))

    if draft.name is None:
        missing('name', 'Add a recipe name.')
    if not draft.plan.ingredients:
        missing('ingredients', 'Add at least one ingredient.')
    if not draft.plan.steps:
        missing('steps', 'Add at least one brewing step.')

    for index, ingredient in enumerate(draft.plan.ingredients):
        path = f'ingredients[{index}]'
        label = f'ingredient {index + 1}'
        if not (ingredient.name or '').strip():
            missing(f'{path}.name', f'Add a name for {label}.')
        if ingredient.category is None:
            missing(f'{path}.category', f'Choose a category for {label}.')
        if ingredient.quantity is None:
            missing(f'{path}.quantity', f'Enter a quantity for {label}.')
        if ingredient.unit is None:
            missing(f'{path}.unit', f'Choose a unit for {label}.')

    for index, step in enumerate(draft.plan.steps):
        path = f'steps[{index}]'
        label = f'step {index + 1}'
        if not (step.title or '').strip():
            missing(f'{path}.title', f'Add a title for {label}.')
        if not (step.instructions or '').strip():
            missing(f'{path}.instructions', f'Add brewing instructions for {label}.')
        if step.anchor_step_id is not None and step.offset_seconds is None:
            missing(f'{path}.timing.offset_seconds', f'Enter an offset for {label}, including zero if it starts with its anchor.')

    for index, addition in enumerate(draft.plan.additions):
        path = f'additions[{index}]'
        label = f'scheduled portion {index + 1}'
        if addition.quantity is None:
            missing(f'{path}.quantity', f'Enter a quantity for {label}.')
        if addition.unit is None:
            missing(f'{path}.unit', f'Choose a unit for {label}.')

    return tuple(issues)


def copy_recipe_version(source: RecipeDraft, version_id: str, version_number: int) -> RecipeDraft:
    """Keep version-local record IDs and links while assigning the new owner."""
    plan = source.plan
    return replace(source, version_number=version_number, plan=replace(plan,
        version_id=version_id,
        ingredients=tuple(replace(item, version_id=version_id) for item in plan.ingredients),
        steps=tuple(replace(item, version_id=version_id) for item in plan.steps),
        additions=tuple(replace(item, version_id=version_id) for item in plan.additions),
    ))
