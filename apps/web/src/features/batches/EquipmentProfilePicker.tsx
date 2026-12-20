import { LayoutSummary } from './EquipmentLayout';
import { useEffect, useState } from 'react';
import { Button, Card, SelectField } from '@brewery/ui';
import { equipmentProfiles, type EquipmentProfile } from '@brewery/communications/batches';

export function EquipmentProfilePicker({ disabled, apply }: { disabled: boolean; apply: (profile: EquipmentProfile) => void }) {
  const [profiles, setProfiles] = useState<EquipmentProfile[]>([]);
  const [selected, setSelected] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');

  useEffect(() => {
    const controller = new AbortController();
    setState('loading');
    equipmentProfiles(controller.signal).then(rows => {
      if (!controller.signal.aborted) { setProfiles(rows); setState('ready'); }
    }).catch(() => { if (!controller.signal.aborted) setState('failed'); });
    return () => controller.abort();
  }, [attempt]);

  if (state === 'loading') return <p role="status">Loading equipment profiles…</p>;
  if (state === 'failed') return <div>
    <p role="alert">Profiles unavailable. You can still enter equipment manually.</p>
    <Button disabled={disabled} variant="secondary" onClick={() => setAttempt(value => value + 1)}>Retry profiles</Button>
  </div>;
  if (!profiles.length) return null;
  const choice = selected === '' ? undefined : profiles[Number(selected)];
  return <>
    <SelectField label="Saved equipment profiles" disabled={disabled} value={selected} onChange={e => setSelected(e.target.value)}>
      <option value="">Choose saved equipment</option>
      {profiles.map((profile, index) => <option key={index} value={index}>{profile.profile_name} · {profile.equipment.slice(0, 50)}</option>)}
    </SelectField>
    {choice && <Card className="content-card">
      <p>{choice.equipment}</p>
      {choice.layout && <LayoutSummary layout={choice.layout} />}
      <p>Applying this profile replaces vessels and connections and clears step transfers.</p>
      <Button disabled={disabled} variant="secondary" onClick={() => { apply(choice); setSelected(''); }}>Use these settings</Button>
    </Card>}
  </>;
}
