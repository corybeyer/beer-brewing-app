import { parseTimeline, type BrewRequest } from './brewTimeline';
export * from './brewTimeline';
import {
  validPreparation, validLayout, validReplacementQuantity, samePreparation, type Preparation, type Layout,
} from './batchPreparation';
export * from './batchPreparation';
import { endpoint, object, request, RecipeRequestError } from './recipeTransport';

export const reviewItems = ['recipe', 'ingredients', 'equipment', 'volume'] as const;
export type ReviewItem = typeof reviewItems[number];
export interface EquipmentProfile { layout: Layout | null; profile_name: string; equipment: string }

function validProfileLabel(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 80;
}

export async function equipmentProfiles(signal: AbortSignal): Promise<EquipmentProfile[]> {
  const rows = await request(`${endpoint}/equipment/profiles`, signal);
  if (!Array.isArray(rows) || rows.length > 50 || !rows.every(row => object(row) &&
      (row.layout === null || validLayout(row.layout)) && validProfileLabel(row.profile_name) && typeof row.equipment === 'string' &&
      !!row.equipment.trim() && row.equipment.length <= 1000)) {
    throw new RecipeRequestError('invalid_response', 'Could not verify equipment profiles.');
  }
  return rows;
}

export interface BatchSubstitution { ingredient_id: string; name: string; quantity: string; notes: string }

function validSubstitutions(rows: unknown): rows is BatchSubstitution[] {
  return Array.isArray(rows) && rows.length <= 100 && rows.every(row => object(row) &&
    typeof row.ingredient_id === 'string' && !!row.ingredient_id && row.ingredient_id.length <= 128 &&
    typeof row.name === 'string' && !!row.name.trim() && row.name.length <= 200 &&
    typeof row.quantity === 'string' && validReplacementQuantity(row.quantity) &&
    typeof row.notes === 'string' && row.notes.length <= 500) &&
    new Set(rows.map(row => row.ingredient_id)).size === rows.length;
}

export interface BatchSetup {
  preparation: Preparation | null;
  substitutions: BatchSubstitution[];
  profile_name: string | null; review: ReviewItem[];
  creation_id: string; name: string; planned_date: string; equipment: string; volume_ml: number;
}
export interface BatchPlan extends BatchSetup { version_id: string }

function batchPlan(value: unknown, version: string): BatchPlan {
  if (!object(value) || value.version_id !== version || (value.preparation !== null && !validPreparation(value.preparation)) || !validSubstitutions(value.substitutions) ||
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
  return { preparation: value.preparation, substitutions: value.substitutions, version_id: version, creation_id: value.creation_id, name: value.name, equipment: value.equipment,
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
  const { review, substitutions, preparation, ...fields } = setup;
  if (!samePreparation(preparation, plan.preparation) || Object.entries(fields).some(([key, value]) => plan[key as keyof typeof fields] !== value) ||
      review.join() !== plan.review.join() || substitutions.length !== plan.substitutions.length ||
      substitutions.some((row, index) => Object.entries(row).some(([field, value]) =>
        plan.substitutions[index][field as keyof BatchSubstitution] !== value))) {
    throw new RecipeRequestError('invalid_response', 'The saved batch did not match this request.');
  }
  return plan;
}

export async function checkBatchPlan(version: string, setup: BatchSetup, signal: AbortSignal): Promise<string[]> {
  const result = await request(`${plansPath(version)}/check`, signal, 'POST', setup);
  if (!object(result) || result.version_id !== version || result.creation_id !== setup.creation_id ||
      !Array.isArray(result.blockers) || !result.blockers.every(message => typeof message === 'string' && message.trim()) ||
      result.ready !== (result.blockers.length === 0)) {
    throw new RecipeRequestError('invalid_response', 'Could not verify readiness. Check this plan again.');
  }
  return result.blockers;
}

export type BatchStatus = 'all' | 'planned' | 'active' | 'completed';
export type BatchAction = 'start' | 'complete';
export interface BatchRecord { plan: BatchPlan; started_at: string | null; completed_at: string | null }
export interface BatchPage { items: BatchRecord[]; next_offset: number | null }

export function batchStatus(row: BatchRecord) {
  return row.completed_at ? 'completed' : row.started_at ? 'active' : 'planned';
}

function sessionTimes(row: Record<string, unknown>) {
  const { started_at, completed_at } = row;
  const timestamp = (v: unknown): v is string => typeof v === 'string' &&
    /T.*(Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v));
  if ((started_at !== null && !timestamp(started_at)) || (completed_at !== null &&
      (!timestamp(completed_at) || !started_at || Date.parse(completed_at) < Date.parse(started_at)))) {
    throw new RecipeRequestError('invalid_response', 'Could not verify brew session times.');
  }
  return { started_at, completed_at };
}

export async function batchHistory(status: BatchStatus, offset: number, signal: AbortSignal): Promise<BatchPage> {
  const value = await request(`${endpoint}/batch-plans/history?status=${status}&offset=${offset}`, signal);
  const invalid = new RecipeRequestError('invalid_response', 'Could not verify batch history.');
  if (!object(value) || !Array.isArray(value.items) || value.items.length > 10 ||
      !(value.next_offset === null || value.next_offset === offset + 10 && value.items.length === 10)) throw invalid;
  const items = value.items.map(row => {
    if (!object(row) || !object(row.plan) || typeof row.plan.version_id !== 'string' || !row.plan.version_id) throw invalid;
    const record = { plan: batchPlan(row.plan, row.plan.version_id), ...sessionTimes(row) };
    if (status !== 'all' && batchStatus(record) !== status) throw invalid;
    return record;
  });
  return { items, next_offset: value.next_offset as number | null };
}

export async function confirmBatch(id: string, action: BatchAction, signal: AbortSignal) {
  const result = await request(`${endpoint}/batch-plans/${encodeURIComponent(id)}/session`, signal, 'POST',
    { action, confirmed: true });
  if (!object(result) || result.creation_id !== id || !sessionTimes(result).started_at ||
      (action === 'complete') !== !!result.completed_at) {
    throw new RecipeRequestError('invalid_response', 'Could not confirm this brew session.');
  }
}

export async function brewTimeline(id: string, signal: AbortSignal, pending?: BrewRequest) {
  const path = `${endpoint}/batch-plans/${encodeURIComponent(id)}/events`;
  return parseTimeline(await request(path, signal, pending ? 'POST' : 'GET', pending), id, pending);
}
