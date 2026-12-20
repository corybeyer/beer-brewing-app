import { endpoint, object, request, RecipeRequestError } from './recipeTransport';

export const reviewItems = ['recipe', 'ingredients', 'equipment', 'volume'] as const;
export type ReviewItem = typeof reviewItems[number];
export interface EquipmentProfile { profile_name: string; equipment: string }

function validProfileLabel(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 80;
}

export async function equipmentProfiles(signal: AbortSignal): Promise<EquipmentProfile[]> {
  const rows = await request(`${endpoint}/equipment/profiles`, signal);
  if (!Array.isArray(rows) || rows.length > 50 || !rows.every(row => object(row) &&
      validProfileLabel(row.profile_name) && typeof row.equipment === 'string' &&
      !!row.equipment.trim() && row.equipment.length <= 1000)) {
    throw new RecipeRequestError('invalid_response', 'Could not verify equipment profiles.');
  }
  return rows;
}

export interface BatchSubstitution { ingredient_id: string; name: string; quantity: string; notes: string }

export function validReplacementQuantity(value: string): boolean {
  return /^(0|[1-9][0-9]{0,11})(\.[0-9]{1,12})?$/.test(value) && /[1-9]/.test(value);
}

function validSubstitutions(rows: unknown): rows is BatchSubstitution[] {
  return Array.isArray(rows) && rows.length <= 100 && rows.every(row => object(row) &&
    typeof row.ingredient_id === 'string' && !!row.ingredient_id && row.ingredient_id.length <= 128 &&
    typeof row.name === 'string' && !!row.name.trim() && row.name.length <= 200 &&
    typeof row.quantity === 'string' && validReplacementQuantity(row.quantity) &&
    typeof row.notes === 'string' && row.notes.length <= 500) &&
    new Set(rows.map(row => row.ingredient_id)).size === rows.length;
}

export interface BatchSetup {
  substitutions: BatchSubstitution[];
  profile_name: string | null; review: ReviewItem[];
  creation_id: string; name: string; planned_date: string; equipment: string; volume_ml: number;
}
export interface BatchPlan extends BatchSetup { version_id: string }

function batchPlan(value: unknown, version: string): BatchPlan {
  if (!object(value) || value.version_id !== version || !validSubstitutions(value.substitutions) ||
      (value.profile_name !== null && !validProfileLabel(value.profile_name)) ||
      !Array.isArray(value.review) || !value.review.every(item => reviewItems.includes(item)) ||
      new Set(value.review).size !== value.review.length || typeof value.creation_id !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value.creation_id) ||
      typeof value.name !== 'string' || !value.name.trim() || value.name.length > 120 ||
      typeof value.equipment !== 'string' || !value.equipment.trim() || value.equipment.length > 1000 ||
      typeof value.planned_date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value.planned_date) ||
      !Number.isFinite(Date.parse(value.planned_date)) || new Date(value.planned_date).toISOString().slice(0, 10) !== value.planned_date ||
      typeof value.volume_ml !== 'number' || !Number.isInteger(value.volume_ml) || value.volume_ml < 1 || value.volume_ml > 2147483647) {
    throw new RecipeRequestError('invalid_response', 'Could not verify the saved batch plan.');
  }
  return { substitutions: value.substitutions, version_id: version, creation_id: value.creation_id, name: value.name, equipment: value.equipment,
    volume_ml: value.volume_ml, planned_date: value.planned_date, profile_name: value.profile_name, review: value.review };
}

const plansPath = (version: string) => `${endpoint}/${encodeURIComponent(version)}/batch-plans`;

export async function recentBatchPlans(version: string, signal: AbortSignal): Promise<BatchPlan[]> {
  const rows = await request(plansPath(version), signal);
  if (!Array.isArray(rows) || rows.length > 50) throw new RecipeRequestError('invalid_response', 'Could not read batch plans.');
  return rows.map(row => batchPlan(row, version));
}

export async function saveBatchPlan(version: string, setup: BatchSetup, signal: AbortSignal): Promise<BatchPlan> {
  const plan = batchPlan(await request(plansPath(version), signal, 'POST', setup), version);
  const { review, substitutions, ...fields } = setup;
  if (Object.entries(fields).some(([key, value]) => plan[key as keyof typeof fields] !== value) ||
      review.join() !== plan.review.join() || substitutions.length !== plan.substitutions.length ||
      substitutions.some((row, index) => Object.entries(row).some(([field, value]) =>
        plan.substitutions[index][field as keyof BatchSubstitution] !== value))) {
    throw new RecipeRequestError('invalid_response', 'The saved batch did not match this request.');
  }
  return plan;
}
