"""Grain catalogue, conversion previews and explicit application."""
from datetime import datetime, timezone
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Path, Request
from pydantic import Field, StrictInt, StrictStr, UUID4

from brewery_database.recipes import PostgresRecipeDraftStore
from brewery_database.catalogue import PostgresFermentableCatalog
from brewery_database.proposals import PostgresConversionProposalStore
from brewery_domain.conversion_proposals import propose_single_grain_substitution, resolve_grain_yield
from brewery_domain.extract_conversion import FermentableYield
from brewery_domain.recipes import DraftConflict, DraftNotFound, RecipeOverview

from .recipe_models import StrictModel, RecipeOverviewV1, overview_result


class GrainProfileV1(StrictModel):
    revision_id: str
    name: str
    manufacturer: str | None
    potential_ppg: str | None
    potential_status: str
    potential_note: str | None
    source_url: str | None
    flavor_notes: str | None
    flavor_tags: list[str]
    source_label: str
    source_retrieved_at: str


class ConversionRequestV1(StrictModel):
    expected_revision: Annotated[StrictInt, Field(ge=1, le=9007199254740991)]
    proposal_id: UUID4
    source_ingredient_id: Annotated[StrictStr, Field(min_length=1, max_length=128)]
    target_revision_id: Annotated[StrictStr, Field(min_length=1, max_length=128)]
    source_potential_ppg: Annotated[StrictStr, Field(pattern=r'^[0-9]+(?:\.[0-9]{1,12})?$', max_length=32)]
    source_recovery: Annotated[StrictStr, Field(pattern=r'^(?:0?\.[0-9]{1,12}|1(?:\.0{1,12})?)$', max_length=32)]
    source_provenance: Annotated[StrictStr, Field(min_length=1, max_length=1000)]
    target_potential_ppg: Annotated[StrictStr, Field(pattern=r'^[0-9]+(?:\.[0-9]{1,12})?$', max_length=32)] | None = None
    target_recovery: Annotated[StrictStr, Field(pattern=r'^(?:0?\.[0-9]{1,12}|1(?:\.0{1,12})?)$', max_length=32)]
    target_provenance: Annotated[StrictStr, Field(min_length=1, max_length=1000)]
    comparison_point: Literal['kettle', 'fermenter']
    target_unit: Literal['g', 'kg', 'oz', 'lb']


class ApplyConversionV1(StrictModel):
    expected_revision: Annotated[StrictInt, Field(ge=1, le=9007199254740991)]


class ConversionResponseV1(StrictModel):
    proposal_id: str
    source_ingredient_id: str
    target_ingredient_id: str
    target_name: str
    target_unit: str
    target_amount: str
    exact_amount_numerator: str
    exact_amount_denominator: str
    gravity_points_numerator: str
    gravity_points_denominator: str
    comparison_point: str
    weighing_note: str


def install_conversion_routes(router: APIRouter):
    def conversion_result(value):
        conversion = value.conversions[0]
        result = conversion.result
        target = next(item for item in value.proposed.plan.ingredients if item.id == conversion.target_ingredient_id)
        return ConversionResponseV1(proposal_id=value.id, source_ingredient_id=conversion.source_ingredient_id,
            target_ingredient_id=target.id, target_name=target.name or 'Grain', target_unit=target.unit or result.unit,
            target_amount=format(target.quantity, 'f') if target.quantity is not None else '',
            exact_amount_numerator=str(result.amount.numerator), exact_amount_denominator=str(result.amount.denominator),
            gravity_points_numerator=str(result.gravity_points_gallons.numerator),
            gravity_points_denominator=str(result.gravity_points_gallons.denominator),
            comparison_point=result.source_yield.comparison_point, weighing_note=conversion.weighing_note or '')

    def grain_result(profile):
        return GrainProfileV1(revision_id=profile.revision_id, name=profile.name, manufacturer=profile.manufacturer,
            potential_ppg=format(profile.potential_ppg, 'f') if profile.potential_ppg is not None else None,
            potential_status=profile.potential_status, potential_note=profile.potential_note,
            source_url=profile.source_url,
            flavor_notes=profile.flavor_notes, flavor_tags=list(profile.flavor_tags), source_label=profile.source_label,
            source_retrieved_at=profile.source_retrieved_at.isoformat())

    @router.get('/catalogue/grains', response_model=list[GrainProfileV1])
    def list_grains(request: Request):
        return [grain_result(item) for item in PostgresFermentableCatalog(request.app.state.database).list_grains()]

    @router.post('/{version_id}/conversion-proposals', response_model=ConversionResponseV1, status_code=201)
    def create_conversion(version_id: Annotated[str, Path(min_length=1, max_length=128)], payload: ConversionRequestV1, request: Request):
        draft = PostgresRecipeDraftStore(request.app.state.database).load(version_id)
        if draft is None:
            raise DraftNotFound('The draft does not exist.')
        if draft.edit_revision != payload.expected_revision:
            raise DraftConflict('The draft changed; review the latest saved version before creating a proposal.')
        profile = PostgresFermentableCatalog(request.app.state.database).load(payload.target_revision_id)
        source_yield = FermentableYield(Decimal(payload.source_potential_ppg), Decimal(payload.source_recovery),
            payload.comparison_point, payload.source_provenance)
        target_yield = resolve_grain_yield(
            profile, Decimal(payload.target_potential_ppg) if payload.target_potential_ppg is not None else None,
            Decimal(payload.target_recovery), payload.comparison_point, payload.target_provenance)
        proposal = propose_single_grain_substitution(str(payload.proposal_id), datetime.now(timezone.utc),
            draft, payload.source_ingredient_id, profile, source_yield, target_yield, payload.target_unit)
        saved = PostgresConversionProposalStore(request.app.state.database).append(proposal)
        return conversion_result(saved)

    @router.get('/{version_id}/conversion-proposals/{proposal_id}', response_model=ConversionResponseV1)
    def load_conversion(version_id: Annotated[str, Path(min_length=1, max_length=128)], proposal_id: UUID4, request: Request):
        value = PostgresConversionProposalStore(request.app.state.database).load(str(proposal_id))
        if value is None or value.original.draft.plan.version_id != version_id:
            raise DraftNotFound('The proposal does not exist.')
        return conversion_result(value)

    @router.post('/{version_id}/conversion-proposals/{proposal_id}/apply', response_model=RecipeOverviewV1)
    def apply_conversion(version_id: Annotated[str, Path(min_length=1, max_length=128)], proposal_id: UUID4,
                         payload: ApplyConversionV1, request: Request):
        value = PostgresConversionProposalStore(request.app.state.database).load(str(proposal_id))
        if value is None or value.original.draft.plan.version_id != version_id:
            raise DraftNotFound('The proposal does not exist.')
        applied = PostgresConversionProposalStore(request.app.state.database).apply(str(proposal_id), payload.expected_revision)
        draft = applied.draft
        return overview_result(RecipeOverview(draft.recipe_id, draft.plan.version_id, draft.version_number,
                                     draft.name, draft.description, applied.edit_revision))
