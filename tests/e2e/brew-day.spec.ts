import { expect, test } from '@playwright/test';
import { server } from './recipeFixture';

test('recover an active hold, pause one timer, confirm portions and record manual readings', async ({ page }) => {
  test.setTimeout(70000);
  const api = await server(page);
  const id = 'published';
  const key = 'e4beef00-0d14-4ad3-a1a8-000000000001';
  api.drafts.set(id, { recipe_id: 'recipe', version_id: id, version_number: 1, status: 'published',
    edit_revision: 2, name: 'Summer ale', description: null });
  api.ingredients.set(id, [{ id: 'hops', name: 'Cascade', category: 'hops', quantity: '1', unit: 'oz' }]);
  api.steps.set(id, [
    { id: 'boil', title: 'Boil', instructions: 'Confirm a rolling boil', dependencies: [], anchor_step_id: null,
      timing: { duration_seconds: 3600, offset_seconds: null } },
    { id: 'hop', title: 'Late hops', instructions: 'Weigh the hops', dependencies: [], anchor_step_id: 'boil',
      timing: { duration_seconds: 60, offset_seconds: 3000 } },
    { id: 'cool', title: 'Chill', instructions: 'Check cooling', dependencies: ['boil'], anchor_step_id: null },
  ]);
  const plan = { creation_id: key, version_id: id, name: 'June', equipment: 'Cooler', profile_name: null,
    volume_ml: 19000, planned_date: '2027-06-01', review: ['recipe', 'ingredients', 'volume', 'equipment'],
    substitutions: [{ ingredient_id: 'hops', name: 'Centennial', quantity: '1', notes: '' }],
    preparation: {
      layout: { vessels: ['mash', 'kettle', 'fermenter'].map(role => ({ role, name: role, capacity_ml: 25000, input_source: 'manual' })),
        connections: [{ source: 'mash', target: 'kettle' }, { source: 'kettle', target: 'fermenter' }] },
      portions: [{ step_id: 'hop', ingredient_id: 'hops', quantity: '1' }],
      transfers: [{ step_id: 'boil', source: 'mash', target: 'kettle', volume_ml: 19000 },
        { step_id: 'cool', source: 'kettle', target: 'fermenter', volume_ml: 19000 }],
    } };
  const timestamp = (seconds: number) => new Date(Date.UTC(2027, 5, 1, 12, 0, seconds)).toISOString();
  const events: Record<string, unknown>[] = [];
  let now = 600;
  let lost = false;
  await page.route('**/batch-plans/history?*', route => route.fulfill({ json: {
    items: [{ plan, started_at: timestamp(0), completed_at: null }], next_offset: null } }));
  await page.route('**/batch-plans/*/events', route => {
    if (route.request().method() === 'POST') {
      const { command, event_id, expected_count, confirmed } = route.request().postDataJSON();
      expect(confirmed).toBe(true);
      if (expected_count === events.length) events.push({ step_id: null, item_index: null, ...command, recorded_at: timestamp(now), event_id });
      else expect(events[expected_count].event_id).toBe(event_id);
      if (!lost && command.action === 'addition') { lost = true; return route.abort('failed'); }
    }
    return route.fulfill({ json: { creation_id: key, server_time: timestamp(now), completed_at: null, events } });
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/#/brew-day');
  await button('Open June').click();
  await expect(button('Confirm start of Late hops')).toBeDisabled();
  await button('Confirm start of Boil').click();
  await expect(button('Pause Boil')).toBeEnabled();
  await expect(button('Confirm start of Chill')).toBeDisabled();
  now += 3000;
  await page.reload();
  await expect(page.getByText('Due now · Late hops')).toBeVisible();
  await button('Confirm start of Late hops').click();
  await button('Pause Boil').click();
  await expect(button('Resume Boil')).toBeEnabled();
  now += 120;
  await button('Refresh brew log').click();
  await expect(page.getByText('Timer ended · Review Late hops')).toBeVisible();
  await expect(page.getByText('Elapsed 00:50:00 · Remaining 00:10:00')).toBeVisible();
  await expect(button('Confirm finish of Late hops')).toBeDisabled();
  await button('Confirm addition · Centennial · 1 oz').click();
  await button('Retry same action').click();
  await button('Confirm finish of Late hops').click();
  expect(events.filter(e => e.action === 'addition')).toHaveLength(1);
  await button('Resume Boil').click();
  await button('Confirm transfer · Mash tun → Boil kettle · 19 L').click();
  await button('Confirm finish of Boil').click();
  await expect(button('Confirm start of Chill')).toBeEnabled();
  await page.getByRole('combobox', { name: 'Measurement vessel' }).selectOption('kettle');
  await page.getByRole('combobox', { name: 'Measurement type' }).selectOption('SG');
  await page.getByLabel('Measurement purpose').fill('Original gravity');
  await page.getByLabel('Reading (SG)').fill('1.046');
  await button('Log manual reading').click();
  await expect(page.getByText(/Manual · kettle · Original gravity · 1.046 SG/)).toBeVisible();
  await page.getByLabel('New note').fill('Chiller ready');
  await button('Save note').click();
  await expect(page.getByText(/ · Chiller ready/)).toBeVisible();
  await expect(page.getByText(/ · null · |Confirmed finish_step|Confirmed note/)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
