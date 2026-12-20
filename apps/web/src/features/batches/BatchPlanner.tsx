import { useEffect, useState } from 'react';
import { Button, Card, TextAreaField, TextField } from '@brewery/ui';
import { SubstitutionEditor, SavedSubstitutions } from './SubstitutionEditor';
import { EquipmentProfilePicker } from './EquipmentProfilePicker';
import { PlanningChecklist, labels } from './PlanningChecklist';
import { loadIngredients, newCreationId, type RecipeIngredient, type RecipeOverview } from '@brewery/communications/recipes';
import {
  recentBatchPlans, saveBatchPlan, validReplacementQuantity, type BatchPlan, type BatchSubstitution, type ReviewItem,
} from '@brewery/communications/batches';

export function BatchPlanner({ recipe, onClose }: { recipe: RecipeOverview; onClose: () => void }) {
  const [plans, setPlans] = useState<BatchPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [key, setKey] = useState(newCreationId);
  const [name, setName] = useState('');
  const [equipment, setEquipment] = useState('');
  const [day, setDay] = useState('');
  const [volume, setVolume] = useState('');
  const [profile, setProfile] = useState('');
  const [review, setReview] = useState<ReviewItem[]>([]);

  const [ingredients, setIngredients] = useState<RecipeIngredient[]>([]);
  const [changes, setChanges] = useState<BatchSubstitution[]>([]);
  const invalidChanges = changes.some(row => !row.name.trim() || !validReplacementQuantity(row.quantity));

  function changeEquipment(value: string) {
    setEquipment(value);
    setReview(items => items.filter(item => item !== 'equipment'));
  }

  useEffect(() => {
    const read = new AbortController();
    setLoading(true);
    setFailure('');
    Promise.all([recentBatchPlans(recipe.version_id, read.signal), loadIngredients(recipe.version_id, read.signal)])
      .then(([rows, source]) => {
        const ids = new Set(source.ingredients.map(row => row.id));
        if (source.edit_revision !== recipe.edit_revision || !source.ingredients.length ||
            source.ingredients.some(row => !row.name || !row.quantity || !row.unit) ||
            changes.some(change => !ids.has(change.ingredient_id)) ||
            rows.some(plan => plan.substitutions.some(change => !ids.has(change.ingredient_id)))) {
          throw new Error('Recipe ingredients do not match the batch plans.');
        }
        if (read.signal.aborted) return;
        setIngredients(source.ingredients);
        setPlans(rows);
        if (rows.some(row => row.creation_id === key)) {
          setNotice('Found the saved batch plan. Brewing has not started.');
          setChanges([]);
          setReview([]);
          setName('');
          setKey(newCreationId());
        }
    }).catch(() => {
      if (!read.signal.aborted) setFailure('Could not verify ingredients and saved plans. Check before saving another batch.');
    }).finally(() => { if (!read.signal.aborted) setLoading(false); });
    return () => read.abort();
  }, [recipe.version_id, recipe.edit_revision, attempt]);

  async function save() {
    if (saving || loading || invalidChanges || failure || !name.trim() || !equipment.trim()) return;
    setSaving(true);
    setNotice('');
    try {
      const plan = await saveBatchPlan(recipe.version_id, {
        substitutions: changes.map(row => ({ ...row, name: row.name.trim(), notes: row.notes.trim() })),
        profile_name: profile.trim() || null, review, creation_id: key, name: name.trim(), equipment: equipment.trim(), planned_date: day,
        volume_ml: Math.round(Number(volume) * 1000),
      }, new AbortController().signal);
      setPlans(rows => [plan, ...rows.filter(row => row.creation_id !== key)].slice(0, 50));
      setKey(newCreationId());
      setChanges([]);
      setReview([]);
      setName('');
      setNotice('Batch plan saved. Brewing has not started.');
    } catch {
      setFailure('Save unconfirmed. Refresh plans before retrying.');
    } finally { setSaving(false); }
  }

  return <section className="editor-form" aria-label="Manual batch setup">
    <h3>Plan a batch</h3>
    <p>{recipe.name} · Version {recipe.version_number} · Manual measurements</p>
    <p>Review the recipe below. Saved plans keep this version and equipment record permanently.</p>
    {loading && <p role="status">Loading batch plans…</p>}
    {failure && <><p role="alert">{failure}</p><Button onClick={() => setAttempt(value => value + 1)}>Refresh plans</Button></>}
    {notice && <p role="status">{notice}</p>}
    <form className="editor-form" onSubmit={event => { event.preventDefault(); void save(); }}>
      <TextField label="Batch name" required maxLength={120} disabled={saving} value={name} onChange={e => setName(e.target.value)} />
      <TextField label="Planned brew date" type="date" min="0001-01-01" max="9999-12-31" required disabled={saving} value={day} onChange={e => setDay(e.target.value)} />
      <TextField label="Planned volume (L)" type="number" min="0.001" max="2147483.647" step="0.001" required disabled={saving} value={volume} onChange={e => {
        setVolume(e.target.value);
        setReview(items => items.filter(item => item !== 'volume'));
      }} />
      <h4>Equipment</h4>
      <EquipmentProfilePicker key={key} disabled={saving} apply={choice => {
        setProfile(choice.profile_name);
        changeEquipment(choice.equipment);
      }} />
      <TextField label="Profile name" hint="Optional. Name these settings to reuse them when you save the plan."
        maxLength={80} disabled={saving} value={profile} onChange={e => setProfile(e.target.value)} />
      <TextAreaField label="Equipment and settings" required maxLength={1000} disabled={saving} value={equipment} onChange={e => changeEquipment(e.target.value)} />
      <SubstitutionEditor ingredients={ingredients} changes={changes} disabled={saving || loading || !!failure}
        onChange={next => {
          setChanges(next);
          setReview(items => items.filter(item => item !== 'ingredients'));
        }} />
      <PlanningChecklist review={review} onChange={setReview} disabled={saving} unavailable={{
        ingredients: invalidChanges || loading || !!failure,
        equipment: !equipment.trim(),
        volume: !(Number(volume) > 0),
      }} />
      <div className="editor-actions">
        <Button type="submit" busy={saving} disabled={loading || invalidChanges || !!failure || !name.trim() || !equipment.trim() || !day || !volume}>Save batch plan</Button>
        <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>{name || changes.length ? 'Discard and close' : 'Close batch planner'}</Button>
      </div>
    </form>
    <h3>Recent plans for version {recipe.version_number}</h3>
    {!loading && !failure && !plans.length && <p>No saved plans for this version.</p>}
    {plans.map(plan => <Card className="content-card" key={plan.creation_id}>
      <h4>{plan.name}</h4><p>{plan.planned_date} · {plan.volume_ml / 1000} L</p><p>{plan.profile_name && <strong>{plan.profile_name} · </strong>}{plan.equipment}</p>
      <SavedSubstitutions ingredients={ingredients} changes={plan.substitutions} />
      <p>Reviewed at planning time · {plan.review.length ? plan.review.map(item => labels[item]).join(', ') : 'No checks recorded'}</p>
    </Card>)}
  </section>;
}
