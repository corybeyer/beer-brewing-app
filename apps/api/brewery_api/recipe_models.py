"""Shared v1 request and overview models."""
from dataclasses import asdict
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, UUID4


class StrictModel(BaseModel):
    model_config = ConfigDict(extra='forbid')


class CreateDraftV1(StrictModel):
    creation_id: UUID4


class RecipeOverviewV1(StrictModel):
    recipe_id: Annotated[str, Field(min_length=1, max_length=128)]
    version_id: Annotated[str, Field(min_length=1, max_length=128)]
    version_number: Annotated[int, Field(ge=1, le=2147483647)]
    name: str | None
    description: str | None
    edit_revision: Annotated[int, Field(ge=1, le=9007199254740991)]
    status: Literal['draft', 'published']


def overview_result(value):
    return RecipeOverviewV1(**asdict(value))
