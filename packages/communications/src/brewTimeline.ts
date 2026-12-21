import { object, RecipeRequestError } from './recipeTransport';
import { vesselRoles, type VesselRole } from './batchPreparation';

export type BrewCommand =
  | { action: 'start_step' | 'finish_step' | 'pause' | 'resume'; step_id: string }
  | { action: 'addition' | 'transfer'; step_id: string; item_index: number }
  | { action: 'reading'; vessel: VesselRole; purpose: string; unit: '°C' | '°F' | 'SG'; value: string }
  | { action: 'note'; note: string };
export interface BrewRequest { event_id: string; expected_count: number; confirmed: true; command: BrewCommand }
export type BrewEvent = BrewCommand & { event_id: string; recorded_at: string };
export interface Timeline { events: BrewEvent[]; server_time: string; completed_at: string | null }

const timestamp = (v: unknown): v is string => typeof v === 'string' && /T.*(Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v));
const nonempty = (v: unknown): v is string => typeof v === 'string' && !!v.trim();

function event(value: unknown): value is BrewEvent {
  if (!object(value) || !nonempty(value.event_id) || !timestamp(value.recorded_at)) return false;
  switch (value.action) {
    case 'note': return nonempty(value.note);
    case 'reading': return vesselRoles.some(role => role === value.vessel) && nonempty(value.purpose) &&
      (value.unit === 'SG' || value.unit === '°F' || value.unit === '°C') &&
      nonempty(value.value) && /^-?[0-9]{1,4}(\.[0-9]{1,5})?$/.test(value.value);
    case 'addition': case 'transfer':
      return nonempty(value.step_id) && typeof value.item_index === 'number' &&
        Number.isInteger(value.item_index) && value.item_index >= 0;
    case 'start_step': case 'finish_step': case 'pause': case 'resume': return nonempty(value.step_id);
    default: return false;
  }
}

export function parseTimeline(value: unknown, id: string, pending?: BrewRequest): Timeline {
  const invalid = new RecipeRequestError('invalid_response', 'Could not verify the brew log.');
  if (!object(value) || value.creation_id !== id || !timestamp(value.server_time) ||
      !(value.completed_at === null || timestamp(value.completed_at)) ||
      !Array.isArray(value.events) || !value.events.every(event)) throw invalid;
  // V1 encodes unused optional fields as null. Keep only fields on the selected action.
  const events = value.events.map(row => Object.fromEntries(
    Object.entries(row).filter(([, field]) => field !== null)) as BrewEvent);
  if (new Set(events.map(row => row.event_id)).size !== events.length ||
      events.some((row, i) => Date.parse(row.recorded_at) > Date.parse(i + 1 < events.length ?
        events[i + 1].recorded_at : String(value.completed_at ?? value.server_time)))) throw invalid;
  if (pending) {
    const saved = events[pending.expected_count];
    if (!saved || saved.event_id !== pending.event_id ||
        Object.entries(pending.command).some(([key, field]) => saved[key as keyof BrewEvent] !== field)) throw invalid;
  }
  return { events, server_time: value.server_time, completed_at: value.completed_at };
}
