import { expect, test } from '@playwright/test';
import { type RecipeOverview } from '@brewery/communications/recipes';
import { server, newDraft, failure } from './recipeFixture';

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
    const number = 1 + new Set(keys).size;
    const copy: RecipeOverview = { ...original, version_id: `draft-revision-${number}`, version_number: number, status: 'draft', edit_revision: 1 };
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
  await revise.click();
  await expect(page.getByText('Opened draft version 3 based on published version 1.')).toBeVisible();
  expect(keys[2]).not.toBe(keys[0]);
  expect(api.drafts.size).toBe(3);
  expect(api.drafts.get(id)).toEqual(original);
});
