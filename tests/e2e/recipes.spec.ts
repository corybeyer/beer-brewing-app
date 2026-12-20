import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import type { RecipeOverview, RecipeIngredient, RecipeStep, RecipeDetails, StepAddition } from '@brewery/communications/recipes';

const endpoint = '**/api/v1/recipe-drafts**';
const failure = (code: string, message: string, issues: { path: string; code: string; message: string }[] = []) => ({ error: { code, message, issues } });

async function server(page: Page, loseFirstCreate = false, markFirstStepLinked = false) {
  const drafts = new Map<string, RecipeOverview>();
  const ingredients = new Map<string, RecipeIngredient[]>();
  const steps = new Map<string, RecipeStep[]>();
  const additions = new Map<string, StepAddition[]>();
  const details = new Map<string, RecipeDetails>();
  const keys: string[] = []; const revisions: number[] = [];
  function stepList(draft: RecipeOverview) {
    const id = draft.version_id;
    const portions = additions.get(id) ?? [];
    return { version_id: id, edit_revision: draft.edit_revision, steps: steps.get(id) ?? [],
      additions: portions, ingredients: ingredients.get(id) ?? [],
      linked_addition_step_ids: [...new Set(portions.map((portion) => portion.step_id))] };
  }
  await page.route('**/api/v1/readiness', (route) => route.fulfill({ json: { status: 'ready' } }));
  await page.route(endpoint, async (route) => {
    const request = route.request(); const url = new URL(request.url());
    if (request.method() === 'POST' && url.pathname.endsWith('/publish')) {
      const id = decodeURIComponent(url.pathname.split('/').at(-2)!);
      const draft = drafts.get(id)!;
      if (request.postDataJSON().expected_revision !== draft.edit_revision || draft.status !== 'draft') {
        return route.fulfill({ status: 409, json: failure('conflict', 'This draft changed elsewhere.') });
      }
      const published: RecipeOverview = { ...draft, status: 'published', edit_revision: draft.edit_revision + 1 };
      drafts.set(id, published);
      return route.fulfill({ json: published });
    }
    if (request.method() === 'POST') {
      const key = request.postDataJSON().creation_id as string; keys.push(key);
      const previous = [...drafts.values()].find((draft) => draft.recipe_id === key);
      const draft: RecipeOverview = previous ?? { recipe_id: key, version_id: `draft-${key}`, version_number: 1,
        name: null, description: null, edit_revision: 1, status: 'draft' };
      drafts.set(draft.version_id, draft);
      details.set(draft.version_id, { version_id: draft.version_id, edit_revision: draft.edit_revision,
        source: null, tags: [], volume_targets: [] });
      if (loseFirstCreate && keys.length === 1) return route.abort('failed');
      return route.fulfill({ status: previous ? 200 : 201, json: draft });
    }
    if (request.method() === 'PATCH') {
      const id = decodeURIComponent(url.pathname.split('/').at(-2)!); const draft = drafts.get(id)!;
      const body = request.postDataJSON(); revisions.push(body.expected_revision);
      if (body.expected_revision !== draft.edit_revision) return route.fulfill({ status: 409, json: failure('conflict', 'This draft changed elsewhere. Review the latest saved version before retrying.') });
      if (url.pathname.endsWith('/ingredients')) {
        ingredients.set(id, body.ingredients);
        drafts.set(id, { ...draft, edit_revision: draft.edit_revision + 1 });
        return route.fulfill({ json: { version_id: id, edit_revision: draft.edit_revision + 1, ingredients: body.ingredients } });
      }
      if (url.pathname.endsWith('/steps')) {
        steps.set(id, body.steps);
        if (body.additions) additions.set(id, body.additions);
        if (markFirstStepLinked && body.steps.length && !additions.has(id)) {
          ingredients.set(id, [{ id: 'grain', name: 'Malt', category: 'grain', quantity: '4', unit: 'kg' }]);
          additions.set(id, [{ step_id: body.steps[0].id, ingredient_id: 'grain', quantity: '4', unit: 'kg' }]);
        }
        const saved = { ...draft, edit_revision: draft.edit_revision + 1 };
        drafts.set(id, saved);
        return route.fulfill({ json: stepList(saved) });
      }
      if (url.pathname.endsWith('/details')) {
        const saved: RecipeDetails = { version_id: id, edit_revision: draft.edit_revision + 1,
          source: body.source, tags: body.tags, volume_targets: body.volume_targets };
        details.set(id, saved); drafts.set(id, { ...draft, edit_revision: saved.edit_revision });
        return route.fulfill({ json: saved });
      }
      const saved = { ...draft, name: body.name, description: body.description, edit_revision: draft.edit_revision + 1 };
      drafts.set(id, saved); return route.fulfill({ json: saved });
    }
    if (url.pathname === '/api/v1/recipe-drafts') {
      const query = url.searchParams.get('q')?.toLowerCase();
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const results = [...drafts.values()].reverse().filter((draft) => !query || draft.name?.toLowerCase().includes(query));
      return route.fulfill({ json: { items: results.slice(offset, offset + 50), next_offset: results.length > offset + 50 ? offset + 50 : null } });
    }
    if (url.pathname.endsWith('/ingredients')) {
      const id = decodeURIComponent(url.pathname.split('/').at(-2)!);
      const draft = drafts.get(id)!;
      return route.fulfill({ json: { version_id: id, edit_revision: draft.edit_revision, ingredients: ingredients.get(id) ?? [] } });
    }
    if (url.pathname.endsWith('/steps')) {
      const id = decodeURIComponent(url.pathname.split('/').at(-2)!);
      return route.fulfill({ json: stepList(drafts.get(id)!) });
    }
    if (url.pathname.endsWith('/details')) {
      const id = decodeURIComponent(url.pathname.split('/').at(-2)!);
      const draft = drafts.get(id);
      const value = details.get(id) ?? (draft ? { version_id: id, edit_revision: draft.edit_revision,
        source: null, tags: [], volume_targets: [] } : undefined);
      if (value) details.set(id, value);
      return route.fulfill({ status: value ? 200 : 404, json: value ?? failure('not_found', 'This draft could not be found.') });
    }
    const draft = drafts.get(decodeURIComponent(url.pathname.split('/').at(-1)!));
    return route.fulfill({ status: draft ? 200 : 404, json: draft ?? failure('not_found', 'This draft could not be found.') });
  });
  await page.route('**/api/v1/recipe-drafts/catalogue/grains', (route) => route.fulfill({ json: [] }));
  return { drafts, ingredients, steps, additions, keys, revisions };
}

test('edit and reorder recipe steps while retaining dependency identity', async ({ page }) => {
  const api = await server(page, false, true); await newDraft(page);
  await page.getByRole('button', { name: 'Add step', exact: true }).click();
  await page.getByRole('textbox', { name: 'Step 1 title', exact: true }).fill('Mash');
  await page.getByRole('textbox', { name: 'Step 1 instructions', exact: true }).fill('Hold at the planned temperature.');
  await page.getByRole('button', { name: 'Add step', exact: true }).click();
  await page.getByRole('textbox', { name: 'Step 2 title', exact: true }).fill('Boil');
  await page.getByRole('listbox', { name: 'Step 2 dependencies', exact: true }).selectOption({ label: 'Mash' });
  await page.getByRole('combobox', { name: 'Step 2 timing anchor', exact: true }).selectOption({ label: 'Mash' });
  await page.getByRole('button', { name: 'Move step 2 up', exact: true }).click();
  await page.getByRole('button', { name: 'Save steps', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Steps saved.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove step 1', exact: true })).toBeDisabled();
  await expect(page.getByText('Remove this step’s dependent links and ingredient additions before deleting it.', { exact: true })).toHaveCount(2);
  const saved = [...api.steps.values()][0];
  expect(saved.map((step) => step.title)).toEqual(['Boil', 'Mash']);
  expect(saved[0].dependencies).toEqual([saved[1].id]);
  expect(saved[0].anchor_step_id).toBe(saved[1].id);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([]);
});

test('plan a boil duration and anchor offset and review a shortened anchor', async ({ page }) => {
  await server(page);
  await newDraft(page);
  await page.getByRole('button', { name: 'Add step', exact: true }).click();
  await page.getByRole('textbox', { name: 'Step 1 title', exact: true }).fill('Boil');
  const duration = page.getByRole('spinbutton', { name: 'Step 1 duration (seconds)', exact: true });
  await duration.fill('3600');
  await page.getByRole('button', { name: 'Add step', exact: true }).click();
  await page.getByRole('textbox', { name: 'Step 2 title', exact: true }).fill('Late hops');
  const offset = page.getByRole('spinbutton', { name: 'Step 2 offset (seconds)', exact: true });
  await expect(offset).toBeDisabled();
  await page.getByRole('combobox', { name: 'Step 2 timing anchor', exact: true }).selectOption({ label: 'Boil' });
  await offset.fill('2700');
  await expect(page.getByText('45 min after anchor start · 15 min remaining')).toBeVisible();
  await duration.fill('2400');
  await expect(page.getByText(/Review the offset because it exceeds the anchor duration/)).toBeVisible();
  await offset.fill('1500');
  await expect(page.getByText('25 min after anchor start · 15 min remaining')).toBeVisible();
  await page.getByRole('button', { name: 'Save steps', exact: true }).click();
  await expect(page.getByText('Steps saved.', { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Open untitled draft', exact: true }).click();
  await expect(duration).toHaveValue('2400');
  await expect(offset).toHaveValue('1500');
  await expect(page.getByText('25 min after anchor start · 15 min remaining')).toBeVisible();
});

test('split an ingredient across steps and keep the exact portions after reorder and reload', async ({ page }) => {
  const api = await server(page);
  await newDraft(page);
  await page.getByRole('button', { name: 'Add ingredient', exact: true }).click();
  await page.getByRole('textbox', { name: 'Ingredient 1 name', exact: true }).fill('Cascade');
  await page.getByRole('textbox', { name: 'Ingredient 1 quantity', exact: true }).fill('2');
  await page.getByRole('combobox', { name: 'Ingredient 1 unit', exact: true }).selectOption('oz');
  await page.getByRole('button', { name: 'Save ingredients', exact: true }).click();
  await expect(page.getByText('Ingredients saved.', { exact: true })).toBeVisible();

  const addStep = page.getByRole('button', { name: 'Add step', exact: true });
  const amount = (step: number) => page.getByRole('textbox', { name: `Step ${step} portion 1 amount`, exact: true });
  for (const [step, title, quantity] of [[1, 'Start of boil', '0.75'], [2, 'Late boil', '1.25']] as const) {
    await addStep.click();
    await page.getByRole('textbox', { name: `Step ${step} title`, exact: true }).fill(title);
    await page.getByRole('button', { name: `Add portion to step ${step}`, exact: true }).click();
    const select = page.getByRole('combobox', { name: `Step ${step} portion 1 ingredient`, exact: true });
    await expect(select).toBeFocused();
    await expect(select.getByRole('option', { name: '1. Cascade · 2 oz total' })).toHaveCount(1);
    await amount(step).fill(quantity);
  }
  await page.getByRole('button', { name: 'Move step 2 up', exact: true }).click();
  await expect(amount(1)).toHaveValue('1.25');
  await page.route('**/steps', (route) => {
    if (route.request().method() === 'PATCH' && route.request().postDataJSON().additions?.[1]?.quantity === '1.5') {
      return route.fulfill({ status: 422, json: failure('validation_error', 'Recipe draft validation failed.', [
        { path: 'ingredients[0].quantity', code: 'overallocated', message: 'Scheduled portions exceed the ingredient quantity.' },
      ]) });
    }
    return route.fallback();
  });
  await amount(1).fill('1.5');
  await page.getByRole('button', { name: 'Save steps', exact: true }).click();
  await expect(amount(1)).toHaveAttribute('aria-invalid', 'true');
  await expect(amount(1)).toHaveValue('1.5');
  await amount(1).fill('1.25');
  await page.getByRole('button', { name: 'Save steps', exact: true }).click();
  await expect(page.getByText('Steps saved.', { exact: true })).toBeVisible();
  const draft = [...api.drafts.values()][0];
  expect(api.additions.get(draft.version_id)?.map((portion) => portion.quantity)).toEqual(['0.75', '1.25']);

  await page.reload();
  await page.getByRole('button', { name: 'Open untitled draft', exact: true }).click();
  await expect(amount(1)).toHaveValue('1.25');
  await expect(amount(2)).toHaveValue('0.75');
  await expect(page.getByRole('button', { name: 'Remove step 1', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([]);
  await page.getByRole('button', { name: 'Remove step 1 portion 1', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add portion to step 1', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Remove step 1', exact: true }).click();
  await page.getByRole('button', { name: 'Save steps', exact: true }).click();
  await expect(page.getByText('Steps saved.', { exact: true })).toBeVisible();
  expect(api.additions.get(draft.version_id)?.map((portion) => portion.quantity)).toEqual(['0.75']);
});

test('step conflict review keeps remote changes to the section left unedited locally', async ({ page }) => {
  const api = await server(page);
  const id = 'draft-portion-conflict';
  const draft: RecipeOverview = { recipe_id: 'portion-conflict', version_id: id, version_number: 1,
    name: 'Portion conflict', description: null, edit_revision: 1, status: 'draft' };
  const original = { step_id: 'boil', ingredient_id: 'cascade', quantity: '1', unit: 'oz' };
  api.drafts.set(id, draft);
  api.steps.set(id, [{ id: 'boil', title: 'Boil', instructions: null, dependencies: [], anchor_step_id: null }]);
  api.ingredients.set(id, [{ id: 'cascade', name: 'Cascade', category: 'hops', quantity: '2', unit: 'oz' }]);
  api.additions.set(id, [original]);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Portion conflict', exact: true }).click();
  await page.getByRole('textbox', { name: 'Step 1 title', exact: true }).fill('Rolling boil');
  api.drafts.set(id, { ...draft, edit_revision: 2 });
  api.additions.set(id, [{ ...original, quantity: '1.5' }]);
  const save = page.getByRole('button', { name: 'Save steps', exact: true });
  const amount = page.getByRole('textbox', { name: 'Step 1 portion 1 amount', exact: true });
  const review = page.getByRole('button', { name: 'Review saved steps', exact: true });
  await save.click();
  await review.click();
  await expect(page.getByRole('region', { name: 'Latest saved steps' })).toContainText('Cascade · 1.5 oz');
  await page.getByRole('button', { name: 'Keep my step changes', exact: true }).click();
  await expect(amount).toHaveValue('1.5');
  await save.click();
  await expect(page.getByText('Steps saved.', { exact: true })).toBeVisible();
  expect(api.steps.get(id)?.[0].title).toBe('Rolling boil');
  expect(api.additions.get(id)?.[0].quantity).toBe('1.5');

  await amount.fill('1.25');
  api.drafts.set(id, { ...draft, edit_revision: 4 });
  api.steps.set(id, [{ ...api.steps.get(id)![0], title: 'Start of boil' }]);
  await save.click();
  await review.click();
  await expect(page.getByRole('region', { name: 'Latest saved steps' })).toContainText('Start of boil');
  await page.getByRole('button', { name: 'Keep my portion changes', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Step 1 title', exact: true })).toHaveValue('Start of boil');
  await expect(amount).toHaveValue('1.25');
  await save.click();
  await expect(page.getByText('Steps saved.', { exact: true })).toBeVisible();
  expect(api.steps.get(id)?.[0].title).toBe('Start of boil');
  expect(api.additions.get(id)?.[0].quantity).toBe('1.25');
});

test('publication checks use the saved draft revision and leave its status alone', async ({ page }) => {
  const api = await server(page);
  const revisions: number[] = [];
  await page.route('**/publication-check?*', (route) => {
    const url = new URL(route.request().url());
    const expected = Number(url.searchParams.get('expected_revision'));
    const draft = [...api.drafts.values()][0];
    revisions.push(expected);
    if (expected !== draft.edit_revision) {
      return route.fulfill({ status: 409, json: failure('conflict', 'The recipe draft edit revision is stale.') });
    }
    const issues = draft.name ? [] : [{ path: 'name', code: 'required_for_publication', message: 'Add a recipe name.' }];
    return route.fulfill({ json: { version_id: draft.version_id, edit_revision: expected, checks_pass: issues.length === 0, issues } });
  });
  await newDraft(page);
  const check = page.getByRole('button', { name: 'Check draft for publication', exact: true });
  await check.click();
  await expect(page.getByText('Add a recipe name.', { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Recipe name', exact: true }).fill('Garage pale');
  await expect(check).toBeDisabled();
  await expect(page.getByText('Save your draft changes before checking.')).toBeVisible();
  await page.getByRole('button', { name: 'Save overview', exact: true }).click();
  await check.click();
  await expect(page.getByText('All draft checks passed.')).toBeVisible();
  const draft = [...api.drafts.values()][0];
  expect(draft.status).toBe('draft');
  api.drafts.set(draft.version_id, { ...draft, name: 'Updated pale', edit_revision: 3 });
  await check.click();
  await expect(page.getByRole('alert')).toContainText('This draft changed elsewhere.');
  await expect(page.getByText('All draft checks passed.')).toHaveCount(0);
  await expect(check).toBeDisabled();
  await page.getByRole('button', { name: 'Reload saved draft' }).click();
  await expect(page.getByRole('textbox', { name: 'Recipe name', exact: true })).toHaveValue('Updated pale');
  await check.click();
  await expect(page.getByText('All draft checks passed.')).toBeVisible();
  expect(revisions).toEqual([1, 2, 2, 3]);
});

test('publish a checked draft only after confirmation and reopen it read-only', async ({ page }) => {
  const api = await server(page);
  await page.route('**/publication-check?*', (route) => {
    const draft = [...api.drafts.values()][0];
    return route.fulfill({ json: {
      version_id: draft.version_id, edit_revision: draft.edit_revision, checks_pass: true, issues: [],
    } });
  });
  await newDraft(page);
  await page.getByRole('textbox', { name: 'Recipe name', exact: true }).fill('Garage pale ale');
  await page.getByRole('button', { name: 'Save overview', exact: true }).click();
  await page.getByRole('button', { name: 'Check draft for publication', exact: true }).click();
  const publish = page.getByRole('button', { name: 'Publish version', exact: true });
  await publish.click();
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
  await expect(cancel).toBeFocused();
  await cancel.click();
  expect([...api.drafts.values()][0].status).toBe('draft');
  await expect(publish).toBeFocused();
  await publish.click();
  await page.getByRole('button', { name: 'Confirm publication', exact: true }).click();
  await expect(page.getByText('Recipe version published.', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Recipe name', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Add ingredient', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Add step', exact: true })).toBeDisabled();
  expect([...api.drafts.values()][0].status).toBe('published');
  await page.reload();
  await page.getByRole('button', { name: 'Open Garage pale ale', exact: true }).click();
  await expect(page.getByText('This published version is read-only.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recipe overview', exact: true })).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'Recipe name', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Save overview', exact: true })).toHaveCount(0);
});

test('published recipe panels can retry loading and stay read-only', async ({ page }) => {
  const api = await server(page);
  const id = 'published-pale';
  api.drafts.set(id, { recipe_id: 'pale', version_id: id, version_number: 1,
    name: 'Published pale', description: null, edit_revision: 4, status: 'published' });
  api.ingredients.set(id, [{ id: 'malt', name: 'Pale malt', category: 'grain', quantity: '4', unit: 'kg' }]);
  api.steps.set(id, [{ id: 'mash', title: 'Mash', instructions: 'Mix the grain with hot water.',
    dependencies: [], anchor_step_id: null, timing: null }]);
  const sections = [['ingredients', 'Retry loading ingredients'], ['steps', 'Retry loading steps'],
    ['details', 'Retry loading recipe details']];
  const unavailable = new Set(sections.map(([section]) => section));
  for (const [section] of sections) {
    await page.route(`**/api/v1/recipe-drafts/${id}/${section}`, (route) => unavailable.has(section)
      ? route.fulfill({ status: 503, json: failure('unavailable', 'Try again.') }) : route.fallback());
  }

  await page.goto('/recipes');
  await page.getByRole('button', { name: 'Open Published pale', exact: true }).click();
  for (const [section, name] of sections) {
    const retry = page.getByRole('button', { name, exact: true });
    await expect(retry).toBeEnabled();
    unavailable.delete(section);
    await retry.click();
    await expect(retry).toHaveCount(0);
  }
  const ingredient = page.getByRole('textbox', { name: 'Ingredient 1 name', exact: true });
  await expect(ingredient).toHaveValue('Pale malt');
  await expect(ingredient).toBeDisabled();
  const step = page.getByRole('textbox', { name: 'Step 1 title', exact: true });
  await expect(step).toHaveValue('Mash');
  await expect(step).toBeDisabled();
  await expect(page.getByRole('textbox', { name: 'Source', exact: true })).toBeDisabled();
});

test('copy a published version into an editable draft and retry a lost response', async ({ page }) => {
  const api = await server(page);
  const id = 'published-version';
  const original: RecipeOverview = { recipe_id: 'revision-recipe', version_id: id, version_number: 1,
    name: 'Pale ale', description: 'Original notes', edit_revision: 4, status: 'published' };
  api.drafts.set(id, original);
  const keys: string[] = [];
  await page.route('**/revisions', (route) => {
    const body = route.request().postDataJSON();
    keys.push(body.creation_id);
    const copy: RecipeOverview = { ...original, version_id: 'draft-revision', version_number: 2, status: 'draft', edit_revision: 1 };
    api.drafts.set(copy.version_id, copy);
    if (keys.length === 1) return route.abort('failed');
    return route.fulfill({ status: 200, json: copy });
  });
  await page.goto('/');
  const openOriginal = page.getByRole('button', { name: 'Open Pale ale', exact: true });
  const revise = page.getByRole('button', { name: 'Create draft revision', exact: true });
  await openOriginal.click();
  await revise.click();
  await expect(page.getByRole('alert')).toContainText('could not be completed');
  await page.reload();
  await openOriginal.click();
  await revise.click();
  await expect(page.getByText('Opened draft version 2 based on published version 1.')).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  await expect(page.getByRole('textbox', { name: 'Recipe name', exact: true })).toBeEditable();
  await expect(page.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Original notes');
  await expect(page.getByRole('button', { name: 'Open Pale ale, version 2', exact: true })).toBeVisible();
  await openOriginal.click();
  await expect(page.getByText('This published version is read-only.')).toBeVisible();
  expect(api.drafts.get(id)).toEqual(original);
});

test('recipe name search finds a draft beyond the first page and restores the library when cleared', async ({ page }) => {
  const api = await server(page);
  for (let index = 0; index < 51; index += 1) {
    const id = `search-draft-${index}`;
    api.drafts.set(id, { recipe_id: id, version_id: id, version_number: 1, status: 'draft',
      name: index === 0 ? 'Garage Stout' : `Pale Ale ${index}`, description: null, edit_revision: 1 });
  }
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Load more drafts' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open Garage Stout' })).toHaveCount(0);
  const search = page.getByRole('searchbox', { name: 'Search recipes' });
  await search.fill('sTOUT');
  await search.press('Enter');
  await expect(page.getByRole('button', { name: 'Open Garage Stout' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Load more drafts' })).toHaveCount(0);
  await search.fill('missing');
  await search.press('Enter');
  await expect(page.getByText('No recipe names match “missing”.')).toBeVisible();
  await search.fill('');
  await search.press('Enter');
  await expect(page.getByRole('button', { name: 'Load more drafts' })).toBeVisible();
});

async function newDraft(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'New recipe', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Recipe name', exact: true })).toBeFocused();
}

test('create, save, reload, and reopen a recipe overview accessibly', async ({ page }, testInfo) => {
  await server(page); await newDraft(page);
  await page.getByRole('textbox', { name: 'Recipe name', exact: true }).fill('Garage pale ale');
  await page.getByRole('textbox', { name: 'Description', exact: true }).fill('A small experiment for the next brew.');
  await page.getByRole('button', { name: 'Save overview', exact: true }).click();
  await expect(page.getByText('Draft overview saved.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save overview', exact: true })).toBeDisabled();
  await page.reload();
  await page.getByRole('button', { name: 'Open Garage pale ale', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('A small experiment for the next brew.');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('recipe-editor.png'), fullPage: true });
});

test('grain conversion requires explicit assumptions and a separate accessible Apply action', async ({ page }) => {
  const api = await server(page);
  const draft: RecipeOverview = { recipe_id: 'recipe-conversion', version_id: 'draft-conversion', version_number: 1,
    name: 'Conversion test', description: null, edit_revision: 1, status: 'draft' };
  api.drafts.set(draft.version_id, draft);
  api.ingredients.set(draft.version_id, [{ id: 'manual-extract', name: 'Manual extract', category: 'other', quantity: '3', unit: 'lb' }]);
  const profile = { revision_id: 'grain-r1', name: 'Synthetic pale malt', manufacturer: 'Test source',
    potential_ppg: '37', potential_status: 'manufacturer', potential_note: null, flavor_notes: 'Malty',
    source_url: null, flavor_tags: ['malty'], source_label: 'Synthetic test data', source_retrieved_at: '2026-11-08T00:00:00+00:00' };
  const preview = { proposal_id: 'proposal-browser', source_ingredient_id: 'manual-extract', target_ingredient_id: 'converted-grain',
    target_name: 'Synthetic pale malt', target_unit: 'lb', target_amount: '4.865',
    exact_amount_numerator: '180', exact_amount_denominator: '37', gravity_points_numerator: '135',
    gravity_points_denominator: '1', comparison_point: 'kettle',
    weighing_note: 'Display amount rounded to 0.001 lb; verify your scale can measure it.' };
  let stored = false;
  await page.route('**/api/v1/recipe-drafts/catalogue/grains', (route) => route.fulfill({ json: [profile] }));
  await page.route('**/api/v1/recipe-drafts/*/conversion-proposals', async (route) => {
    stored = true; return route.abort('failed');
  });
  await page.route('**/api/v1/recipe-drafts/*/conversion-proposals/*', (route) => {
    if (route.request().method() === 'GET' && stored) return route.fulfill({ json: preview });
    return route.fallback();
  });
  await page.route('**/api/v1/recipe-drafts/*/conversion-proposals/*/apply', async (route) => {
    api.ingredients.set(draft.version_id, [{ id: 'converted-grain', name: 'Synthetic pale malt', category: 'grain', quantity: '4.865', unit: 'lb' }]);
    const saved = { ...draft, edit_revision: 2 }; api.drafts.set(draft.version_id, saved);
    return route.fulfill({ json: saved });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Conversion test', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Explore a grain conversion', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Source potential (PPG)' }).fill('45');
  await page.getByRole('textbox', { name: 'Source recovery fraction' }).fill('1');
  await page.getByRole('textbox', { name: 'Source potential provenance' }).fill('Explicit extract assumption');
  await page.getByRole('textbox', { name: 'Target recovery fraction' }).fill('0.75');
  await page.getByRole('textbox', { name: 'Target recovery provenance' }).fill('Explicit mash recovery');
  await page.getByRole('combobox', { name: 'Comparison point' }).selectOption('kettle');
  await page.getByRole('combobox', { name: 'Weighing unit' }).selectOption('lb');
  await page.getByRole('button', { name: 'Create conversion preview', exact: true }).click();
  await expect(page.getByText('The saved preview was recovered after the request response was interrupted.', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Conversion preview' })).toContainText('4.865 lb');
  await expect(page.getByRole('button', { name: 'Apply this conversion', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Apply this conversion', exact: true }).click();
  await expect(page.getByText('Conversion applied. Review the updated ingredient list.', { exact: true })).toBeVisible();
  const updatedIngredient = page.getByRole('region', { name: 'Ingredient 1', exact: true });
  await expect(updatedIngredient.getByRole('textbox', { name: 'Ingredient 1 name' })).toHaveValue('Synthetic pale malt');
  await expect(updatedIngredient.getByRole('textbox', { name: 'Ingredient 1 quantity' })).toHaveValue('4.865');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([]);
});

test('lost creation response survives refresh and reuses a UUID without randomUUID', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(crypto, 'randomUUID', { value: undefined }));
  const api = await server(page, true);
  await page.goto('/'); await page.getByRole('button', { name: 'New recipe', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('could not be completed');
  await page.reload();
  await page.getByRole('button', { name: 'Retry new draft', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Recipe name', exact: true })).toBeVisible();
  expect(api.keys).toHaveLength(2); expect(api.keys[1]).toBe(api.keys[0]); expect(api.drafts.size).toBe(1);
  expect(api.keys[0]).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
});

test('retrying a created draft resets pagination without skipping an existing draft', async ({ page }) => {
  const api = await server(page, true);
  await page.route('**/api/v1/recipe-drafts?*', (route) => {
    const offset = Number(new URL(route.request().url()).searchParams.get('offset'));
    const all = [...api.drafts.values()].reverse();
    return route.fulfill({ json: { items: all.slice(offset, offset + 50), next_offset: offset + 50 < all.length ? offset + 50 : null } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'New recipe', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('could not be completed');
  for (let index = 0; index < 51; index += 1) {
    api.drafts.set(`existing-${index}`, { recipe_id: `recipe-${index}`, version_id: `existing-${index}`,
      version_number: 1, name: `Existing draft ${index}`, description: null, edit_revision: 1, status: 'draft' });
  }
  await page.reload();
  await page.getByRole('button', { name: 'Retry new draft', exact: true }).click();
  await expect(page.getByText('New draft created. Add a name and description when you are ready.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Load more drafts', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Load more drafts', exact: true })).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Open Existing draft 0', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Saved recipes', exact: true }).getByRole('heading', { level: 2 })).toHaveCount(52);
  expect(api.keys[1]).toBe(api.keys[0]); expect(api.drafts.size).toBe(52);
});

test('failed saves and field validation retain entered values until a successful retry', async ({ page }) => {
  await server(page); await newDraft(page);
  let attempt = 0;
  await page.route('**/overview', (route) => {
    attempt += 1;
    if (attempt === 1) return route.fulfill({ status: 503, json: failure('unavailable', 'Recipe storage is unavailable.') });
    if (attempt === 2) return route.fulfill({ status: 422, json: failure('validation_error', 'Check the highlighted fields.', [{ path: 'name', code: 'invalid_name', message: 'Review the recipe name.' }]) });
    return route.fallback();
  });
  const name = page.getByRole('textbox', { name: 'Recipe name', exact: true });
  await name.fill('Keep this name');
  await page.getByRole('textbox', { name: 'Description', exact: true }).fill('Keep these notes');
  await page.getByRole('button', { name: 'Save overview', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('unavailable'); await expect(name).toHaveValue('Keep this name');
  await page.getByRole('button', { name: 'Save overview', exact: true }).click();
  await expect(name).toHaveAttribute('aria-invalid', 'true'); await expect(name).toHaveAccessibleDescription(/Review the recipe name/);
  await expect(page.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Keep these notes');
  await page.getByRole('button', { name: 'Save overview', exact: true }).click();
  await expect(page.getByText('Draft overview saved.', { exact: true })).toBeVisible();
});

test('conflict review retains my text and requires an explicit retry at the latest revision', async ({ page }) => {
  const api = await server(page); await newDraft(page);
  await page.getByRole('textbox', { name: 'Recipe name', exact: true }).fill('My changes');
  const draft = [...api.drafts.values()][0]; api.drafts.set(draft.version_id, { ...draft, name: 'Other device', edit_revision: 2 });
  await page.getByRole('button', { name: 'Save overview', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save overview', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Review latest saved version', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Latest saved overview' })).toContainText('Other device');
  await expect(page.getByRole('textbox', { name: 'Recipe name', exact: true })).toHaveValue('My changes');
  await page.getByRole('button', { name: 'Keep my values', exact: true }).click();
  expect(api.revisions).toEqual([1]);
  await page.getByRole('button', { name: 'Save overview', exact: true }).click();
  await expect(page.getByText('Draft overview saved.', { exact: true })).toBeVisible();
  expect(api.revisions).toEqual([1, 2]); expect(api.drafts.get(draft.version_id)?.name).toBe('My changes');
});

test('unsaved text survives app navigation and switching drafts requires a choice', async ({ page }) => {
  const api = await server(page); await newDraft(page);
  await page.getByRole('textbox', { name: 'Recipe name', exact: true }).fill('Unsaved idea');
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Recipes', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Recipe name', exact: true })).toHaveValue('Unsaved idea');
  await page.getByRole('button', { name: 'New recipe', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Keep editing', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Recipe name', exact: true })).toHaveValue('Unsaved idea');
  await page.getByRole('button', { name: 'New recipe', exact: true }).click();
  await page.getByRole('button', { name: 'Discard changes and continue', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Recipe name', exact: true })).toHaveValue(''); expect(api.drafts.size).toBe(2);
});

test('loading and invalid responses never present an empty database as fact', async ({ page }) => {
  await server(page);
  let release!: () => void; const waiting = new Promise<void>((resolve) => { release = resolve; });
  let malformed = true;
  await page.route('**/api/v1/recipe-drafts?*', async (route) => {
    await waiting;
    if (malformed) return route.fulfill({ json: { items: [{ name: 'Bad payload' }], next_offset: null } });
    return route.fallback();
  });
  await page.goto('/');
  await expect(page.getByText('Loading recipes…', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New recipe', exact: true })).toBeDisabled(); release();
  await expect(page.getByRole('alert')).toContainText('unreadable');
  await expect(page.getByText('Every good batch starts with a recipe.', { exact: true })).not.toBeVisible();
  malformed = false; await page.getByRole('button', { name: 'Retry loading drafts', exact: true }).click();
  await expect(page.getByRole('button', { name: 'New recipe', exact: true })).toBeEnabled();
});

test('a late list refresh cannot overwrite the name from a completed save', async ({ page }) => {
  const api = await server(page); await newDraft(page);
  const old = [...api.drafts.values()];
  let release!: () => void; const waiting = new Promise<void>((resolve) => { release = resolve; });
  let delivered!: () => void; const finished = new Promise<void>((resolve) => { delivered = resolve; });
  await page.route('**/api/v1/recipe-drafts?*', async (route) => { await waiting; await route.fulfill({ json: { items: old, next_offset: null } }); delivered(); });
  await page.getByRole('button', { name: 'Refresh drafts', exact: true }).click();
  await page.getByRole('textbox', { name: 'Recipe name', exact: true }).fill('Latest saved name');
  await page.getByRole('button', { name: 'Save overview', exact: true }).click();
  await expect(page.getByText('Draft overview saved.', { exact: true })).toBeVisible(); release();
  await finished;
  await expect(page.getByRole('heading', { name: 'Latest saved name', exact: true })).toBeVisible();
});

test('a timed-out save that committed requires review instead of a duplicate write', async ({ page }) => {
  const api = await server(page); await newDraft(page);
  const draft = [...api.drafts.values()][0];
  let release!: () => void; const waiting = new Promise<void>((resolve) => { release = resolve; });
  let delivered!: () => void; const finished = new Promise<void>((resolve) => { delivered = resolve; });
  let first = true;
  await page.route('**/overview', async (route) => {
    if (!first) return route.fallback();
    first = false;
    const body = route.request().postDataJSON();
    const saved = { ...draft, name: body.name, description: body.description, edit_revision: 2 };
    api.drafts.set(saved.version_id, saved);
    await waiting; await route.fulfill({ json: saved }); delivered();
  });
  await page.getByRole('textbox', { name: 'Recipe name', exact: true }).fill('Committed while waiting');
  await page.getByRole('button', { name: 'Save overview', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('could not be completed', { timeout: 8000 });
  await expect(page.getByRole('textbox', { name: 'Recipe name', exact: true })).toHaveValue('Committed while waiting');
  await page.getByRole('button', { name: 'Save overview', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'This draft changed elsewhere', exact: true })).toBeVisible();
  release(); await finished;
  await page.getByRole('button', { name: 'Review latest saved version', exact: true }).click();
  await page.getByRole('button', { name: 'Use saved values', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save overview', exact: true })).toBeDisabled();
  expect(api.drafts.get(draft.version_id)?.edit_revision).toBe(2);
});

test('ingredient quantities persist exactly and unsaved rows survive navigation', async ({ page }, testInfo) => {
  const api = await server(page); await newDraft(page);
  await page.getByRole('button', { name: 'Add ingredient', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Ingredient 1 name', exact: true })).toBeFocused();
  await page.getByRole('textbox', { name: 'Ingredient 1 name', exact: true }).fill('Cascade');
  await page.getByRole('combobox', { name: 'Ingredient 1 category', exact: true }).selectOption('hops');
  await page.getByRole('textbox', { name: 'Ingredient 1 quantity', exact: true }).fill('20.123456789012');
  await page.getByRole('combobox', { name: 'Ingredient 1 unit', exact: true }).selectOption('g');
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Recipes', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Ingredient 1 quantity', exact: true })).toHaveValue('20.123456789012');
  await page.getByRole('button', { name: 'New recipe', exact: true }).click();
  await page.getByRole('button', { name: 'Keep editing', exact: true }).click();
  await page.getByRole('button', { name: 'Save ingredients', exact: true }).click();
  await expect(page.getByText('Ingredients saved.', { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Recipe name', exact: true }).fill('Hops experiment');
  await page.getByRole('button', { name: 'Save overview', exact: true }).click();
  await expect(page.getByText('Draft overview saved.', { exact: true })).toBeVisible();
  await page.reload(); await page.getByRole('button', { name: 'Open Hops experiment', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Ingredient 1 quantity', exact: true })).toHaveValue('20.123456789012');
  expect([...api.ingredients.values()][0][0].quantity).toBe('20.123456789012');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([]);
  const rowBounds = await page.getByRole('region', { name: 'Ingredient 1', exact: true }).boundingBox();
  const inputBounds = await page.getByRole('textbox', { name: 'Ingredient 1 name', exact: true }).boundingBox();
  expect(inputBounds!.x + inputBounds!.width).toBeLessThanOrEqual(rowBounds!.x + rowBounds!.width);
  await page.screenshot({ path: testInfo.outputPath('ingredient-editor.png'), fullPage: true });
  await page.getByRole('button', { name: 'Remove ingredient 1', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add ingredient', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Save ingredients', exact: true }).click();
  await expect(page.getByText('Ingredients saved.', { exact: true })).toBeVisible();
  expect([...api.ingredients.values()][0]).toEqual([]);
});

test('ingredient validation and conflicts preserve rows and require explicit review', async ({ page }) => {
  const api = await server(page); await newDraft(page);
  await page.getByRole('button', { name: 'Add ingredient', exact: true }).click();
  await page.getByRole('textbox', { name: 'Ingredient 1 name', exact: true }).fill('Keep this grain');
  await page.getByRole('textbox', { name: 'Ingredient 1 quantity', exact: true }).fill('0');
  let invalid = true;
  await page.route('**/ingredients', (route) => {
    if (route.request().method() === 'PATCH' && invalid) return route.fulfill({ status: 422, json: failure('validation_error', 'Check the highlighted fields.', [
      { path: 'ingredients[0].quantity', code: 'invalid_quantity', message: 'Supply a finite positive decimal quantity.' }]) });
    return route.fallback();
  });
  await page.getByRole('button', { name: 'Save ingredients', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Ingredient 1 quantity', exact: true })).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('textbox', { name: 'Ingredient 1 name', exact: true })).toHaveValue('Keep this grain');
  invalid = false;
  await page.getByRole('textbox', { name: 'Ingredient 1 quantity', exact: true }).fill('4.5');
  const draft = [...api.drafts.values()][0];
  api.drafts.set(draft.version_id, { ...draft, name: 'Other device name', edit_revision: 2 });
  await page.getByRole('button', { name: 'Save ingredients', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save ingredients', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Review saved ingredients', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Latest saved ingredients', exact: true })).toContainText('No ingredients saved.');
  await page.getByRole('button', { name: 'Keep my ingredient changes', exact: true }).click();
  await page.getByRole('button', { name: 'Save ingredients', exact: true }).click();
  await expect(page.getByText('Ingredients saved.', { exact: true })).toBeVisible();
  // A newer ingredient revision must not silently authorize overwriting stale overview text.
  await page.getByRole('textbox', { name: 'Recipe name', exact: true }).fill('Stale overview');
  await page.getByRole('button', { name: 'Save overview', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'This draft changed elsewhere', exact: true })).toBeVisible();
  expect(api.drafts.get(draft.version_id)?.name).toBe('Other device name');
});

test('failed ingredient loads stay distinct from an empty list and can be retried', async ({ page }) => {
  await server(page);
  let unavailable = true;
  await page.route('**/ingredients', (route) => unavailable
    ? route.fulfill({ status: 503, json: failure('unavailable', 'Recipe storage is unavailable.') }) : route.fallback());
  await newDraft(page);
  await expect(page.getByRole('button', { name: 'Add ingredient', exact: true })).toBeDisabled();
  await expect(page.getByText('No ingredients in this draft yet.', { exact: true })).not.toBeVisible();
  unavailable = false;
  await page.getByRole('button', { name: 'Retry loading ingredients', exact: true }).click();
  await page.getByRole('button', { name: 'Add ingredient', exact: true }).click();
  await page.getByRole('textbox', { name: 'Ingredient 1 name', exact: true }).fill('Discard this row');
  await page.getByRole('button', { name: 'Discard ingredient changes', exact: true }).click();
  await expect(page.getByText('No ingredients in this draft yet.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add ingredient', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Add ingredient', exact: true }).click();
  await page.getByRole('textbox', { name: 'Ingredient 1 name', exact: true }).fill('Unsaved row');
  await page.getByRole('button', { name: 'New recipe', exact: true }).click();
  await page.getByRole('button', { name: 'Discard changes and continue', exact: true }).click();
  await expect(page.getByText('No ingredients in this draft yet.', { exact: true })).toBeVisible();
});

test('failed and timed-out ingredient saves retain rows and reconcile a committed write', async ({ page }) => {
  const api = await server(page); await newDraft(page);
  await page.getByRole('button', { name: 'Add ingredient', exact: true }).click();
  await page.getByRole('textbox', { name: 'Ingredient 1 name', exact: true }).fill('Keep after failures');
  let attempt = 0;
  let release!: () => void; const waiting = new Promise<void>((resolve) => { release = resolve; });
  let delivered!: () => void; const finished = new Promise<void>((resolve) => { delivered = resolve; });
  await page.route('**/ingredients', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    attempt += 1;
    if (attempt === 1) return route.fulfill({ status: 503, json: failure('unavailable', 'Recipe storage is unavailable.') });
    if (attempt !== 2) return route.fallback();
    const draft = [...api.drafts.values()][0];
    const rows = route.request().postDataJSON().ingredients;
    api.ingredients.set(draft.version_id, rows);
    api.drafts.set(draft.version_id, { ...draft, edit_revision: 2 });
    await waiting; await route.fulfill({ json: { version_id: draft.version_id, edit_revision: 2, ingredients: rows } }); delivered();
  });
  await page.getByRole('button', { name: 'Save ingredients', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('unavailable');
  await expect(page.getByRole('textbox', { name: 'Ingredient 1 name', exact: true })).toHaveValue('Keep after failures');
  await page.getByRole('button', { name: 'Save ingredients', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('could not be completed', { timeout: 8000 });
  await page.getByRole('button', { name: 'Save ingredients', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Review saved ingredients', exact: true })).toBeVisible();
  release(); await finished;
  await page.getByRole('button', { name: 'Review saved ingredients', exact: true }).click();
  await page.getByRole('button', { name: 'Use saved ingredients', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save ingredients', exact: true })).toBeDisabled();
  expect([...api.drafts.values()][0].edit_revision).toBe(2);
});
