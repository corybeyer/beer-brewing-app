import { object } from './recipeTransport';

export const vesselRoles = ['hlt', 'mash', 'kettle', 'fermenter'] as const;
export type VesselRole = typeof vesselRoles[number];
export interface Vessel {
  role: VesselRole; name: string; capacity_ml: number; input_source: 'manual' | 'sensor';
}
export interface Connection { source: VesselRole; target: VesselRole }
export interface Layout { vessels: Vessel[]; connections: Connection[] }
export interface Transfer extends Connection { step_id: string; volume_ml: number }
export interface Portion { step_id: string; ingredient_id: string; quantity: string }
export interface Preparation { layout: Layout; transfers: Transfer[]; portions: Portion[] }

export function validReplacementQuantity(value: string): boolean {
  return /^(0|[1-9][0-9]{0,11})(\.[0-9]{1,12})?$/.test(value) && /[1-9]/.test(value);
}

const ml = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2147483647;
const id = (value: unknown) => typeof value === 'string' && !!value.trim() && value.length <= 128;
export const sameConnection = (a: Connection, b: Connection) => a.source === b.source && a.target === b.target;

export function validLayout(value: unknown): value is Layout {
  if (!object(value) || !Array.isArray(value.vessels) || !Array.isArray(value.connections) ||
      value.vessels.length > 4 || value.connections.length > 12) return false;
  const roles = new Set<string>();
  for (const vessel of value.vessels) {
    if (!object(vessel) || typeof vessel.role !== 'string' || !vesselRoles.some(role => role === vessel.role) ||
        roles.has(vessel.role) || typeof vessel.name !== 'string' || !vessel.name.trim() || vessel.name.length > 80 ||
        !ml(vessel.capacity_ml) || !['manual', 'sensor'].some(choice => choice === vessel.input_source)) return false;
    roles.add(vessel.role);
  }
  const connections = new Set<string>();
  for (const edge of value.connections) {
    if (!object(edge) || typeof edge.source !== 'string' || typeof edge.target !== 'string' ||
        edge.source === edge.target || !roles.has(edge.source) || !roles.has(edge.target)) return false;
    connections.add(edge.source + ':' + edge.target);
  }
  return connections.size === value.connections.length;
}

export function validPreparation(value: unknown): value is Preparation {
  if (!object(value) || !validLayout(value.layout) || !Array.isArray(value.transfers) || value.transfers.length > 100 ||
      !Array.isArray(value.portions) || value.portions.length > 500) return false;
  const { connections } = value.layout;
  return value.transfers.every(row => object(row) && id(row.step_id) && ml(row.volume_ml) &&
      connections.some(edge => edge.source === row.source && edge.target === row.target)) &&
    value.portions.every(row => object(row) && id(row.step_id) && id(row.ingredient_id) &&
      typeof row.quantity === 'string' && validReplacementQuantity(row.quantity));
}

// PostgreSQL JSONB may reorder object keys, but array order and decimal text must survive a retry.
export function samePreparation(left: Preparation | null, right: Preparation | null): boolean {
  if (!left || !right) return left === right;
  const sameRows = <T extends object>(a: T[], b: T[]) => a.length === b.length &&
    a.every((row, index) => Object.entries(row).every(([key, value]) => value === b[index][key as keyof T]));
  return sameRows(left.layout.vessels, right.layout.vessels) && sameRows(left.layout.connections, right.layout.connections) &&
    sameRows(left.transfers, right.transfers) && sameRows(left.portions, right.portions);
}
