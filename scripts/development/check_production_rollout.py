"""Exercise production rollout/restore/rollback with disposable local Docker resources."""
import json
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
from urllib.error import HTTPError
from urllib.request import urlopen
import uuid

from infrastructure.deployment.production.rollout import Deployment


ROOT = Path(__file__).resolve().parents[2]


PRE_TIMING_STORAGE = """
import sqlalchemy as sa
from brewery_config import database_url
from brewery_database.connection import create_database_engine
import brewery_database.recipes as recipes
from brewery_domain.recipe_plan import Ingredient, RecipePlan
from brewery_domain.recipes import RecipeDraft

engine = create_database_engine(database_url())
# Historical test images use today's adapter with an earlier physical schema.
recipes._step = sa.Table('recipe_step', sa.MetaData(), autoload_with=engine)
draft_store = recipes.PostgresRecipeDraftStore(engine)
"""


DRAFT_FIXTURE = PRE_TIMING_STORAGE + """
draft = RecipeDraft('rollout-recipe', 1,
    RecipePlan('rollout-version', (Ingredient('yeast', 'rollout-version'),)), 'Retained draft')
assert draft_store.create(draft).draft == draft
engine.dispose()
"""


PROPOSAL_FIXTURE = PRE_TIMING_STORAGE + """
from dataclasses import replace
from datetime import datetime, timezone
from decimal import Decimal
from fractions import Fraction
from brewery_database.catalogue import PostgresFermentableCatalog
from brewery_database.proposals import PostgresConversionProposalStore
from brewery_domain.recipe_plan import Step, Addition
from brewery_domain.conversion_proposals import ConversionProposal, IngredientConversion
from brewery_domain.extract_conversion import Mass, FermentableYield, convert_fermentable

source = Ingredient('extract', 'proposal-version', Decimal('3'), 'lb', 'Synthetic DME', 'other')
original = draft_store.create(RecipeDraft('proposal-recipe', 1,
    RecipePlan('proposal-version', (source,), (Step('mash', 'proposal-version'),),
        (Addition('proposal-version', 'mash', 'extract', Decimal('1.5'), 'lb'),)), 'Synthetic conversion'))
profile = PostgresFermentableCatalog(engine).load('rollout-grain-v1')
result = convert_fermentable(Mass(Decimal('3'), 'lb'),
    FermentableYield(Decimal('45'), Decimal('1'), 'kettle', 'Synthetic DME assumption'),
    FermentableYield(Decimal('37'), Decimal('.75'), 'kettle', 'Synthetic grain and recovery'), 'lb')
target = Ingredient('grain', 'proposal-version', Decimal('4.865'), 'lb', 'Synthetic grain', 'grain')
proposed = replace(original.draft, plan=replace(original.draft.plan, ingredients=(target,),
    additions=(Addition('proposal-version', 'mash', 'grain', Decimal('2.4325'), 'lb'),)))
value = ConversionProposal('rollout-proposal', datetime(2026,11,9,tzinfo=timezone.utc), original,
    proposed, (profile,), (IngredientConversion('extract', 'grain', profile.revision_id, result,
        source_potential_override='Synthetic source potential', weighing_note='Round total to .001 lb'),))
store = PostgresConversionProposalStore(engine)
store.append(value)
assert store.load(value.id) == value
assert store.load(value.id).conversions[0].result.amount == Fraction(180,37)
engine.dispose()
"""


def main():
    subprocess.run(['/usr/bin/docker', 'info', '--format', '{{.Architecture}}'],
                   check=True, capture_output=True)
    project = 'brewery-rollout-' + uuid.uuid4().hex[:12]
    tags = {name: project + ':' + name for name in
            ('app', 'operator', 'smoke', 'broken', 'publication-app', 'publication-operator', 'broken-publication',
             'timing-app', 'timing-operator', 'broken-timing', 'details-app', 'details-operator', 'broken-details',
             'proposal-app', 'proposal-operator', 'broken-proposal', 'recipe-app', 'recipe-operator',
             'broken-recipe', 'baseline-app', 'baseline-operator', 'catalogue-app', 'catalogue-operator', 'broken-catalogue')}
    with tempfile.TemporaryDirectory(prefix='brewery-rollout-') as directory:
        root = Path(directory)
        (root / 'secrets').mkdir(mode=0o700)
        for name in ('admin-password', 'migrator-password', 'app-password'):
            (root / 'secrets' / name).write_text(secrets.token_hex(32) + '\n')
            (root / 'secrets' / name).chmod(0o444)
        deployment = Deployment(root, root / 'backups', {
            'BREWERY_PROJECT_NAME': project, 'BREWERY_DATA_VOLUME': project + '-data',
            'BREWERY_BIND_ADDRESS': '127.0.0.1', 'BREWERY_HTTP_PORT': '0',
        })
        shutil.copyfile(ROOT / 'infrastructure/deployment/production/compose.yaml', root / 'compose.yaml')
        deployment.write_environment(tags['smoke'], tags['operator'])
        try:
            for name, dockerfile in [('smoke', 'Dockerfile'), ('operator', 'infrastructure/docker/api.Dockerfile'),
                                     ('app', 'infrastructure/docker/candidate.Dockerfile')]:
                print('RUN: build rollout test image ' + name, flush=True)
                deployment.command('build', '-f', dockerfile, '-t', tags[name], str(ROOT))
            deployment.command('build', '-t', tags['broken'], '-', input=(
                f'FROM {tags["app"]}\nENV WEB_ASSETS_DIRECTORY=/nonexistent\n').encode())
            # Fixtures reproduce reviewed earlier readiness/migration contracts.
            # They are synthetic fixtures, not previously published images.
            deployment.command('build', '-t', tags['publication-app'], '-', input=(
                f'FROM {tags["app"]}\nUSER root\n'
                'RUN python -c "from pathlib import Path; import brewery_database.connection as c; '
                'p=Path(c.__file__); p.write_text(p.read_text().replace(\'0013_brew_sessions\', \'0007_recipe_publication\'))"\n'
                'USER brewery\n').encode())
            deployment.command('build', '-t', tags['publication-operator'], '-', input=(
                f'FROM {tags["operator"]}\nUSER root\n'
                'RUN rm /srv/brewery/packages/database/migrations/versions/0008_recipe_revisions.py /srv/brewery/packages/database/migrations/versions/0009_batch_plans.py /srv/brewery/packages/database/migrations/versions/0010_batch_review.py /srv/brewery/packages/database/migrations/versions/0011_batch_substitutions.py /srv/brewery/packages/database/migrations/versions/0012_batch_preparation.py /srv/brewery/packages/database/migrations/versions/0013_brew_sessions.py\n'
                'USER brewery\n').encode())
            deployment.command('build', '-t', tags['broken-publication'], '-', input=(
                f'FROM {tags["publication-app"]}\nENV WEB_ASSETS_DIRECTORY=/nonexistent\n').encode())
            deployment.command('build', '-t', tags['timing-app'], '-', input=(
                f'FROM {tags["publication-app"]}\nUSER root\n'
                'RUN python -c "from pathlib import Path; import brewery_database.connection as c; '
                'p=Path(c.__file__); p.write_text(p.read_text().replace(\'0007_recipe_publication\', \'0006_step_timing\'))"\n'
                'USER brewery\n').encode())
            deployment.command('build', '-t', tags['timing-operator'], '-', input=(
                f'FROM {tags["publication-operator"]}\nUSER root\n'
                'RUN rm /srv/brewery/packages/database/migrations/versions/0007_recipe_publication.py\n'
                'USER brewery\n').encode())
            deployment.command('build', '-t', tags['broken-timing'], '-', input=(
                f'FROM {tags["timing-app"]}\nENV WEB_ASSETS_DIRECTORY=/nonexistent\n').encode())
            deployment.command('build', '-t', tags['details-app'], '-', input=(
                f'FROM {tags["timing-app"]}\nUSER root\n'
                'RUN python -c "from pathlib import Path; import brewery_database.connection as c; '
                'p=Path(c.__file__); p.write_text(p.read_text().replace(\'0006_step_timing\', \'0005_recipe_details\'))"\n'
                'USER brewery\n').encode())
            deployment.command('build', '-t', tags['details-operator'], '-', input=(
                f'FROM {tags["timing-operator"]}\nUSER root\n'
                'RUN rm /srv/brewery/packages/database/migrations/versions/0006_step_timing.py\n'
                'USER brewery\n').encode())
            deployment.command('build', '-t', tags['broken-details'], '-', input=(
                f'FROM {tags["details-app"]}\nENV WEB_ASSETS_DIRECTORY=/nonexistent\n').encode())
            deployment.command('build', '-t', tags['proposal-app'], '-', input=(
                f'FROM {tags["details-app"]}\nUSER root\n'
                'RUN python -c "from pathlib import Path; import brewery_database.connection as c; '
                'p=Path(c.__file__); p.write_text(p.read_text().replace(\'0005_recipe_details\', \'0004_conversion_proposals\'))"\n'
                'USER brewery\n').encode())
            deployment.command('build', '-t', tags['proposal-operator'], '-', input=(
                f'FROM {tags["details-operator"]}\nUSER root\n'
                'RUN rm /srv/brewery/packages/database/migrations/versions/0005_recipe_details.py\n'
                'USER brewery\n').encode())
            deployment.command('build', '-t', tags['broken-proposal'], '-', input=(
                f'FROM {tags["proposal-app"]}\nENV WEB_ASSETS_DIRECTORY=/nonexistent\n').encode())
            deployment.command('build', '-t', tags['catalogue-app'], '-', input=(
                f'FROM {tags["proposal-app"]}\nUSER root\n'
                'RUN python -c "from pathlib import Path; import brewery_database.connection as c; '
                'p=Path(c.__file__); p.write_text(p.read_text().replace(\'0004_conversion_proposals\', \'0003_fermentable_catalogue\'))"\n'
                'USER brewery\n').encode())
            deployment.command('build', '-t', tags['catalogue-operator'], '-', input=(
                f'FROM {tags["proposal-operator"]}\nUSER root\n'
                'RUN rm /srv/brewery/packages/database/migrations/versions/0004_conversion_proposals.py\n'
                'USER brewery\n').encode())
            deployment.command('build', '-t', tags['broken-catalogue'], '-', input=(
                f'FROM {tags["catalogue-app"]}\nENV WEB_ASSETS_DIRECTORY=/nonexistent\n').encode())
            deployment.command('build', '-t', tags['recipe-app'], '-', input=(
                f'FROM {tags["catalogue-app"]}\nUSER root\n'
                'RUN python -c "from pathlib import Path; import brewery_database.connection as c; '
                'p=Path(c.__file__); p.write_text(p.read_text().replace(\'0003_fermentable_catalogue\', \'0002_recipe_drafts\'))"\n'
                'USER brewery\n').encode())
            deployment.command('build', '-t', tags['recipe-operator'], '-', input=(
                f'FROM {tags["catalogue-operator"]}\nUSER root\n'
                'RUN rm /srv/brewery/packages/database/migrations/versions/0003_fermentable_catalogue.py\n'
                'USER brewery\n').encode())
            deployment.command('build', '-t', tags['broken-recipe'], '-', input=(
                f'FROM {tags["recipe-app"]}\nENV WEB_ASSETS_DIRECTORY=/nonexistent\n').encode())
            deployment.command('build', '-t', tags['baseline-app'], '-', input=(
                f'FROM {tags["recipe-app"]}\nUSER root\n'
                'RUN python -c "from pathlib import Path; import brewery_database.connection as c; '
                'p=Path(c.__file__); p.write_text(p.read_text().replace(\'0002_recipe_drafts\', \'0001_baseline\'))"\n'
                'USER brewery\n').encode())
            deployment.command('build', '-t', tags['baseline-operator'], '-', input=(
                f'FROM {tags["recipe-operator"]}\nUSER root\n'
                'RUN rm /srv/brewery/packages/database/migrations/versions/0002_recipe_drafts.py\n'
                'USER brewery\n').encode())
            (root / 'legacy.env').write_text('')
            legacy = {'name': project, 'services': {'brewery': {
                'image': tags['smoke'], 'ports': ['127.0.0.1::8080'],
            }}}
            (root / 'legacy-compose.yaml').write_text(json.dumps(legacy))
            deployment.legacy_rollback()
            address = deployment.command('compose', '-p', project, '-f', str(root / 'legacy-compose.yaml'),
                                         'port', 'brewery', '8080').decode().strip()
            port = address.rsplit(':', 1)[1]
            legacy['services']['brewery']['ports'] = [f'127.0.0.1:{port}:8080']
            (root / 'legacy-compose.yaml').write_text(json.dumps(legacy))
            deployment.settings['BREWERY_HTTP_PORT'] = port
            print('RUN: adopt baseline UI/API, then reject a broken recipe candidate after migration', flush=True)
            deployment.deploy_images(tags['baseline-app'], tags['baseline-operator'])
            assert deployment.revision() == '0001_baseline'
            deployment.sql("CREATE TABLE rollout_fixture (note text NOT NULL); "
                           "INSERT INTO rollout_fixture VALUES ('retained through rollout and restore')")
            try:
                deployment.deploy_images(tags['broken-recipe'], tags['recipe-operator'])
            except subprocess.CalledProcessError:
                pass
            else:
                raise RuntimeError('Broken upgrade candidate unexpectedly deployed')
            assert deployment.revision() == '0002_recipe_drafts'
            assert not (root / 'state.json').exists()
            with urlopen('http://127.0.0.1:' + port + '/health', timeout=5) as response:
                assert response.status == 200
            try:
                urlopen('http://127.0.0.1:' + port + '/', timeout=5)
            except HTTPError as response:
                assert response.code == 404
            else:
                raise RuntimeError('Incompatible baseline API was not replaced by retained smoke service')
            print('RUN: re-adopt recipe UI/API with retained data and populate a runtime-owned draft', flush=True)
            deployment.deploy_images(tags['recipe-app'], tags['recipe-operator'])
            application = json.loads(deployment.command('inspect', deployment.compose('ps', '-q', 'brewery').decode().strip()))[0]
            mounts = [mount for mount in application['Mounts'] if mount['Destination'].startswith('/run/secrets/')]
            assert application['Config']['User'] == 'brewery'
            assert len(mounts) == 1 and mounts[0]['Destination'] == '/run/secrets/app-password' and not mounts[0]['RW']
            database = json.loads(deployment.command('inspect', deployment.compose('ps', '-q', 'database').decode().strip()))[0]
            assert not database['NetworkSettings']['Ports'].get('5432/tcp')
            deployment.compose('exec', '-T', 'brewery', 'python', '-c', DRAFT_FIXTURE)
            print('RUN: fail recipe-to-catalogue candidate, retain smoke fallback, then adopt catalogue API', flush=True)
            try:
                deployment.deploy_images(tags['broken-catalogue'], tags['catalogue-operator'])
            except subprocess.CalledProcessError:
                pass
            else:
                raise RuntimeError('Broken catalogue upgrade unexpectedly deployed')
            assert deployment.revision() == '0003_fermentable_catalogue'
            assert not (root / 'state.json').exists()
            with urlopen('http://127.0.0.1:' + port + '/health', timeout=5) as response:
                assert response.status == 200
            try:
                urlopen('http://127.0.0.1:' + port + '/', timeout=5)
            except HTTPError as response:
                assert response.code == 404
            else:
                raise RuntimeError('Incompatible recipe API was not replaced by retained smoke service')
            deployment.deploy_images(tags['catalogue-app'], tags['catalogue-operator'])
            deployment.compose('exec', '-T', 'brewery', 'python', '-c',
                'from datetime import datetime, timezone; from decimal import Decimal; '
                'from brewery_config import database_url; '
                'from brewery_database.connection import create_database_engine; '
                'from brewery_database.catalogue import PostgresFermentableCatalog; '
                'from brewery_domain.fermentable_catalogue import CatalogRevision, GrainComponent; '
                'engine=create_database_engine(database_url()); store=PostgresFermentableCatalog(engine); '
                'store.append(CatalogRevision("rollout-grain","rollout-grain-v1",1,"grain","Synthetic grain",'
                '"CI fixture",datetime(2026,11,8,tzinfo=timezone.utc),potential_ppg=Decimal("37"),'
                'potential_status="manual_assumption",potential_note="Synthetic CI only",flavor_tags=("malty",))); '
                'store.append(CatalogRevision("rollout-extract","rollout-extract-v1",1,"lme","Synthetic extract",'
                '"CI fixture",datetime(2026,11,8,tzinfo=timezone.utc),potential_ppg=Decimal("36"),'
                'potential_status="manual_assumption",potential_note="Synthetic CI only",'
                'composition_status="manual_assumption",composition_note="Synthetic bill",'
                'components=(GrainComponent("rollout-grain-v1",Decimal("1")),),flavor_tags=("toasty",))); '
                'assert store.load("rollout-extract-v1").components[0].mass_fraction == Decimal("1"); engine.dispose()')
            print('RUN: reject catalogue-to-recipe downgrade before proposal migration', flush=True)
            try:
                deployment.deploy_images(tags['recipe-app'], tags['recipe-operator'])
            except ValueError:
                pass
            else:
                raise RuntimeError('Reverse catalogue transition unexpectedly accepted')
            deployment.validate_service('brewery')
            print('RUN: fail catalogue-to-proposal candidate, retain smoke, then adopt proposal API', flush=True)
            try:
                deployment.deploy_images(tags['broken-proposal'], tags['proposal-operator'])
            except subprocess.CalledProcessError:
                pass
            else:
                raise RuntimeError('Broken proposal upgrade unexpectedly deployed')
            assert deployment.revision() == '0004_conversion_proposals'
            assert not (root / 'state.json').exists()
            with urlopen('http://127.0.0.1:' + port + '/health', timeout=5) as response:
                assert response.status == 200
            try:
                urlopen('http://127.0.0.1:' + port + '/', timeout=5)
            except HTTPError as response:
                assert response.code == 404
            else:
                raise RuntimeError('Incompatible catalogue API was not replaced by retained smoke')
            deployment.deploy_images(tags['proposal-app'], tags['proposal-operator'])
            deployment.compose('exec', '-T', 'brewery', 'python', '-c', PROPOSAL_FIXTURE)
            backup = deployment.backup()
            assert json.loads((backup / 'metadata.json').read_text())['verified'] is True
            assert json.loads((backup / 'metadata.json').read_text())['consistency'] == 'exported-snapshot'
            assert all((backup / 'credentials' / name).read_bytes() == (root / 'secrets' / name).read_bytes()
                       for name in ('admin-password', 'migrator-password', 'app-password'))
            print('RUN: reject failed candidate while production and data remain ready', flush=True)
            try:
                deployment.deploy_images(tags['broken-proposal'], tags['proposal-operator'])
            except subprocess.CalledProcessError:
                pass
            else:
                raise RuntimeError('Broken candidate unexpectedly deployed')
            deployment.validate_service('brewery')
            print('RUN: fail details candidate, retain smoke, then adopt details API', flush=True)
            try:
                deployment.deploy_images(tags['broken-details'], tags['details-operator'])
            except subprocess.CalledProcessError:
                pass
            else:
                raise RuntimeError('Broken details upgrade unexpectedly deployed')
            assert deployment.revision() == '0005_recipe_details'
            assert not (root / 'state.json').exists()
            address = deployment.compose('port', 'brewery', '8080').decode().strip()
            port = address.rsplit(':', 1)[1]
            with urlopen('http://127.0.0.1:' + port + '/health', timeout=5) as response:
                assert response.status == 200
            for path in ('/api/v1/readiness', '/'):
                try:
                    urlopen('http://127.0.0.1:' + port + path, timeout=5)
                except HTTPError as response:
                    assert response.code == 404
                else:
                    raise RuntimeError(f'Incompatible details API path {path} survived smoke fallback')
            deployment.deploy_images(tags['details-app'], tags['details-operator'])
            print('RUN: fail timing candidate after migration, retain smoke, then adopt timing API', flush=True)
            try:
                deployment.deploy_images(tags['broken-timing'], tags['timing-operator'])
            except subprocess.CalledProcessError:
                pass
            else:
                raise RuntimeError('Broken timing candidate unexpectedly deployed')
            assert deployment.revision() == '0006_step_timing'
            assert not (root / 'state.json').exists()
            with urlopen('http://127.0.0.1:' + port + '/health', timeout=5) as response:
                assert response.status == 200
            try:
                urlopen('http://127.0.0.1:' + port + '/api/v1/readiness', timeout=5)
            except HTTPError as response:
                assert response.code == 404
            else:
                raise RuntimeError('Incompatible details API was not replaced by retained smoke')
            deployment.deploy_images(tags['timing-app'], tags['timing-operator'])
            deployment.sql("UPDATE recipe_step SET duration_seconds = 3600 WHERE version_id = 'proposal-version'")
            print('RUN: fail publication cutover after migration, then deploy and freeze a recipe', flush=True)
            try:
                deployment.deploy_images(tags['broken-publication'], tags['publication-operator'])
            except subprocess.CalledProcessError:
                pass
            else:
                raise RuntimeError('Broken publication candidate unexpectedly deployed')
            assert deployment.revision() == '0007_recipe_publication'
            assert not (root / 'state.json').exists()
            with urlopen('http://127.0.0.1:' + port + '/health', timeout=5) as response:
                assert response.status == 200
            deployment.deploy_images(tags['publication-app'], tags['publication-operator'])
            deployment.compose('exec', '-T', 'brewery', 'python', '-c',
                'from decimal import Decimal; from brewery_config import database_url; '
                'from brewery_database.connection import create_database_engine; '
                'from brewery_database.recipes import PostgresRecipeDraftStore; '
                'from brewery_domain.recipe_plan import Ingredient, RecipePlan, Step; '
                'from brewery_domain.recipes import RecipeDraft; '
                'engine=create_database_engine(database_url()); store=PostgresRecipeDraftStore(engine); '
                'version="publication-version"; '
                'draft=RecipeDraft("publication-recipe", 1, RecipePlan(version, '
                '(Ingredient("malt", version, Decimal("4"), "kg", "Malt", "grain"),), '
                '(Step("mash", version, title="Mash", instructions="Mix the crushed grain with hot water."),)), "Test recipe"); '
                'store.create(draft); assert store.publish(version, 1).status == "published"; engine.dispose()')
            print('RUN: fail recipe revisions cutover after migration, then deploy and copy a published recipe', flush=True)
            try:
                deployment.deploy_images(tags['broken'], tags['operator'])
            except subprocess.CalledProcessError:
                pass
            else:
                raise RuntimeError('Broken recipe revisions candidate unexpectedly deployed')
            assert deployment.revision() == '0013_brew_sessions'
            assert not (root / 'state.json').exists()
            with urlopen('http://127.0.0.1:' + port + '/health', timeout=5) as response:
                assert response.status == 200
            deployment.deploy_images(tags['app'], tags['operator'])
            deployment.compose('exec', '-T', 'brewery', 'python', '-c',
                'from uuid import uuid4; from brewery_config import database_url; '
                'from brewery_database.connection import create_database_engine; '
                'from brewery_database.recipe_revisions import PostgresRecipeRevisionStore; '
                'engine=create_database_engine(database_url()); '
                'copied, created=PostgresRecipeRevisionStore(engine).create("publication-version", uuid4()); '
                'assert created and copied.version_number == 2; '
                'from brewery_database.batch_plans import PostgresBatchPlans; from datetime import date; '
                'PostgresBatchPlans(engine).save("publication-version", dict(creation_id=uuid4(), name="Ale", '
                'planned_date=date(2027,1,1), equipment="Cooler", volume_ml=19000, '
                'profile_name="Garage", review=["equipment"], '
                'preparation=dict(layout=dict(vessels=[], connections=[]), transfers=[], '
                'portions=[dict(step_id="mash", ingredient_id="malt", quantity="4")]), '
                'substitutions=[dict(ingredient_id="malt", name="Pale malt", quantity="4", notes="Local")])); engine.dispose()')
            backup = deployment.backup()
            try:
                deployment.deploy_images(tags['publication-app'], tags['publication-operator'])
            except ValueError:
                pass
            else:
                raise RuntimeError('Reverse recipe revisions transition unexpectedly accepted')
            try:
                deployment.deploy_images(tags['timing-app'], tags['timing-operator'])
            except ValueError:
                pass
            else:
                raise RuntimeError('Reverse publication transition unexpectedly accepted')
            assert json.loads((backup / 'metadata.json').read_text())['verified'] is True
            print('RUN: reject timing-to-details and timing-to-proposal downgrades', flush=True)
            try:
                deployment.deploy_images(tags['details-app'], tags['details-operator'])
            except ValueError:
                pass
            else:
                raise RuntimeError('Reverse timing transition unexpectedly accepted')
            try:
                deployment.deploy_images(tags['proposal-app'], tags['proposal-operator'])
            except ValueError:
                pass
            else:
                raise RuntimeError('Reverse details transition unexpectedly accepted')
            deployment.validate_service('brewery')
            assert deployment.sql('SELECT note FROM rollout_fixture') == 'retained through rollout and restore'
            print('RUN: reject proposal-to-catalogue downgrade without changing production', flush=True)
            try:
                deployment.deploy_images(tags['catalogue-app'], tags['catalogue-operator'])
            except ValueError:
                pass
            else:
                raise RuntimeError('Reverse schema transition unexpectedly accepted')
            deployment.validate_service('brewery')
            print('RUN: restore legacy application, then redeploy UI/API with retained data', flush=True)
            deployment.legacy_rollback()
            with urlopen('http://127.0.0.1:' + port + '/health', timeout=5) as response:
                assert response.status == 200
            try:
                urlopen('http://127.0.0.1:' + port + '/', timeout=5)
            except HTTPError as response:
                assert response.code == 404
            else:
                raise RuntimeError('Legacy application did not replace the UI')
            deployment.deploy_images(tags['app'], tags['operator'])
            assert deployment.sql("SELECT status FROM recipe_version WHERE id = 'publication-version'") == 'published'
            assert deployment.sql("SELECT equipment FROM batch_plan WHERE version_id = 'publication-version' "
                                  "AND profile_name = 'Garage' AND review = ARRAY['equipment'] "
                                  "AND preparation->'portions'->0->>'quantity' = '4' "
                                  "AND substitutions->0->>'name' = 'Pale malt'") == 'Cooler'
            assert deployment.sql("SELECT parent_version_id FROM recipe_version_lineage WHERE recipe_id = 'publication-recipe'") == 'publication-version'
            assert deployment.sql("SELECT duration_seconds FROM recipe_step WHERE version_id = 'proposal-version'") == '3600'
            assert deployment.sql('SELECT note FROM rollout_fixture') == 'retained through rollout and restore'
            assert deployment.sql("SELECT name FROM recipe_version WHERE id = 'rollout-version'") == 'Retained draft'
            assert deployment.sql("SELECT count(*) FROM fermentable_component WHERE extract_revision_id = 'rollout-extract-v1'") == '1'
            assert deployment.sql("SELECT descriptor FROM fermentable_flavor WHERE revision_id = 'rollout-grain-v1'") == 'malty'
            deployment.compose('exec', '-T', 'brewery', 'python', '-c',
                'from brewery_config import database_url; '
                'from brewery_database.connection import create_database_engine; '
                'from brewery_database.proposals import PostgresConversionProposalStore; '
                'from fractions import Fraction; '
                'engine=create_database_engine(database_url()); '
                'value=PostgresConversionProposalStore(engine).load("rollout-proposal"); '
                'assert value.conversions[0].result.amount == Fraction(180,37); '
                'assert value.original.draft.plan.ingredients[0].quantity != value.proposed.plan.ingredients[0].quantity; '
                'engine.dispose()')
            assert not deployment.sql("SELECT datname FROM pg_database WHERE datname LIKE 'brew_verify_%'", 'postgres')
            print('PASS: baseline-through-revisions migration, populated recipe, lineage, proposal and step snapshot restore, incompatible/compatible recovery, '
                  'reverse-transition rejection, and retained-data re-adoption', flush=True)
        finally:
            try:
                deployment.compose('down', '--volumes', '--remove-orphans')
            finally:
                for name in reversed(tuple(tags)):
                    subprocess.run(['/usr/bin/docker', 'image', 'rm', tags[name]], capture_output=True, check=False)


if __name__ == '__main__':
    main()
