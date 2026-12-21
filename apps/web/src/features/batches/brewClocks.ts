import type { BrewEvent, BrewCommand, BatchPlan } from '@brewery/communications/batches';
import type { StepList } from '@brewery/communications/recipes';
import { routeName } from './EquipmentLayout';

interface Clock { start: number; paused?: number; finished?: number }

export function clocks(events: BrewEvent[]) {
  const times = new Map<string, Clock>();
  const done = new Set<string>();
  for (const event of events) {
    if (!('step_id' in event)) continue;
    const id = event.step_id;
    const at = Date.parse(event.recorded_at);
    if (event.action === 'start_step') times.set(id, { start: at });
    const clock = times.get(id);
    if (!clock) continue;
    if (event.action === 'pause') clock.paused = at;
    if (event.action === 'resume' && clock.paused !== undefined) {
      clock.start += at - clock.paused;
      delete clock.paused;
    }
    if (event.action === 'finish_step') clock.finished = at;
    if ('item_index' in event) done.add(event.action + event.item_index);
  }
  return { times, done };
}

export function timeText(seconds: number) {
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60];
  return parts.map(n => String(n).padStart(2, '0')).join(':');
}

export function describe(command: BrewCommand, plan: BatchPlan, source: StepList) {
  switch (command.action) {
    case 'note': return command.note;
    case 'reading': {
      const vessel = plan.preparation?.layout.vessels.find(v => v.role === command.vessel);
      return `Manual · ${vessel?.name ?? command.vessel} · ${command.purpose} · ${command.value} ${command.unit}`;
    }
    case 'addition': {
      const row = plan.preparation?.portions[command.item_index];
      const original = source.ingredients.find(i => i.id === row?.ingredient_id);
      const change = plan.substitutions.find(i => i.ingredient_id === row?.ingredient_id);
      return row && original ? `${change?.name ?? original.name} · ${row.quantity} ${original.unit}` : 'Unknown portion';
    }
    case 'transfer': {
      const row = plan.preparation?.transfers[command.item_index];
      return row ? `${routeName(row)} · ${row.volume_ml / 1000} L` : 'Unknown transfer';
    }
    default: return { start_step: 'Started', finish_step: 'Finished', pause: 'Paused', resume: 'Resumed' }[command.action];
  }
}
