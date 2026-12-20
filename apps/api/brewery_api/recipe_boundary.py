"""Shared v1 browser request limits, origin checks and error responses."""
from dataclasses import asdict
from ipaddress import ip_address, ip_network
from typing import Literal
from urllib.parse import urlsplit

from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import Field

from brewery_config import browser_trusted_hosts
from brewery_domain.conversion_proposals import (
    ConversionProposalConflict, ConversionProposalUnavailable, InvalidConversionProposal,
    StaleConversionProposal,
)
from brewery_domain.fermentable_catalogue import CatalogUnavailable
from brewery_domain.recipes import DraftConflict, DraftNotFound, InvalidDraft, RecipeStorageUnavailable

from .recipe_models import StrictModel


PREFIX = '/api/v1/recipe-drafts'
MAX_BODY_BYTES = 32768
# 100 rows, including fully JSON-escaped non-BMP IDs/names at field limits.
MAX_INGREDIENT_BODY_BYTES = 512 * 1024
MAX_STEP_BODY_BYTES = 2 * 1024 * 1024


class FieldIssueV1(StrictModel):
    path: str
    code: str
    message: str


class ErrorDetailV1(StrictModel):
    code: Literal['validation_error', 'conflict', 'not_found', 'unavailable', 'forbidden',
                  'unsupported_media_type', 'request_too_large', 'invalid_request']
    message: str
    issues: list[FieldIssueV1] = Field(default_factory=list)


class RecipeErrorV1(StrictModel):
    error: ErrorDetailV1


def error_response(status, code, message, issues=()):
    return JSONResponse(status_code=status, content={'error': {'code': code, 'message': message,
                        'issues': list(issues)}}, headers={'Cache-Control': 'no-store'})


class RecipeRequestBoundary:
    """Local host/origin checks and bounded JSON input, before endpoint parsing."""
    def __init__(self, app, trusted_hosts):
        self.app, self.trusted_hosts = app, trusted_hosts

    async def __call__(self, scope, receive, send):
        path = scope.get('path', '')
        if scope['type'] != 'http' or not (path == PREFIX or path.startswith(PREFIX + '/')):
            return await self.app(scope, receive, send)
        headers = {key.decode().lower(): value.decode('latin-1') for key, value in scope['headers']}

        async def cached_send(message):
            if message['type'] == 'http.response.start':
                message = {**message, 'headers': [(key, value) for key, value in message.get('headers', [])
                                                  if key.lower() != b'cache-control'] + [(b'cache-control', b'no-store')]}
            await send(message)

        async def reject(status, code, message):
            await error_response(status, code, message)(scope, receive, cached_send)

        try:
            host = urlsplit('//' + headers.get('host', ''))
            hostname, port = host.hostname, host.port
            if not hostname or host.username is not None or host.path or host.query or host.fragment:
                raise ValueError
            try:
                address = ip_address(hostname)
                allowed = address.is_private or address.is_loopback or address in ip_network('100.64.0.0/10')
            except ValueError:
                allowed = hostname.lower() in self.trusted_hosts
            if not allowed:
                raise ValueError
            if (origin := headers.get('origin')) is not None:
                parsed = urlsplit(origin)
                default = 443 if scope['scheme'] == 'https' else 80
                if (parsed.scheme != scope['scheme'] or parsed.hostname != hostname or parsed.username is not None
                        or parsed.path or parsed.query or parsed.fragment or (parsed.port or default) != (port or default)):
                    raise ValueError
            if headers.get('sec-fetch-site') == 'cross-site':
                raise ValueError
        except ValueError:
            return await reject(403, 'forbidden', 'Open the companion using its local hostname or address.')

        if scope['method'] in ('POST', 'PATCH'):
            body_limit = (MAX_INGREDIENT_BODY_BYTES if path.endswith('/ingredients') else
                          MAX_STEP_BODY_BYTES if path.endswith(('/steps', '/batch-plans', '/batch-plans/check')) else MAX_BODY_BYTES)
            if headers.get('content-type', '').split(';')[0].lower() != 'application/json':
                return await reject(415, 'unsupported_media_type', 'Recipe changes require JSON.')
            try:
                length = int(headers.get('content-length', '0'))
                if length < 0:
                    raise ValueError
            except ValueError:
                return await reject(400, 'invalid_request', 'Invalid request length.')
            if length > body_limit:
                return await reject(413, 'request_too_large', 'Recipe request exceeds the supported size.')
            body = bytearray()
            while True:
                message = await receive()
                if message['type'] == 'http.disconnect':
                    return
                data = message.get('body', b'')
                if len(body) + len(data) > body_limit:
                    return await reject(413, 'request_too_large', 'Recipe request exceeds the supported size.')
                body.extend(data)
                if not message.get('more_body', False):
                    break
            try:
                body.decode('utf-8')
            except UnicodeDecodeError:
                return await reject(400, 'invalid_request', 'Recipe JSON must use UTF-8 encoding.')
            original_receive = receive
            delivered = False

            async def buffered_receive():
                nonlocal delivered
                if delivered:
                    return await original_receive()
                delivered = True
                return {'type': 'http.request', 'body': bytes(body), 'more_body': False}

            receive = buffered_receive
        await self.app(scope, receive, cached_send)


def install_recipe_boundary(application):
    application.add_middleware(RecipeRequestBoundary, trusted_hosts=browser_trusted_hosts())
    @application.exception_handler(DraftNotFound)
    async def not_found(request, error):
        return error_response(404, 'not_found', 'This draft could not be found.')

    @application.exception_handler(DraftConflict)
    @application.exception_handler(StaleConversionProposal)
    @application.exception_handler(ConversionProposalConflict)
    async def conflict(request, error):
        return error_response(409, 'conflict', 'This draft changed elsewhere. Review the latest saved version before retrying.')

    @application.exception_handler(InvalidDraft)
    async def invalid_draft(request, error):
        return error_response(422, 'validation_error', 'Check the highlighted fields.', [asdict(issue) for issue in error.issues])

    @application.exception_handler(RecipeStorageUnavailable)
    async def unavailable(request, error):
        return error_response(503, 'unavailable', 'Recipe storage is unavailable. Your entered values have not been saved.')

    @application.exception_handler(ConversionProposalUnavailable)
    @application.exception_handler(CatalogUnavailable)
    async def conversion_unavailable(request, error):
        return error_response(503, 'unavailable', 'Conversion data is temporarily unavailable. Please retry.')

    @application.exception_handler(InvalidConversionProposal)
    async def invalid_conversion(request, error):
        return error_response(422, 'validation_error', 'Check the conversion inputs.', [asdict(issue) for issue in error.issues])

    @application.exception_handler(RequestValidationError)
    async def invalid_request(request, error):
        if not request.url.path.startswith(PREFIX):
            return await request_validation_exception_handler(request, error)
        issues = [{'path': '.'.join(str(part) for part in issue['loc'] if part != 'body'),
                   'code': issue['type'], 'message': issue['msg']} for issue in error.errors()]
        return error_response(422, 'validation_error', 'Check the highlighted fields.', issues)
