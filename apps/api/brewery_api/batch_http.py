"""Manual batch plans and reusable equipment settings under the v1 recipe API."""
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Path, Query, Request, Response
from pydantic import Field, StrictInt, StrictStr, UUID4, field_validator

from brewery_database.brew_day import PostgresBrewDay
from brewery_domain.brew_day import Action
from brewery_database.batch_plans import PostgresBatchPlans

from brewery_domain.batch_preparation import InputSource, VesselRole
from brewery_domain.batch_plans import ReviewItem, validate_replacement_quantity, validate_review

from .recipe_models import CreateDraftV1, StrictModel


Millilitres = Annotated[StrictInt, Field(ge=1, le=2147483647)]
Identifier = Annotated[StrictStr, Field(min_length=1, max_length=128)]
Quantity = Annotated[StrictStr, Field(pattern=r'^(0|[1-9][0-9]{0,11})(\.[0-9]{1,12})?$')]


class VesselV1(StrictModel):
    role: VesselRole
    name: Annotated[StrictStr, Field(min_length=1, max_length=80)]
    capacity_ml: Millilitres
    input_source: InputSource

    @field_validator('name')
    @classmethod
    def require_name(cls, value):
        if not value.strip() or chr(0) in value:
            raise ValueError('Name the vessel.')
        return value.strip()


class ConnectionV1(StrictModel):
    source: VesselRole
    target: VesselRole


class LayoutV1(StrictModel):
    vessels: Annotated[list[VesselV1], Field(max_length=4)]
    connections: Annotated[list[ConnectionV1], Field(max_length=12)]


class TransferV1(ConnectionV1):
    step_id: Identifier
    volume_ml: Millilitres


class PortionV1(StrictModel):
    step_id: Identifier
    ingredient_id: Identifier
    quantity: Quantity


class PreparationV1(StrictModel):
    layout: LayoutV1
    transfers: Annotated[list[TransferV1], Field(max_length=100)]
    portions: Annotated[list[PortionV1], Field(max_length=500)]


class BatchCheckV1(StrictModel):
    version_id: str
    creation_id: UUID4
    ready: bool
    blockers: list[str]


class EquipmentPresetV1(StrictModel):
    layout: LayoutV1 | None = None
    profile_name: StrictStr
    equipment: StrictStr


class BatchSubstitutionV1(StrictModel):
    ingredient_id: Annotated[StrictStr, Field(min_length=1, max_length=128)]
    name: Annotated[StrictStr, Field(max_length=200)]
    quantity: Quantity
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
    preparation: PreparationV1 | None = None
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


class BatchHistoryItemV1(StrictModel):
    plan: BatchPlanV1
    started_at: datetime | None
    completed_at: datetime | None


class BatchHistoryV1(StrictModel):
    items: list[BatchHistoryItemV1]
    next_offset: int | None


class BatchConfirmationV1(StrictModel):
    action: Literal['start', 'complete']
    confirmed: bool = Field(strict=True)

    @field_validator('confirmed')
    @classmethod
    def explicit_confirmation(cls, value):
        if not value:
            raise ValueError('Confirm this action before proceeding.')
        return value


class BrewSessionV1(StrictModel):
    creation_id: UUID4
    started_at: datetime
    completed_at: datetime | None


class BrewActionV1(StrictModel):
    action: Action
    step_id: Identifier | None = None
    item_index: Annotated[StrictInt, Field(ge=0, le=499)] | None = None
    vessel: VesselRole | None = None
    unit: Literal['°C', '°F', 'SG'] | None = None
    purpose: Annotated[StrictStr, Field(min_length=1, max_length=100)] | None = None
    value: Annotated[StrictStr, Field(pattern=r'^-?[0-9]{1,4}(\.[0-9]{1,5})?$')] | None = None
    note: Annotated[StrictStr, Field(min_length=1, max_length=1000)] | None = None


class BrewEventRequestV1(StrictModel):
    event_id: UUID4
    expected_count: Annotated[StrictInt, Field(ge=0)]
    command: BrewActionV1
    confirmed: bool = Field(strict=True)

    @field_validator('confirmed')
    @classmethod
    def explicit_confirmation(cls, value):
        if not value:
            raise ValueError('Confirm the brew action.')
        return value


class BrewEventV1(BrewActionV1):
    event_id: UUID4
    recorded_at: datetime
    item: TransferV1 | PortionV1 | None = None


class BrewTimelineV1(StrictModel):
    creation_id: UUID4
    server_time: datetime
    completed_at: datetime | None
    events: list[BrewEventV1]


def install_batch_routes(router: APIRouter):
    @router.get('/batch-plans/{creation_id}/events', response_model=BrewTimelineV1)
    def brew_timeline(creation_id: UUID4, request: Request):
        return PostgresBrewDay(request.app.state.database).timeline(creation_id)

    @router.post('/batch-plans/{creation_id}/events', response_model=BrewTimelineV1)
    def record_event(creation_id: UUID4, payload: BrewEventRequestV1, request: Request):
        return PostgresBrewDay(request.app.state.database).timeline(creation_id, payload.model_dump(exclude_none=True))

    @router.get('/batch-plans/history', response_model=BatchHistoryV1)
    def batch_history(request: Request, offset: Annotated[int, Query(ge=0, le=100000)] = 0,
                      status: Literal['all', 'planned', 'active', 'completed'] = 'all'):
        return PostgresBatchPlans(request.app.state.database).history(offset, status)

    @router.post('/batch-plans/{creation_id}/session', response_model=BrewSessionV1)
    def confirm_session(creation_id: UUID4, payload: BatchConfirmationV1, request: Request):
        return PostgresBatchPlans(request.app.state.database).confirm(creation_id, payload.action)

    @router.get('/equipment/profiles', response_model=list[EquipmentPresetV1])
    def equipment_profiles(request: Request):
        return PostgresBatchPlans(request.app.state.database).profiles()

    @router.get('/{version_id}/batch-plans', response_model=list[BatchPlanV1])
    def recent_plans(version_id: Annotated[str, Path(min_length=1, max_length=128)], request: Request):
        return PostgresBatchPlans(request.app.state.database).recent(version_id)

    @router.post('/{version_id}/batch-plans/check', response_model=BatchCheckV1)
    def check_preparation(version_id: Annotated[str, Path(min_length=1, max_length=128)],
                          payload: BatchSetupV1, request: Request):
        blockers = PostgresBatchPlans(request.app.state.database).check(version_id, payload.model_dump())
        return BatchCheckV1(version_id=version_id, creation_id=payload.creation_id,
                            ready=not blockers, blockers=blockers)

    @router.post('/{version_id}/batch-plans', response_model=BatchPlanV1, status_code=201,
                 responses={200: {'model': BatchPlanV1}})
    def plan_batch(version_id: Annotated[str, Path(min_length=1, max_length=128)], payload: BatchSetupV1,
                   request: Request, response: Response):
        plan, created = PostgresBatchPlans(request.app.state.database).save(version_id, payload.model_dump())
        response.status_code = 201 if created else 200
        return plan
