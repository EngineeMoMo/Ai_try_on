from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, ConfigDict, Field

Mode = Literal['photo_tryon', 'video_tryon', 'image_to_video']


class JobInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    # Which providers exist is decided by the registry (providers.py), not here; unknown ids are refused in Jobs.estimate.
    provider_id: str = Field(min_length=2, max_length=40, pattern=r'^[a-z0-9][a-z0-9-]*$')
    mode: Mode
    person_media_id: str | None = Field(default=None, max_length=80, pattern=r'^[a-zA-Z0-9_-]+$')
    garment_media_id: str | None = Field(default=None, max_length=80, pattern=r'^[a-zA-Z0-9_-]+$')
    # Only together with a top (category 'tops'): both are worn in one result. Providers that can do this say so with `pairs` in /api/capabilities.
    bottoms_media_id: str | None = Field(default=None, max_length=80, pattern=r'^[a-zA-Z0-9_-]+$')
    source_job_id: str | None = Field(default=None, max_length=80, pattern=r'^[a-zA-Z0-9_-]+$')
    category: Literal['tops', 'bottoms', 'one-pieces'] | None = None
    duration_seconds: int = Field(default=5, ge=1, le=10)


class Consent(BaseModel):
    model_config = ConfigDict(extra='forbid')
    subject_authorized: bool
    cloud_processing: bool = False


class JobRequest(JobInput):
    consent: Consent
    idempotency_key: str = Field(min_length=8, max_length=160, pattern=r'^[a-zA-Z0-9_-]+$')


class JobLookup(BaseModel):
    model_config = ConfigDict(extra='forbid')
    idempotency_key: str = Field(min_length=8, max_length=160, pattern=r'^[a-zA-Z0-9_-]+$')
    input: JobInput | None = None
