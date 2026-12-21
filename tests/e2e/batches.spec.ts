import { expect, test } from '@playwright/test';
import { server } from './recipeFixture';

test('manual batch setup recovers a lost save and reopens the published plan', async ({ page }) => {
  const api = await server(page);
  const id = 'published-version';
  api.drafts.set(id, { recipe_id: 'batch-recipe', version_id: id, version_number: 1,
    name: 'Pale ale', description: null, edit_revision: 4, status: 'published' });
  api.ingredients.set(id, [{ id: 'hops', name: 'Centennial', category: 'hops', quantity: '1', unit: 'oz' }]);
  api.steps.set(id, [{ id: 'boil', title: 'Boil', instructions: 'Boil', dependencies: [], anchor_step_id: null }]);
  const rows: Record<string, unknown>[] = [];
  let profilesAvailable = false;
  await page.route('**/equipment/profiles', route => {
    if (!profilesAvailable) return route.fulfill({ json: [{ profile_name: 'Bad data' }] });
    return route.fulfill({ json: [{ profile_name: 'Garage', equipment: 'Cooler mash tun', layout: null }] });
  });
  await page.route('**/batch-plans', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: rows });
    rows.unshift({ ...route.request().postDataJSON(), version_id: id });
    if (rows.length === 1) return route.abort('failed');
    return route.fulfill({ status: 201, json: rows[0] });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Pale ale', exact: true }).click();
  const open = page.getByRole('button', { name: 'Plan a batch', exact: true });
  await open.click();
  const save = page.getByRole('button', { name: 'Save batch plan' });
  await expect(save).toBeDisabled();
  await page.getByLabel('Batch name').fill('Winter ale');
  await page.getByLabel('Planned brew date').fill('2027-01-01');
  await page.getByLabel('Planned volume (L)').fill('18.927');
  await expect(page.getByText(/Profiles unavailable/)).toBeVisible();
  profilesAvailable = true;
  await page.getByRole('button', { name: 'Retry profiles' }).click();
  await page.getByLabel('Saved equipment profiles').selectOption('0');
  await expect(page.getByLabel('Equipment and settings')).toHaveValue('');
  await page.getByRole('button', { name: 'Use these settings' }).click();
  await expect(page.getByLabel('Equipment and settings')).toHaveValue('Cooler mash tun');
  const equipmentCheck = page.getByRole('button', { name: /^Equipment settings/ });
  const volumeCheck = page.getByRole('button', { name: /^Planned volume/ });
  await equipmentCheck.click();
  await volumeCheck.click();
  await page.getByLabel('Planned volume (L)').fill('19');
  await expect(volumeCheck).toHaveAttribute('aria-pressed', 'false');
  await page.getByLabel('Planned volume (L)').fill('18.927');
  await page.getByLabel('Equipment and settings').fill('Larger cooler');
  await expect(equipmentCheck).toHaveAttribute('aria-pressed', 'false');
  await equipmentCheck.click();
  const pick = page.getByLabel('Ingredient to replace');
  const ingredientCheck = page.getByRole('button', { name: 'Ingredients', exact: true });
  await ingredientCheck.click();
  await pick.selectOption('hops');
  await expect(ingredientCheck).toHaveAttribute('aria-pressed', 'false');
  await expect(save).toBeDisabled();
  await page.getByRole('button', { name: 'Remove substitution' }).click();
  await expect(save).toBeEnabled();
  await pick.selectOption('hops');
  await page.getByLabel('Replacement name').fill('Cascade');
  const amount = page.getByLabel('Replacement quantity (oz)');
  await expect(amount).toHaveValue('1');
  await amount.fill('0');
  await expect(save).toBeDisabled();
  await amount.fill('0.987654321012');
  await page.getByLabel('Substitution notes').fill('From the freezer');
  await save.click();
  await page.getByRole('button', { name: 'Refresh plans' }).click();
  await expect(page.getByText('Found the saved batch plan. Brewing has not started.')).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(equipmentCheck).toHaveAttribute('aria-pressed', 'false');
  await page.getByLabel('Batch name').fill('Spring ale');
  await save.click();
  await expect(page.getByText('Batch plan saved. Brewing has not started.')).toBeVisible();
  expect(rows).toHaveLength(2);
  expect(rows[0].creation_id).not.toBe(rows[1].creation_id);
  expect(rows[1]).toMatchObject({ volume_ml: 18927, profile_name: 'Garage', equipment: 'Larger cooler', review: ['equipment'] });
  expect(rows[0].review).toEqual([]);
  expect(rows[0].substitutions).toEqual([]);
  expect(api.ingredients.get(id)?.[0].name).toBe('Centennial');
  await page.getByRole('button', { name: 'Close batch planner' }).click();
  const originalIngredients = api.ingredients.get(id)!;
  api.ingredients.set(id, [{ ...originalIngredients[0], id: 'unrelated' }]);
  await open.click();
  await expect(page.getByText(/Could not verify ingredients and saved plans/)).toBeVisible();
  await expect(save).toBeDisabled();
  api.ingredients.set(id, originalIngredients);
  await page.getByRole('button', { name: 'Refresh plans' }).click();
  await expect(page.getByRole('heading', { name: 'Winter ale' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Spring ale' })).toBeVisible();
  await expect(page.getByText('Reviewed at planning time · Equipment settings')).toBeVisible();
  await expect(page.getByText('Recipe · Centennial · 1 oz')).toBeVisible();
  await expect(page.getByText('Planned replacement · Cascade · 0.987654321012 oz')).toBeVisible();
  await expect(page.getByText('From the freezer')).toBeVisible();
});

test('prepare transfers, split a replacement exactly and review a saved copy', async ({ page }) => {
  test.setTimeout(75000);
  const api = await server(page);
  const id = 'brewing-version';
  api.drafts.set(id, { recipe_id: 'brewing-recipe', version_id: id, version_number: 1,
    name: 'Porter', description: null, edit_revision: 2, status: 'published' });
  api.ingredients.set(id, [{ id: 'malt', name: 'Malt', category: 'grain', quantity: '4', unit: 'kg' }]);
  api.steps.set(id, ['Mash', 'Boil', 'Cool'].map(title => ({
    id: title, title, instructions: title, dependencies: [], anchor_step_id: null,
  })));
  api.additions.set(id, [{ step_id: 'Mash', ingredient_id: 'malt', quantity: '4', unit: 'kg' }]);
  const plans: Record<string, unknown>[] = [];
  await page.route('**/equipment/profiles', route => route.fulfill({ json: [] }));
  await page.route('**/batch-plans', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: plans });
    plans.push({ ...route.request().postDataJSON(), version_id: id });
    return route.fulfill({ status: 201, json: plans[0] });
  });
  await page.route('**/batch-plans/check', route => {
    const setup = route.request().postDataJSON();
    const blockers = setup.preparation.layout.vessels[0].input_source === 'sensor' ? ['No trusted sensor.'] : [];
    return route.fulfill({ json: { version_id: id, creation_id: setup.creation_id, ready: !blockers.length, blockers } });
  });
  await page.goto('/');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Open Porter').click();
  await button('Plan a batch').click();
  await page.getByLabel('Batch name').fill('Sunday');
  await page.getByLabel('Planned brew date').fill('2027-01-03');
  await page.getByLabel('Planned volume (L)').fill('19');
  await page.getByLabel('Equipment and settings').fill('Insulated cooler');
  for (const role of ['Mash tun', 'Boil kettle', 'Fermenter']) {
    await button('Add ' + role.toLowerCase()).click();
    await page.getByLabel(role + ' capacity (L)').fill('25');
  }
  for (const [path, step] of [['Mash tun → Boil kettle', 'Boil'], ['Boil kettle → Fermenter', 'Cool']]) {
    await page.getByLabel('Add a connection').selectOption(path);
    await page.getByLabel(path + ' transfer step').selectOption(step);
    await page.getByLabel(path + ' · ' + step + ' (L)').fill('19');
  }
  await page.getByLabel('Ingredient to replace').selectOption('malt');
  await page.getByLabel('Replacement name').fill('Dark grain');
  await page.getByLabel('Replacement quantity (kg)').fill('3.1');
  await expect(page.getByText(/0.9 kg over total/)).toBeVisible();
  await expect(button('Save batch plan')).toBeDisabled();
  await page.getByLabel('Dark grain portion 1 (kg)').fill('2.999999999999');
  await page.getByLabel('Add Dark grain to step').selectOption('Boil');
  await expect(page.getByLabel('Dark grain portion 2 (kg)')).toHaveValue('0.100000000001');
  await expect(page.getByText('3.1 kg scheduled · 0 kg unallocated')).toBeVisible();
  await page.getByLabel('Mash tun measurement input').selectOption('sensor');
  await button('Check readiness').click();
  await expect(page.getByText('No trusted sensor.')).toBeVisible();
  await page.getByLabel('Mash tun measurement input').selectOption('manual');
  await expect(page.getByText('No trusted sensor.')).toHaveCount(0);
  for (const name of ['Recipe steps', 'Ingredients', 'Equipment settings', 'Planned volume']) {
    await page.getByRole('group', { name: 'Planning checklist' }).getByRole('button', { name, exact: true }).click();
  }
  await button('Check readiness').click();
  await expect(page.getByText(/Preparation checks passed/)).toBeVisible();
  expect(plans).toHaveLength(0);
  await button('Save batch plan').click();
  await expect(page.getByText('Planned addition · Boil · Dark grain · 0.100000000001 kg')).toBeVisible();
  await expect(page.getByText('Planned transfer · Cool · Boil kettle → Fermenter · 19 L')).toBeVisible();
  await button('Copy Sunday into a new plan').click();
  await expect(page.getByLabel('Dark grain portion 2 (kg)')).toHaveValue('0.100000000001');
  await expect(page.getByText(/0 of 4 reviewed/)).toBeVisible();
  await button('Remove mash tun').click();
  await expect(page.getByLabel('Mash tun → Boil kettle transfer step')).toHaveCount(0);
  expect(api.additions.get(id)?.[0].quantity).toBe('4');
  expect(plans).toHaveLength(1);
});

test('Batches explains unpublished drafts and retries unavailable history', async ({ page }) => {
  const api = await server(page);
  api.drafts.set('draft', { recipe_id: 'beer', version_id: 'draft', version_number: 1,
    name: 'Pale ale', description: null, edit_revision: 1, status: 'draft' });
  let fail = true;
  await page.route('**/batch-plans/history?*', route => fail ? route.abort('failed') :
    route.fulfill({ json: { items: [], next_offset: null } }));
  await page.goto('/');
  await page.getByRole('link', { name: 'Batches' }).click();
  await expect(page.getByText('Could not load batches and published recipes.')).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: 'Retry batches' }).click();
  await expect(page.getByRole('heading', { name: 'Publish a recipe to create your first batch' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create Batch' })).toBeDisabled();
  await page.getByRole('link', { name: 'Open Recipes' }).click();
  await expect(page.getByRole('button', { name: 'Open Pale ale' })).toBeVisible();
});

test('start and complete a saved batch with explicit confirmation and refresh', async ({ page }) => {
  test.setTimeout(60000);
  const api = await server(page);
  const id = 'version';
  api.drafts.set(id, { recipe_id: 'beer', version_id: id, version_number: 1,
    name: 'Porter', description: null, edit_revision: 2, status: 'published' });
  api.ingredients.set(id, [{ id: 'malt', name: 'Malt', category: 'grain', quantity: '4', unit: 'kg' }]);
  api.steps.set(id, [{ id: 'mash', title: 'Mash', instructions: 'Mix malt', dependencies: [], anchor_step_id: null }]);
  api.additions.set(id, [{ step_id: 'mash', ingredient_id: 'malt', quantity: '4', unit: 'kg' }]);
  const plans: Record<string, unknown>[] = [];
  let started_at: string | null = null;
  let completed_at: string | null = null;
  let ready = false;
  await page.route('**/equipment/profiles', route => route.fulfill({ json: [] }));
  await page.route('**/batch-plans', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: plans });
    plans.push({ ...route.request().postDataJSON(), version_id: id });
    return route.fulfill({ status: 201, json: plans[0] });
  });
  await page.route('**/batch-plans/history?*', route => route.fulfill({ json: {
    items: plans.map(plan => ({ plan, started_at, completed_at })), next_offset: null } }));
  await page.route('**/batch-plans/check', route => route.fulfill({ json: {
    version_id: id, creation_id: plans[0].creation_id, ready, blockers: ready ? [] : ['Review equipment.'] } }));
  await page.route('**/batch-plans/*/events', route => route.fulfill({ json: {
    creation_id: plans[0].creation_id, server_time: '2027-01-03T17:00:00Z', completed_at, events: [] } }));
  await page.route('**/batch-plans/*/session', route => {
    expect(route.request().postDataJSON()).toEqual({ action: started_at ? 'complete' : 'start', confirmed: true });
    if (started_at) completed_at = '2027-01-03T16:00:00Z';
    else started_at = '2027-01-03T10:00:00Z';
    return route.fulfill({ json: { creation_id: plans[0].creation_id, started_at, completed_at } });
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/#/batches');
  await button('Create Batch').click();
  await page.getByRole('combobox', { name: 'Recipe version' }).selectOption(id);
  await button('Plan a batch').click();
  await page.getByLabel('Batch name').fill('Sunday');
  await page.getByLabel('Planned brew date').fill('2027-01-03');
  await page.getByLabel('Planned volume (L)').fill('19');
  await page.getByLabel('Equipment and settings').fill('Cooler');
  await button('Save batch plan').click();
  await button('Open Sunday').click();
  await expect(button('Start Brew Day')).toBeDisabled();
  await expect(page.getByText('Review equipment.')).toBeVisible();
  await button('Copy to a new batch').click();
  await expect(page.getByLabel('Batch name')).toHaveValue('Sunday');
  await button('Discard and close').click();
  ready = true;
  await button('Open Sunday').click();
  await button('Start Brew Day').click();
  await button('Cancel').click();
  expect(started_at).toBeNull();
  await button('Start Brew Day').click();
  await button('Confirm start').click();
  await expect(button('Complete Brew Day')).toBeVisible();
  await page.getByRole('link', { name: 'Brew day' }).click();
  await page.reload();
  await button('Open Sunday').click();
  await expect(page.getByText(/Mix malt/)).toBeVisible();
  await button('Complete Brew Day').click();
  expect(completed_at).toBeNull();
  await button('Confirm completion').click();
  await expect(button('Completed')).toHaveAttribute('aria-pressed', 'true');
  await button('Open Sunday').click();
  await expect(page.getByText(/^Completed /)).toBeVisible();
  await expect(button('Start Brew Day')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
