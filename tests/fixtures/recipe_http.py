"""Shared real-database recipe HTTP fixture."""
from uuid import uuid4

from alembic import command
from fastapi.testclient import TestClient

from brewery_api.api import create_app
from tests.fixtures.postgres_support import PostgreSQLTestCase


PATH = '/api/v1/recipe-drafts'


class RecipeHTTPTestCase(PostgreSQLTestCase):
    def setUp(self):
        super().setUp()
        command.upgrade(self.config, 'head')
        self.client = TestClient(create_app(), base_url='http://localhost')
        self.client.__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)

    def create(self, key=None):
        return self.client.post(PATH, json={'creation_id': key or str(uuid4())})
