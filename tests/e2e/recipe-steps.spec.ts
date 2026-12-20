import { expect, test } from '@playwright/test';
import { type RecipeOverview } from '@brewery/communications/recipes';
import { server, newDraft, failure } from './recipeFixture';
import AxeBuilder from '@axe-core/playwright';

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
