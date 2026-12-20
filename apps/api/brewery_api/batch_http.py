"""Manual batch plans and reusable equipment settings under the v1 recipe API."""
from datetime import date
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Path, Request, Response
from pydantic import Field, StrictInt, StrictStr, field_validator

from brewery_database.batch_plans import PostgresBatchPlans

from brewery_domain.batch_plans import ReviewItem, validate_replacement_quantity, validate_review

from .recipe_models import CreateDraftV1, StrictModel


class EquipmentPresetV1(StrictModel):
    profile_name: StrictStr
    equipment: StrictStr


class BatchSubstitutionV1(StrictModel):
    ingredient_id: Annotated[StrictStr, Field(min_length=1, max_length=128)]
    name: Annotated[StrictStr, Field(max_length=200)]
    quantity: Annotated[StrictStr, Field(pattern=r'^(0|[1-9][0-9]{0,11})(\.[0-9]{1,12})?$')]
    notes: Annotated[StrictStr, Field(max_length=500)] = ''

    @field_validator('quantity')
    @classmethod
    def positive_quantity(cls, value):
        validate_replacement_quantity(Decimal(value))
        return value

    @field_validator('name', 'notes', 'ingredient_id')
    @classmethod
    def clean_text(cls, value, info):
        if chr(0) in value or (info.field_name != 'notes' and not value.strip()):
            raise ValueError('Enter a valid ingredient or note.')
        return value if info.field_name == 'ingredient_id' else value.strip()


class BatchSetupV1(CreateDraftV1):
    substitutions: Annotated[list[BatchSubstitutionV1], Field(max_length=100)] = Field(default_factory=list)
    profile_name: Annotated[StrictStr, Field(max_length=80)] | None = None
    review: Annotated[list[ReviewItem], Field(max_length=4)] = Field(default_factory=list)

    @field_validator('review')
    @classmethod
    def unique_checks(cls, value):
        validate_review(value)
        return value

    @field_validator('profile_name')
    @classmethod
    def profile_label(cls, value):
        if value is not None and (not value.strip() or chr(0) in value):
            raise ValueError('Enter a profile name or leave it unset.')
        return value.strip() if value is not None else None

    name: Annotated[StrictStr, Field(max_length=120)]
    equipment: Annotated[StrictStr, Field(max_length=1000)]
    planned_date: date
    volume_ml: Annotated[StrictInt, Field(ge=1, le=2147483647)]

    @field_validator('name', 'equipment')
    @classmethod
    def required_text(cls, value):
        if not value.strip() or chr(0) in value:
            raise ValueError('Enter a batch name and equipment details.')
        return value.strip()

    @field_validator('planned_date', mode='before')
    @classmethod
    def calendar_day(cls, value):
        if isinstance(value, date):
            return value
        if not isinstance(value, str) or len(value) != 10 or date.fromisoformat(value).isoformat() != value:
            raise ValueError('Enter a calendar date.')
        return value


class BatchPlanV1(BatchSetupV1):
    version_id: str


def install_batch_routes(router: APIRouter):
    @router.get('/equipment/profiles', response_model=list[EquipmentPresetV1])
    def equipment_profiles(request: Request):
        return PostgresBatchPlans(request.app.state.database).profiles()

    @router.get('/{version_id}/batch-plans', response_model=list[BatchPlanV1])
    def recent_plans(version_id: Annotated[str, Path(min_length=1, max_length=128)], request: Request):
        return PostgresBatchPlans(request.app.state.database).recent(version_id)

    @router.post('/{version_id}/batch-plans', response_model=BatchPlanV1, status_code=201,
                 responses={200: {'model': BatchPlanV1}})
    def plan_batch(version_id: Annotated[str, Path(min_length=1, max_length=128)], payload: BatchSetupV1,
                   request: Request, response: Response):
        plan, created = PostgresBatchPlans(request.app.state.database).save(version_id, payload.model_dump())
        response.status_code = 201 if created else 200
        return plan
