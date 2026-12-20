export interface RecipeOverview {
  recipe_id: string; version_id: string; version_number: number;
  name: string | null; description: string | null; edit_revision: number; status: 'draft' | 'published';
}
export interface DraftPage { items: RecipeOverview[]; next_offset: number | null }
export interface FieldIssue { path: string; code: string; message: string }
export class RecipeRequestError extends Error {
  constructor(public code: string, message: string, public issues: FieldIssue[] = []) { super(message); }
}
const endpoint = '/api/v1/recipe-drafts';
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const nullableText = (value: unknown) => value === null || typeof value === 'string';
const positiveInteger = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0;
const isFieldIssue = (issue: unknown): issue is FieldIssue =>
  object(issue) && typeof issue.path === 'string' && typeof issue.code === 'string' && typeof issue.message === 'string';

export function parseOverview(value: unknown): RecipeOverview {
  if (!object(value) || typeof value.recipe_id !== 'string' || !value.recipe_id ||
      typeof value.version_id !== 'string' || !value.version_id || !positiveInteger(value.version_number) ||
      !positiveInteger(value.edit_revision) || (value.status !== 'draft' && value.status !== 'published') || !nullableText(value.name) || !nullableText(value.description)) {
    throw new RecipeRequestError('invalid_response', 'The recipe service returned an unreadable draft. Please retry.');
  }
  return value as unknown as RecipeOverview;
}

async function request(path: string, signal: AbortSignal, method = 'GET', payload?: unknown): Promise<unknown> {
  try {
    const response = await fetch(path, { method, signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json',
        ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: payload === undefined ? undefined : JSON.stringify(payload) });
    const value: unknown = await response.json();
    if (!response.ok) {
      if (object(value) && object(value.error) && typeof value.error.code === 'string' && typeof value.error.message === 'string') {
        const issues = Array.isArray(value.error.issues) ? value.error.issues.filter(isFieldIssue) : [];
        throw new RecipeRequestError(value.error.code, value.error.message, issues);
      }
      throw new RecipeRequestError('unavailable', 'Recipe storage is unavailable. Please retry.');
    }
    if (response.status !== 200 && response.status !== 201) throw new RecipeRequestError('invalid_response', 'The recipe service returned an unexpected response.');
    return value;
  } catch (error) {
    if (signal.aborted || error instanceof RecipeRequestError) throw error;
    throw new RecipeRequestError('unavailable', 'The request could not be completed. Your entered values are still here. Please retry.');
  }
}

export async function listDrafts(signal: AbortSignal, offset = 0, nameQuery = '', includePublished = false): Promise<DraftPage> {
  const parameters = new URLSearchParams({ limit: '50', offset: String(offset) });
  if (nameQuery) parameters.set('q', nameQuery);
  if (includePublished) parameters.set('include_published', 'true');
  const value = await request(`${endpoint}?${parameters}`, signal);
  if (!object(value) || !Array.isArray(value.items) || value.items.length > 50 ||
      !(value.next_offset === null || Number.isSafeInteger(value.next_offset) && Number(value.next_offset) > offset && Number(value.next_offset) <= 100000)) {
    throw new RecipeRequestError('invalid_response', 'The recipe list could not be read. Please retry.');
  }
  return { items: value.items.map(parseOverview), next_offset: value.next_offset as number | null };
}

export function newCreationId(): string {
  // getRandomValues is available on the Pi's plain HTTP origin, unlike randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export async function createDraft(creationId: string, signal: AbortSignal): Promise<RecipeOverview> {
  const value = parseOverview(await request(endpoint, signal, 'POST', { creation_id: creationId }));
  if (value.recipe_id !== creationId.toLowerCase()) throw new RecipeRequestError('invalid_response', 'The created draft could not be verified. Retry with the same creation request.');
  return value;
}
export async function loadDraft(versionId: string, signal: AbortSignal): Promise<RecipeOverview> {
  const value = parseOverview(await request(`${endpoint}/${encodeURIComponent(versionId)}`, signal));
  if (value.version_id !== versionId) throw new RecipeRequestError('invalid_response', 'The returned draft does not match your selection. Please retry.');
  return value;
}
export interface PublicationCheck {
  version_id: string; edit_revision: number; checks_pass: boolean; issues: FieldIssue[];
}

export async function checkPublication(draft: RecipeOverview, signal: AbortSignal): Promise<PublicationCheck> {
  const path = `${endpoint}/${encodeURIComponent(draft.version_id)}/publication-check?expected_revision=${draft.edit_revision}`;
  const value = await request(path, signal);
  if (!object(value) || value.version_id !== draft.version_id || value.edit_revision !== draft.edit_revision ||
      !Array.isArray(value.issues) || !value.issues.every(isFieldIssue) || value.checks_pass !== (value.issues.length === 0)) {
    throw new RecipeRequestError('invalid_response', 'The publication check could not be verified. Please retry.');
  }
  return value as unknown as PublicationCheck;
}

export async function publishRecipe(draft: RecipeOverview, signal: AbortSignal): Promise<RecipeOverview> {
  const path = `${endpoint}/${encodeURIComponent(draft.version_id)}/publish`;
  const value = parseOverview(await request(path, signal, 'POST', { expected_revision: draft.edit_revision }));
  if (value.status !== 'published' || value.version_id !== draft.version_id || value.recipe_id !== draft.recipe_id ||
      value.version_number !== draft.version_number || value.edit_revision !== draft.edit_revision + 1) {
    throw new RecipeRequestError('invalid_response', 'Publication could not be verified. Review the saved version before retrying.');
  }
  return value;
}

export async function createRecipeRevision(source: RecipeOverview, creationId: string, signal: AbortSignal): Promise<RecipeOverview> {
  const path = `${endpoint}/${encodeURIComponent(source.version_id)}/revisions`;
  const value = parseOverview(await request(path, signal, 'POST', { creation_id: creationId }));
  if (value.version_id === source.version_id || value.recipe_id !== source.recipe_id || value.version_number <= source.version_number) {
    throw new RecipeRequestError('invalid_response', 'The new revision could not be verified. Retry with the same creation request.');
  }
  return value;
}

export async function saveOverview(draft: RecipeOverview, name: string, description: string, signal: AbortSignal): Promise<RecipeOverview> {
  const value = parseOverview(await request(`${endpoint}/${encodeURIComponent(draft.version_id)}/overview`, signal, 'PATCH', {
    expected_revision: draft.edit_revision, name: name.trim() || null, description: description || null,
  }));
  if (value.version_id !== draft.version_id || value.recipe_id !== draft.recipe_id || value.version_number !== draft.version_number || value.edit_revision !== draft.edit_revision + 1) {
    throw new RecipeRequestError('invalid_response', 'The save response could not be verified. Review the latest saved version before retrying.');
  }
  return value;
}

export interface RecipeIngredient { id: string; name: string | null; category: string | null; quantity: string | null; unit: string | null }
export interface IngredientList { version_id: string; edit_revision: number; ingredients: RecipeIngredient[] }
const decimalText = (value: unknown) => value === null || typeof value === 'string' && /^[0-9]+(?:\.[0-9]+)?$/.test(value);
function parseIngredients(value: unknown, versionId: string): IngredientList {
  if (!object(value) || value.version_id !== versionId || !positiveInteger(value.edit_revision) || !Array.isArray(value.ingredients) ||
      !value.ingredients.every((row) => object(row) && typeof row.id === 'string' && row.id.length > 0 &&
        nullableText(row.name) && nullableText(row.category) && nullableText(row.unit) &&
        decimalText(row.quantity)) ||
      new Set(value.ingredients.map((row) => (row as RecipeIngredient).id)).size !== value.ingredients.length) {
    throw new RecipeRequestError('invalid_response', 'The ingredient list could not be read. Please retry.');
  }
  return value as unknown as IngredientList;
}
export async function loadIngredients(versionId: string, signal: AbortSignal): Promise<IngredientList> {
  return parseIngredients(await request(`${endpoint}/${encodeURIComponent(versionId)}/ingredients`, signal), versionId);
}
export async function saveIngredients(current: IngredientList, ingredients: RecipeIngredient[], signal: AbortSignal): Promise<IngredientList> {
  const saved = parseIngredients(await request(`${endpoint}/${encodeURIComponent(current.version_id)}/ingredients`, signal, 'PATCH', {
    expected_revision: current.edit_revision, ingredients,
  }), current.version_id);
  if (saved.edit_revision !== current.edit_revision + 1) throw new RecipeRequestError('invalid_response', 'The ingredient save could not be verified. Review the saved list before retrying.');
  return saved;
}

export interface GrainProfile {
  revision_id: string; name: string; manufacturer: string | null; potential_ppg: string | null;
  potential_status: string; potential_note: string | null; source_url: string | null; flavor_notes: string | null;
  flavor_tags: string[]; source_label: string; source_retrieved_at: string;
}
export interface ConversionPreview {
  proposal_id: string; source_ingredient_id: string; target_ingredient_id: string; target_name: string;
  target_unit: string; target_amount: string; exact_amount_numerator: string; exact_amount_denominator: string;
  gravity_points_numerator: string; gravity_points_denominator: string; comparison_point: string; weighing_note: string;
}
function parseConversion(value: unknown): ConversionPreview {
  const fields = ['proposal_id', 'source_ingredient_id', 'target_ingredient_id', 'target_name', 'target_unit',
    'target_amount', 'exact_amount_numerator', 'exact_amount_denominator', 'gravity_points_numerator',
    'gravity_points_denominator', 'comparison_point', 'weighing_note'] as const;
  if (!object(value) || fields.some((key) => typeof value[key] !== 'string' || !value[key])) {
    throw new RecipeRequestError('invalid_response', 'The conversion preview could not be verified. Please retry.');
  }
  return value as unknown as ConversionPreview;
}
export async function listGrainProfiles(signal: AbortSignal): Promise<GrainProfile[]> {
  const value = await request(`${endpoint}/catalogue/grains`, signal);
  if (!Array.isArray(value) || value.length > 1000 || !value.every((profile) => object(profile) &&
      typeof profile.revision_id === 'string' && typeof profile.name === 'string' &&
      nullableText(profile.manufacturer) && nullableText(profile.potential_ppg) &&
      typeof profile.potential_status === 'string' && nullableText(profile.potential_note) &&
      nullableText(profile.source_url) &&
      nullableText(profile.flavor_notes) && Array.isArray(profile.flavor_tags) &&
      profile.flavor_tags.every((tag) => typeof tag === 'string') && typeof profile.source_label === 'string' &&
      typeof profile.source_retrieved_at === 'string')) {
    throw new RecipeRequestError('invalid_response', 'The grain catalogue could not be read. Please retry.');
  }
  return value as GrainProfile[];
}
export async function createConversionPreview(versionId: string, input: Record<string, string | number | null>, signal: AbortSignal): Promise<ConversionPreview> {
  return parseConversion(await request(`${endpoint}/${encodeURIComponent(versionId)}/conversion-proposals`, signal, 'POST', input));
}
export async function loadConversionPreview(versionId: string, proposalId: string, signal: AbortSignal): Promise<ConversionPreview> {
  return parseConversion(await request(`${endpoint}/${encodeURIComponent(versionId)}/conversion-proposals/${encodeURIComponent(proposalId)}`, signal));
}
export async function applyConversion(versionId: string, proposalId: string, expectedRevision: number, signal: AbortSignal): Promise<RecipeOverview> {
  return parseOverview(await request(`${endpoint}/${encodeURIComponent(versionId)}/conversion-proposals/${encodeURIComponent(proposalId)}/apply`, signal, 'POST', { expected_revision: expectedRevision }));
}

export const maxStepSeconds = 604800;
export interface StepTiming { duration_seconds: number | null; offset_seconds: number | null }
export interface RecipeStep { id: string; title: string | null; instructions: string | null;
  dependencies: string[]; anchor_step_id: string | null; timing?: StepTiming | null }
export interface StepAddition { step_id: string; ingredient_id: string; quantity: string | null; unit: string | null }
export const maxStepAdditions = 500;
export interface StepList extends IngredientList {
  steps: RecipeStep[]; linked_addition_step_ids: string[]; additions: StepAddition[];
}
function parseSteps(value: unknown, versionId: string): StepList {
  if (!object(value) || !Array.isArray(value.steps) || !Array.isArray(value.linked_addition_step_ids) ||
      !Array.isArray(value.additions)) {
    throw new RecipeRequestError('invalid_response', 'The recipe steps could not be read. Please retry.');
  }
  const { ingredients } = parseIngredients(value, versionId);
  const { steps, additions, linked_addition_step_ids: linked } = value;
  const seconds = (amount: unknown) => amount === null ||
    typeof amount === 'number' && Number.isInteger(amount) && amount >= 0 && amount <= maxStepSeconds;
  if (!steps.every((step) => object(step) && typeof step.id === 'string' && step.id.length > 0 &&
        nullableText(step.title) && nullableText(step.instructions) && nullableText(step.anchor_step_id) &&
        (step.timing === undefined || step.timing === null || object(step.timing) &&
          seconds(step.timing.duration_seconds) && seconds(step.timing.offset_seconds)) &&
        Array.isArray(step.dependencies) && step.dependencies.every((id) => typeof id === 'string' && id.length > 0) &&
        new Set(step.dependencies).size === step.dependencies.length)) {
    throw new RecipeRequestError('invalid_response', 'The recipe steps could not be read. Please retry.');
  }
  const stepIds = new Set(steps.map((step) => (step as RecipeStep).id));
  const ingredientIds = new Set(ingredients.map((ingredient) => ingredient.id));
  if (stepIds.size !== steps.length ||
      !additions.every((item) => object(item) && typeof item.step_id === 'string' && stepIds.has(item.step_id) &&
        typeof item.ingredient_id === 'string' && ingredientIds.has(item.ingredient_id) &&
        decimalText(item.quantity) && nullableText(item.unit))) {
    throw new RecipeRequestError('invalid_response', 'The recipe steps could not be read. Please retry.');
  }
  const linkedIds = new Set(additions.map((item) => (item as StepAddition).step_id));
  if (linkedIds.size !== linked.length || new Set(linked).size !== linked.length ||
      !linked.every((id) => typeof id === 'string' && linkedIds.has(id))) {
    throw new RecipeRequestError('invalid_response', 'The recipe steps could not be read. Please retry.');
  }
  return value as unknown as StepList;
}
export async function loadSteps(versionId: string, signal: AbortSignal): Promise<StepList> {
  return parseSteps(await request(`${endpoint}/${encodeURIComponent(versionId)}/steps`, signal), versionId);
}
export async function saveSteps(current: StepList, steps: RecipeStep[], signal: AbortSignal, additions?: StepAddition[]): Promise<StepList> {
  const saved = parseSteps(await request(`${endpoint}/${encodeURIComponent(current.version_id)}/steps`, signal, 'PATCH', {
    expected_revision: current.edit_revision, steps, additions,
  }), current.version_id);
  if (saved.edit_revision !== current.edit_revision + 1) throw new RecipeRequestError('invalid_response', 'The step save could not be verified. Review the latest saved steps before retrying.');
  return saved;
}

export type VolumePurpose = 'fermenter' | 'kettle' | 'packaged';
export type VolumeUnit = 'mL' | 'L' | 'US_fl_oz' | 'US_gal';
export interface RecipeVolumeTarget { purpose: VolumePurpose; amount: string; unit: VolumeUnit }
export interface RecipeDetails {
  version_id: string; edit_revision: number; source: string | null; tags: string[]; volume_targets: RecipeVolumeTarget[];
}
export interface RecipeDetailsInput { source: string | null; tags: string[]; volume_targets: RecipeVolumeTarget[] }
function parseRecipeDetails(value: unknown, versionId: string): RecipeDetails {
  if (!object(value) || value.version_id !== versionId || !positiveInteger(value.edit_revision) ||
      !nullableText(value.source) || (typeof value.source === 'string' && value.source.length > 2000) ||
      !Array.isArray(value.tags) || value.tags.length > 32 || !Array.isArray(value.volume_targets) ||
      value.volume_targets.length > 3) {
    throw new RecipeRequestError('invalid_response', 'Recipe details could not be read. Please retry.');
  }
  const tags = value.tags;
  const targets = value.volume_targets;
  if (!tags.every((tag) => typeof tag === 'string' && tag.length > 0 && tag.length <= 100 && tag === tag.trim()) ||
      new Set(tags.map((tag) => (tag as string).toLocaleLowerCase('und'))).size !== tags.length ||
      !targets.every((target) => object(target) &&
        (target.purpose === 'fermenter' || target.purpose === 'kettle' || target.purpose === 'packaged') &&
        typeof target.amount === 'string' && /^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,12})?$/.test(target.amount) &&
        Number(target.amount) > 0 &&
        (target.unit === 'mL' || target.unit === 'L' || target.unit === 'US_fl_oz' || target.unit === 'US_gal')) ||
      new Set(targets.map((target) => (target as RecipeVolumeTarget).purpose)).size !== targets.length) {
    throw new RecipeRequestError('invalid_response', 'Recipe details could not be read. Please retry.');
  }
  return value as unknown as RecipeDetails;
}
export async function loadRecipeDetails(versionId: string, signal: AbortSignal): Promise<RecipeDetails> {
  return parseRecipeDetails(await request(`${endpoint}/${encodeURIComponent(versionId)}/details`, signal), versionId);
}
export async function saveRecipeDetails(current: RecipeDetails, input: RecipeDetailsInput, signal: AbortSignal): Promise<RecipeDetails> {
  const saved = parseRecipeDetails(await request(`${endpoint}/${encodeURIComponent(current.version_id)}/details`, signal, 'PATCH', {
    expected_revision: current.edit_revision, ...input,
  }), current.version_id);
  if (saved.edit_revision !== current.edit_revision + 1) {
    throw new RecipeRequestError('invalid_response', 'The details save could not be verified. Review the latest saved values before retrying.');
  }
  return saved;
}
