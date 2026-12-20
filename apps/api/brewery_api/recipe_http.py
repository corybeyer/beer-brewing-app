"""Compose the v1 router and handle recipe editing, publication and revisions."""
from dataclasses import asdict
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Path, Query, Request, Response
from pydantic import Field, StrictInt, StrictStr

from brewery_database.recipes import PostgresRecipeDraftStore
from brewery_database.recipe_details import PostgresRecipeDetailsStore
from brewery_database.recipe_revisions import PostgresRecipeRevisionStore
from brewery_domain.recipe_details import RecipeDetails, VolumeTarget, normalize_details
from brewery_domain.recipe_plan import MAX_STEP_SECONDS, Addition, Ingredient, Step
from brewery_domain.recipe_publication import check_saved_publication
from brewery_domain.recipes import RecipeDetailsService, RecipeDraftService

from .recipe_models import StrictModel, CreateDraftV1, RecipeOverviewV1, overview_result
from .batch_http import install_batch_routes
from .conversion_http import install_conversion_routes
from .recipe_boundary import PREFIX, RecipeErrorV1, FieldIssueV1, install_recipe_boundary


class UpdateOverviewV1(StrictModel):
    expected_revision: Annotated[StrictInt, Field(ge=1, le=9007199254740991)]
    name: Annotated[StrictStr, Field(max_length=200)] | None
    description: Annotated[StrictStr, Field(max_length=10000)] | None


class DraftPageV1(StrictModel):
    items: Annotated[list[RecipeOverviewV1], Field(max_length=100)]
    next_offset: Annotated[int, Field(ge=1, le=100000)] | None


class IngredientV1(StrictModel):
    id: Annotated[StrictStr, Field(min_length=1, max_length=128)]
    name: Annotated[StrictStr, Field(max_length=200)] | None
    category: Literal['grain', 'hops', 'yeast', 'other'] | None
    quantity: Annotated[StrictStr, Field(pattern=r'^(0|[1-9][0-9]{0,11})(\.[0-9]{1,12})?$')] | None
    unit: Literal['g', 'kg', 'oz', 'lb', 'mL', 'L', 'US_fl_oz', 'US_gal', 'count', 'packet'] | None


class UpdateIngredientsV1(StrictModel):
    expected_revision: Annotated[StrictInt, Field(ge=1, le=9007199254740991)]
    ingredients: Annotated[list[IngredientV1], Field(max_length=100)]


class StoredIngredientV1(StrictModel):
    # Reads preserve pre-existing storage values without imposing new write limits.
    id: str
    name: str | None
    category: str | None
    quantity: str | None
    unit: str | None


class IngredientsV1(StrictModel):
    version_id: str
    edit_revision: Annotated[int, Field(ge=1, le=9007199254740991)]
    ingredients: list[StoredIngredientV1]


class StepTimingV1(StrictModel):
    duration_seconds: Annotated[StrictInt, Field(ge=0, le=MAX_STEP_SECONDS)] | None
    offset_seconds: Annotated[StrictInt, Field(ge=0, le=MAX_STEP_SECONDS)] | None


class StepV1(StrictModel):
    id: Annotated[StrictStr, Field(min_length=1, max_length=128)]
    title: Annotated[StrictStr, Field(max_length=200)] | None
    instructions: Annotated[StrictStr, Field(max_length=2000)] | None
    dependencies: Annotated[list[Annotated[StrictStr, Field(min_length=1, max_length=128)]], Field(max_length=100)]
    anchor_step_id: Annotated[StrictStr, Field(min_length=1, max_length=128)] | None
    timing: StepTimingV1 | None = None


class StepAdditionV1(StrictModel):
    step_id: Annotated[StrictStr, Field(min_length=1, max_length=128)]
    ingredient_id: Annotated[StrictStr, Field(min_length=1, max_length=128)]
    # Accept exact stored numerics on replacement. The service caps precision for new changes.
    quantity: Annotated[StrictStr, Field(max_length=147456, pattern=r'^(0|[1-9][0-9]*)(\.[0-9]+)?$')] | None
    unit: Literal['g', 'kg', 'oz', 'lb', 'mL', 'L', 'US_fl_oz', 'US_gal', 'count', 'packet'] | None


class StoredStepAdditionV1(StrictModel):
    step_id: str
    ingredient_id: str
    quantity: str | None
    unit: str | None


class UpdateStepsV1(StrictModel):
    expected_revision: Annotated[StrictInt, Field(ge=1, le=9007199254740991)]
    steps: Annotated[list[StepV1], Field(max_length=100)]
    additions: Annotated[list[StepAdditionV1], Field(max_length=500)] | None = None


class StepsV1(StrictModel):
    version_id: str
    edit_revision: Annotated[int, Field(ge=1, le=9007199254740991)]
    steps: list[StepV1]
    linked_addition_step_ids: list[str]
    ingredients: list[StoredIngredientV1]
    additions: list[StoredStepAdditionV1]


class VolumeTargetV1(StrictModel):
    purpose: Literal['fermenter', 'kettle', 'packaged']
    amount: Annotated[StrictStr, Field(pattern=r'^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,12})?$', max_length=26)]
    unit: Literal['mL', 'L', 'US_fl_oz', 'US_gal']


class UpdateRecipeDetailsV1(StrictModel):
    expected_revision: Annotated[StrictInt, Field(ge=1, le=9007199254740991)]
    source: Annotated[StrictStr, Field(max_length=2000)] | None
    tags: Annotated[list[Annotated[StrictStr, Field(max_length=100)]], Field(max_length=32)]
    volume_targets: Annotated[list[VolumeTargetV1], Field(max_length=3)]


class RecipeDetailsV1(StrictModel):
    version_id: str
    edit_revision: Annotated[int, Field(ge=1, le=9007199254740991)]
    source: str | None
    tags: list[str]
    volume_targets: list[VolumeTargetV1]


class PublishRecipeV1(StrictModel):
    expected_revision: Annotated[StrictInt, Field(ge=1, lt=9007199254740991)]


class PublicationCheckV1(StrictModel):
    version_id: str
    edit_revision: Annotated[int, Field(ge=1, le=9007199254740991)]
    checks_pass: bool
    issues: list[FieldIssueV1]


def install_recipe_routes(application):
    install_recipe_boundary(application)
    router = APIRouter(prefix=PREFIX, tags=['Recipe drafts'], responses={
        status: {'model': RecipeErrorV1} for status in (400, 403, 404, 409, 413, 415, 422, 503)
    })

    def service(request):
        return RecipeDraftService(PostgresRecipeDraftStore(request.app.state.database))

    def details_service(request):
        return RecipeDetailsService(PostgresRecipeDetailsStore(request.app.state.database))

    def ingredient_result(stored):
        return IngredientsV1(version_id=stored.draft.plan.version_id, edit_revision=stored.edit_revision,
            ingredients=[StoredIngredientV1(id=item.id, name=item.name, category=item.category,
                quantity=format(item.quantity, 'f') if item.quantity is not None else None, unit=item.unit)
                for item in stored.draft.plan.ingredients])

    def step_result(stored):
        ingredients = ingredient_result(stored)
        additions = stored.draft.plan.additions
        return StepsV1(version_id=ingredients.version_id, edit_revision=stored.edit_revision,
            steps=[StepV1(id=item.id, title=item.title, instructions=item.instructions,
                dependencies=list(item.dependencies), anchor_step_id=item.anchor_step_id,
                timing=StepTimingV1(duration_seconds=item.duration_seconds, offset_seconds=item.offset_seconds)
                if item.duration_seconds is not None or item.offset_seconds is not None else None)
                for item in stored.draft.plan.steps],
            linked_addition_step_ids=sorted({item.step_id for item in additions}),
            ingredients=ingredients.ingredients,
            additions=[StoredStepAdditionV1(step_id=item.step_id, ingredient_id=item.ingredient_id,
                quantity=format(item.quantity, 'f') if item.quantity is not None else None, unit=item.unit)
                for item in additions])

    def details_result(version_id, revision, details):
        return RecipeDetailsV1(version_id=version_id, edit_revision=revision, source=details.source,
            tags=list(details.tags), volume_targets=[VolumeTargetV1(purpose=item.purpose,
                amount=format(item.amount, 'f'), unit=item.unit) for item in details.volume_targets])

    @router.get('', response_model=DraftPageV1)
    def list_drafts(request: Request, limit: Annotated[int, Query(ge=1, le=100)] = 50,
                    offset: Annotated[int, Query(ge=0, le=100000)] = 0,
                    q: Annotated[str, Query(max_length=200, pattern=r'^[^\x00]*$')] = '',
                    include_published: bool = False):
        items = service(request).store.list_drafts(limit + 1, offset, q.strip(), include_published)
        return DraftPageV1(items=[overview_result(item) for item in items[:limit]],
                           next_offset=offset + limit if len(items) > limit and offset + limit <= 100000 else None)

    @router.post('', response_model=RecipeOverviewV1, status_code=201,
                 responses={200: {'model': RecipeOverviewV1, 'description': 'Creation key already exists'}})
    def create_draft(payload: CreateDraftV1, request: Request, response: Response):
        value, created = service(request).create_empty(payload.creation_id)
        response.status_code = 201 if created else 200
        return overview_result(value)

    @router.get('/{version_id}', response_model=RecipeOverviewV1)
    def load_draft(version_id: Annotated[str, Path(min_length=1, max_length=128)], request: Request):
        return overview_result(service(request).load(version_id))

    @router.get('/{version_id}/publication-check', response_model=PublicationCheckV1)
    def check_publication(version_id: Annotated[str, Path(min_length=1, max_length=128)], request: Request,
                          expected_revision: Annotated[int, Query(ge=1, le=9007199254740991)]):
        issues = check_saved_publication(PostgresRecipeDraftStore(request.app.state.database), version_id, expected_revision)
        return PublicationCheckV1(version_id=version_id, edit_revision=expected_revision, checks_pass=not issues,
                                  issues=[FieldIssueV1(**asdict(issue)) for issue in issues])

    @router.post('/{version_id}/publish', response_model=RecipeOverviewV1)
    def publish(version_id: Annotated[str, Path(min_length=1, max_length=128)], payload: PublishRecipeV1, request: Request):
        return overview_result(service(request).publish(version_id, payload.expected_revision))

    install_batch_routes(router)

    @router.post('/{version_id}/revisions', response_model=RecipeOverviewV1, status_code=201,
                 responses={200: {'model': RecipeOverviewV1, 'description': 'Revision creation key already exists'}})
    def create_revision(version_id: Annotated[str, Path(min_length=1, max_length=128)], payload: CreateDraftV1,
                        request: Request, response: Response):
        value, created = PostgresRecipeRevisionStore(request.app.state.database).create(version_id, payload.creation_id)
        response.status_code = 201 if created else 200
        return overview_result(value)

    @router.patch('/{version_id}/overview', response_model=RecipeOverviewV1)
    def update_overview(version_id: Annotated[str, Path(min_length=1, max_length=128)], payload: UpdateOverviewV1, request: Request):
        return overview_result(service(request).update_overview(version_id, payload.expected_revision,
                                                       payload.name, payload.description))

    @router.get('/{version_id}/ingredients', response_model=IngredientsV1)
    def load_ingredients(version_id: Annotated[str, Path(min_length=1, max_length=128)], request: Request):
        return ingredient_result(service(request).load_ingredients(version_id))

    @router.patch('/{version_id}/ingredients', response_model=IngredientsV1)
    def update_ingredients(version_id: Annotated[str, Path(min_length=1, max_length=128)], payload: UpdateIngredientsV1, request: Request):
        ingredients = tuple(Ingredient(item.id, version_id,
            Decimal(item.quantity) if item.quantity is not None else None, item.unit, item.name, item.category)
            for item in payload.ingredients)
        return ingredient_result(service(request).update_ingredients(version_id, payload.expected_revision, ingredients))

    install_conversion_routes(router)

    @router.get('/{version_id}/steps', response_model=StepsV1)
    def load_steps(version_id: Annotated[str, Path(min_length=1, max_length=128)], request: Request):
        return step_result(service(request).load_steps(version_id))

    @router.patch('/{version_id}/steps', response_model=StepsV1)
    def update_steps(version_id: Annotated[str, Path(min_length=1, max_length=128)], payload: UpdateStepsV1, request: Request):
        steps = tuple(Step(item.id, version_id, tuple(item.dependencies), item.anchor_step_id,
                           item.title, item.instructions,
                           duration_seconds=item.timing.duration_seconds if item.timing else None,
                           offset_seconds=item.timing.offset_seconds if item.timing else None)
                      for item in payload.steps)
        preserved = frozenset(item.id for item in payload.steps if 'timing' not in item.model_fields_set)
        additions = None if payload.additions is None else tuple(
            Addition(version_id, item.step_id, item.ingredient_id,
                     Decimal(item.quantity) if item.quantity is not None else None, item.unit)
            for item in payload.additions)
        return step_result(service(request).update_steps(version_id, payload.expected_revision, steps, additions,
                                                         preserve_timing=preserved))

    @router.get('/{version_id}/details', response_model=RecipeDetailsV1)
    def load_details(version_id: Annotated[str, Path(min_length=1, max_length=128)], request: Request):
        revision, details = details_service(request).load(version_id)
        return details_result(version_id, revision, details)

    @router.patch('/{version_id}/details', response_model=RecipeDetailsV1)
    def update_details(version_id: Annotated[str, Path(min_length=1, max_length=128)],
                       payload: UpdateRecipeDetailsV1, request: Request):
        details = normalize_details(RecipeDetails(source=payload.source, tags=tuple(payload.tags),
            volume_targets=tuple(VolumeTarget(item.purpose, Decimal(item.amount), item.unit)
                                 for item in payload.volume_targets)))
        revision, saved = details_service(request).update(version_id, payload.expected_revision, details)
        return details_result(version_id, revision, saved)

    application.include_router(router)
