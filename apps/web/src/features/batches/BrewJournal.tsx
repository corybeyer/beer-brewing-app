import { useState } from 'react';
import { Button, Card, SelectField, TextAreaField, TextField } from '@brewery/ui';
import type { BatchPlan, BrewCommand, VesselRole } from '@brewery/communications/batches';

type Unit = '°C' | '°F' | 'SG';
interface Props { plan: BatchPlan; disabled: boolean; record: (command: BrewCommand, saved: () => void) => void }

export function BrewJournal({ plan, disabled, record }: Props) {
  const [vessel, setVessel] = useState<VesselRole | ''>('');
  const [unit, setUnit] = useState<Unit>('°F');
  const [value, setValue] = useState('');
  const [purpose, setPurpose] = useState('');
  const [note, setNote] = useState('');
  const valid = /^-?[0-9]{1,4}(\.[0-9]{1,5})?$/.test(value) && (unit !== 'SG' || Number(value) > 0);
  return <Card className="content-card editor-form">
    <h2 id="manual-readings" tabIndex={-1}>Manual readings</h2>
    <p>Record a spot measurement now. These entries do not track live conditions.</p>
    <SelectField label="Measurement vessel" disabled={disabled} value={vessel}
      onChange={e => setVessel(e.target.value as VesselRole)}>
      <option value="">Choose a vessel</option>
      {plan.preparation?.layout.vessels.map(v => <option key={v.role} value={v.role}>{v.name} · {v.role}</option>)}
    </SelectField>
    <SelectField label="Measurement type" disabled={disabled} value={unit}
      onChange={e => { setUnit(e.target.value as Unit); setValue(''); }}>
      <option value="°F">Temperature (°F)</option><option value="°C">Temperature (°C)</option>
      <option value="SG">Specific gravity (SG)</option>
    </SelectField>
    <TextField label="Measurement purpose" hint="For example, mash rest or pre-boil gravity" disabled={disabled}
      value={purpose} maxLength={100} onChange={e => setPurpose(e.target.value)} />
    <TextField label={`Reading (${unit})`} disabled={disabled} value={value} inputMode="decimal"
      error={value && !valid ? 'Enter a decimal with up to five places. Gravity must be positive.' : undefined}
      onChange={e => setValue(e.target.value)} />
    <Button disabled={disabled || !vessel || !purpose.trim() || !valid}
      onClick={() => vessel && record({ action: 'reading', vessel, unit, purpose: purpose.trim(), value }, () => setValue(''))}>
      Log manual reading</Button>
    <h2>Brew notes</h2>
    <TextAreaField label="New note" disabled={disabled} value={note} maxLength={1000} onChange={e => setNote(e.target.value)} />
    <Button disabled={disabled || !note.trim()} onClick={() => record({ action: 'note', note: note.trim() }, () => setNote(''))}>
      Save note</Button>
  </Card>;
}
