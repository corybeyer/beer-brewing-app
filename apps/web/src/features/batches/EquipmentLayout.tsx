import { Button, Card, SelectField, TextField } from '@brewery/ui';
import {
  sameConnection, vesselRoles, type Connection, type Layout, type Preparation, type Transfer, type Vessel, type VesselRole,
} from '@brewery/communications/batches';
import type { RecipeStep } from '@brewery/communications/recipes';

const roles: Record<VesselRole, string> = {
  hlt: 'Hot liquor tank', mash: 'Mash tun', kettle: 'Boil kettle', fermenter: 'Fermenter',
};

export function routeName(edge: Connection) {
  return `${roles[edge.source]} → ${roles[edge.target]}`;
}

export function LayoutSummary({ layout }: { layout: Layout }) {
  return <>
    {layout.vessels.map(v => <p key={v.role}>{roles[v.role]} · {v.name} · {v.capacity_ml / 1000} L ·
      {v.input_source === 'sensor' ? ' Sensor requested' : ' Manual'}</p>)}
    {layout.connections.map(edge => <p key={routeName(edge)}>{routeName(edge)}</p>)}
  </>;
}

function Litres({ label, initial, disabled, update }: {
  label: string; initial: number; disabled: boolean; update: (ml: number) => void;
}) {
  return <TextField label={label} type="number" min="0.001" max="2147483.647" step="0.001" required
    defaultValue={initial > 0 ? initial / 1000 : ''} disabled={disabled}
    onChange={event => update(event.target.validity.valid ? Math.round(Number(event.target.value) * 1000) : 0)} />;
}

type Props = {
  value: Preparation; disabled: boolean; steps: RecipeStep[];
  onChange: (layout: Layout, transfers: Transfer[]) => void;
};

export function EquipmentLayout({ value, disabled, steps, onChange }: Props) {
  const { layout, transfers } = value;
  const { vessels, connections } = layout;
  function edit(role: VesselRole, patch: Partial<Vessel>) {
    onChange({ ...layout, vessels: vessels.map(v => v.role === role ? { ...v, ...patch } : v) }, transfers);
  }
  function remove(role: VesselRole) {
    const keep = (edge: Connection) => edge.source !== role && edge.target !== role;
    onChange({ vessels: vessels.filter(v => v.role !== role), connections: connections.filter(keep) }, transfers.filter(keep));
  }
  function updateTransfer(row: Transfer, patch: Partial<Transfer>) {
    onChange(layout, transfers.map(old => old === row ? { ...row, ...patch } : old));
  }
  const pairs = vessels.flatMap(a => vessels.map(b => ({ source: a.role, target: b.role })))
    .filter(pair => pair.source !== pair.target && !connections.some(edge => sameConnection(edge, pair)));

  return <>
    <h4>Vessels and measurement inputs</h4>
    <p>Add the cooler mash tun, boil kettle and fermenter. Include a hot liquor tank if used.
      Removing a vessel also removes its planned connections and transfers.</p>
    <div className="editor-actions">
      {vesselRoles.filter(role => !vessels.some(v => v.role === role)).map(role =>
        <Button key={role} variant="secondary" disabled={disabled} onClick={() => onChange({ ...layout, vessels: [
          ...vessels, { role, name: roles[role], capacity_ml: 0, input_source: 'manual' },
        ] }, transfers)}>Add {roles[role].toLowerCase()}</Button>)}
    </div>
    {vessels.map(v => <Card className="content-card editor-form" key={v.role}>
      <h4>{roles[v.role]}</h4>
      <TextField label={roles[v.role] + ' name'} required maxLength={80} value={v.name} disabled={disabled}
        onChange={event => edit(v.role, { name: event.target.value })} />
      <Litres label={roles[v.role] + ' capacity (L)'} initial={v.capacity_ml} disabled={disabled}
        update={capacity_ml => edit(v.role, { capacity_ml })} />
      <SelectField label={roles[v.role] + ' measurement input'} value={v.input_source} disabled={disabled}
        onChange={event => edit(v.role, { input_source: event.target.value === 'sensor' ? 'sensor' : 'manual' })}>
        <option value="manual">Manual measurements</option>
        <option value="sensor">Sensor requested · unavailable</option>
      </SelectField>
      {v.input_source === 'sensor' && <p role="status">No verified sensor. Choose manual input to pass readiness.</p>}
      <Button variant="secondary" disabled={disabled} onClick={() => remove(v.role)}>Remove {roles[v.role].toLowerCase()}</Button>
    </Card>)}
    {vessels.length >= 2 && <>
      <h4>Transfer routes</h4>
      <p>Choose a direction and assign transfers to recipe steps. A profile saves the connections. Step assignments stay with this batch.</p>
      <SelectField label="Add a connection" value="" disabled={disabled || !pairs.length} onChange={event => {
        const pair = pairs.find(item => routeName(item) === event.target.value);
        if (pair) onChange({ vessels, connections: [...connections, pair] }, transfers);
      }}>
        <option value="">Add a connection</option>
        {pairs.map(pair => <option key={routeName(pair)} value={routeName(pair)}>{routeName(pair)}</option>)}
      </SelectField>
    </>}
    {connections.map(edge => {
      const title = routeName(edge);
      const rows = transfers.filter(row => sameConnection(edge, row));
      const available = steps.filter(step => !rows.some(row => row.step_id === step.id));
      return <Card key={title} className="content-card editor-form">
        <h4>{title}</h4>
        {rows.map(row => {
          const step = steps.find(item => item.id === row.step_id);
          const label = `${title} · ${step?.title}`;
          return <div className="editor-form" key={row.step_id}>
            <Litres label={label + ' (L)'} initial={row.volume_ml} disabled={disabled}
              update={volume_ml => updateTransfer(row, { volume_ml })} />
            <Button variant="secondary" disabled={disabled} onClick={() => onChange(layout, transfers.filter(t => t !== row))}>
              Remove transfer at {step?.title}
            </Button>
          </div>;
        })}
        <SelectField label={title + ' transfer step'} value="" disabled={disabled || !available.length || transfers.length >= 100}
          onChange={event => onChange(layout, [...transfers, { ...edge, step_id: event.target.value, volume_ml: 0 }])}>
          <option value="">Add transfer at step</option>
          {available.map(step => <option key={step.id} value={step.id}>{step.title}</option>)}
        </SelectField>
        <Button variant="secondary" disabled={disabled} onClick={() => onChange({
          vessels, connections: connections.filter(item => item !== edge),
        }, transfers.filter(t => !sameConnection(t, edge)))}>Remove connection and transfers</Button>
      </Card>;
    })}
  </>;
}
