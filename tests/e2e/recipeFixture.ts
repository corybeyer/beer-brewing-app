import { expect, type Page } from '@playwright/test';
import { type RecipeOverview, type RecipeIngredient, type RecipeStep, type RecipeDetails, type StepAddition } from '@brewery/communications/recipes';

export const endpoint = '**/api/v1/recipe-drafts**';
export const failure = (code: string, message: string, issues: { path: string; code: string; message: string }[] = []) => ({ error: { code, message, issues } });

export async function server(page: Page, loseFirstCreate = false, markFirstStepLinked = false) {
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

export async function newDraft(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'New recipe', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Recipe name', exact: true })).toBeFocused();
}
