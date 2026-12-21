import { useEffect, useState } from 'react';
import { Button, Card, TextAreaField, TextField } from '@brewery/ui';
import { SubstitutionEditor, SavedSubstitutions } from './SubstitutionEditor';
import { EquipmentProfilePicker } from './EquipmentProfilePicker';
import { PlanningChecklist, labels } from './PlanningChecklist';
import { BatchPortions, allocations } from './BatchPortions';
import { EquipmentLayout } from './EquipmentLayout';
import { SavedPreparation } from './SavedPreparation';
import { loadSteps, newCreationId, RecipeRequestError, type StepList, type RecipeOverview } from '@brewery/communications/recipes';
import {
  checkBatchPlan, validLayout, type BatchSetup, type Preparation, type Layout,
  recentBatchPlans, saveBatchPlan, validReplacementQuantity, type BatchPlan, type BatchSubstitution, type ReviewItem,
} from '@brewery/communications/batches';

const emptyLayout: Layout = { vessels: [], connections: [] };
function originalPortions(source: StepList) {
  return source.additions.map(({ ingredient_id, step_id, quantity }) => ({ ingredient_id, step_id, quantity: quantity ?? '' }));
}

export function BatchPlanner({ recipe, onClose, initialPlan, onSaved }: {
  recipe: RecipeOverview; onClose: () => void; initialPlan?: BatchPlan; onSaved?: () => void;
}) {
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

  const [source, setSource] = useState<StepList | null>(null);
  const ingredients = source?.ingredients ?? [];
  const [preparation, setPreparation] = useState<Preparation>({ layout: emptyLayout, portions: [], transfers: [] });
  const [layoutKey, setLayoutKey] = useState(0);
  const [checking, setChecking] = useState(false);
  const [assessment, setAssessment] = useState<{ input: string; blockers: string[] } | null>(null);
  const [validation, setValidation] = useState('');
  const [changes, setChanges] = useState<BatchSubstitution[]>([]);
  const invalidChanges = changes.some(row => !row.name.trim() || !validReplacementQuantity(row.quantity));

  const items = allocations(ingredients, changes, preparation.portions);
  const layout = { ...preparation.layout, vessels: preparation.layout.vessels.map(v => ({ ...v, name: v.name.trim() })) };
  const invalidLayout = !validLayout(layout) || preparation.transfers.some(t => t.volume_ml < 1);
  const invalidPortions = items.some(item => item.over || !item.valid);
  const blocked = loading || invalidChanges || invalidLayout || invalidPortions || !!failure ||
    !name.trim() || !equipment.trim() || !day || !volume;
  const setup: BatchSetup = {
    substitutions: changes.map(row => ({ ...row, name: row.name.trim(), notes: row.notes.trim() })),
    profile_name: profile.trim() || null, review, creation_id: key, name: name.trim(), equipment: equipment.trim(),
    planned_date: day, volume_ml: Math.round(Number(volume) * 1000), preparation: { ...preparation, layout },
  };
  const fingerprint = JSON.stringify(setup);
  const blockers = assessment?.input === fingerprint ? assessment.blockers : null;

  function nextPlan(recipeSteps: StepList) {
    setPreparation(current => ({ ...current, portions: originalPortions(recipeSteps), transfers: [] }));
    setChanges([]);
    setReview([]);
    setName('');
    setKey(newCreationId());
    setAssessment(null);
  }

  function copyPlan(plan: BatchPlan, sourceSteps = source) {
    if (!sourceSteps) return;
    setName(plan.name);
    setVolume(String(plan.volume_ml / 1000));
    setDay(plan.planned_date);
    setProfile(plan.profile_name ?? '');
    setEquipment(plan.equipment);
    setChanges(plan.substitutions);
    setPreparation(plan.preparation ?? { layout: emptyLayout, transfers: [], portions: originalPortions(sourceSteps) });
    setLayoutKey(old => old + 1);
    setKey(newCreationId());
    setReview([]);
    setValidation('');
    setNotice('Editing a new plan. The saved batch stays unchanged.');
    document.getElementById('batch-name')?.focus();
  }

  function changeEquipment(value: string) {
    setEquipment(value);
    setReview(items => items.filter(item => item !== 'equipment'));
  }

  useEffect(() => {
    const read = new AbortController();
    const firstLoad = source === null;
    setLoading(true);
    setFailure('');
    Promise.all([recentBatchPlans(recipe.version_id, read.signal), loadSteps(recipe.version_id, read.signal)])
      .then(([rows, source]) => {
        const ids = new Set(source.ingredients.map(row => row.id));
        const stepIds = new Set(source.steps.map(step => step.id));
        if (rows.some(plan => plan.preparation && (
              plan.preparation.transfers.some(row => !stepIds.has(row.step_id)) ||
              plan.preparation.portions.some(row => !stepIds.has(row.step_id) || !ids.has(row.ingredient_id)))) ||
            source.edit_revision !== recipe.edit_revision || !source.ingredients.length ||
            source.ingredients.some(row => !row.name || !row.quantity || !row.unit) ||
            changes.some(change => !ids.has(change.ingredient_id)) ||
            rows.some(plan => plan.substitutions.some(change => !ids.has(change.ingredient_id)))) {
          throw new Error('Recipe ingredients do not match the batch plans.');
        }
        if (read.signal.aborted) return;
        if (!source.steps.length) throw new Error('Missing recipe steps.');
        setSource(source);
        if (firstLoad && initialPlan) copyPlan(initialPlan, source);
        else if (firstLoad) setPreparation(current => ({ ...current, portions: originalPortions(source) }));
        setPlans(rows);
        if (rows.some(row => row.creation_id === key)) {
          setNotice('Found the saved batch plan. Brewing has not started.');
          nextPlan(source);
          onSaved?.();
        }
    }).catch(() => {
      if (!read.signal.aborted) setFailure('Could not verify ingredients and saved plans. Check before saving another batch.');
    }).finally(() => { if (!read.signal.aborted) setLoading(false); });
    return () => read.abort();
  }, [recipe.version_id, recipe.edit_revision, attempt]);

  async function submit(checkOnly: boolean) {
    if (saving || blocked || !source) return;
    setSaving(true);
    setChecking(checkOnly);
    setValidation('');
    setNotice('');
    setAssessment(null);
    try {
      const signal = new AbortController().signal;
      if (checkOnly) {
        setAssessment({ input: fingerprint, blockers: await checkBatchPlan(recipe.version_id, setup, signal) });
      } else {
        const plan = await saveBatchPlan(recipe.version_id, setup, signal);
        setPlans(rows => [plan, ...rows.filter(row => row.creation_id !== key)].slice(0, 50));
        nextPlan(source);
        onSaved?.();
        setNotice('Batch plan saved. Brewing has not started.');
      }
    } catch (error) {
      if (error instanceof RecipeRequestError && error.code === 'validation_error') {
        setValidation(error.issues.map(issue => issue.message).join(' ') || error.message);
      } else if (checkOnly) {
        setValidation('Readiness is unavailable. Check the plan again.');
      } else {
        setFailure('Save unconfirmed. Refresh plans before retrying.');
      }
    } finally {
      setSaving(false);
      setChecking(false);
    }
  }

  return <section className="editor-form" aria-label="Manual batch setup">
    <h3>Plan a batch</h3>
    <p>{recipe.name} · Version {recipe.version_number} · Batch preparation</p>
    <p>Review the recipe below. Saved plans keep this version and equipment record permanently.</p>
    {loading && <p role="status">Loading batch plans…</p>}
    {failure && <><p role="alert">{failure}</p><Button onClick={() => setAttempt(value => value + 1)}>Refresh plans</Button></>}
    {notice && <p role="status">{notice}</p>}
    <form className="editor-form" onSubmit={event => { event.preventDefault(); void submit(false); }}>
      <TextField id="batch-name" label="Batch name" required maxLength={120} disabled={saving} value={name} onChange={e => setName(e.target.value)} />
      <TextField label="Planned brew date" type="date" min="0001-01-01" max="9999-12-31" required disabled={saving} value={day} onChange={e => setDay(e.target.value)} />
      <TextField label="Planned volume (L)" type="number" min="0.001" max="2147483.647" step="0.001" required disabled={saving} value={volume} onChange={e => {
        setVolume(e.target.value);
        setReview(items => items.filter(item => item !== 'volume'));
      }} />
      <h4>Equipment</h4>
      <EquipmentProfilePicker key={key} disabled={saving} apply={choice => {
        setProfile(choice.profile_name);
        setLayoutKey(old => old + 1);
        setPreparation({ ...preparation, layout: choice.layout ?? emptyLayout, transfers: [] });
        setReview(items => items.filter(item => item !== 'recipe'));
        changeEquipment(choice.equipment);
      }} />
      <TextField label="Profile name" hint="Optional. Name these settings to reuse them when you save the plan."
        maxLength={80} disabled={saving} value={profile} onChange={e => setProfile(e.target.value)} />
      <TextAreaField label="Equipment and settings" required maxLength={1000} disabled={saving} value={equipment} onChange={e => changeEquipment(e.target.value)} />
      <EquipmentLayout key={layoutKey} disabled={saving || loading} value={preparation} steps={source?.steps ?? []}
        onChange={(layout, transfers) => {
          setPreparation({ ...preparation, layout, transfers });
          setReview(items => items.filter(item => item !== 'equipment' && item !== 'recipe'));
        }} />
      <SubstitutionEditor ingredients={ingredients} changes={changes} disabled={saving || loading || !!failure}
        onChange={next => {
          setChanges(next);
          setReview(items => items.filter(item => item !== 'ingredients'));
        }} />
      <BatchPortions items={items} steps={source?.steps ?? []} portions={preparation.portions}
        disabled={saving || loading || !!failure} onChange={portions => {
          setPreparation({ ...preparation, portions });
          setReview(items => items.filter(item => item !== 'ingredients' && item !== 'recipe'));
        }} />
      <PlanningChecklist review={review} onChange={setReview} disabled={saving} unavailable={{
        ingredients: invalidPortions || invalidChanges || loading || !!failure,
        equipment: invalidLayout || !equipment.trim(),
        volume: !(Number(volume) > 0),
      }} />
      <h4>Pre-brew readiness</h4>
      <p>Partial plans can be saved. Checking readiness does not start a session or confirm a transfer.</p>
      {invalidLayout && <p role="alert">Enter vessel names, positive capacities and transfer amounts.</p>}
      {validation && <p role="alert">{validation}</p>}
      {blockers && <div role="status">{blockers.length ? <>
        <strong>Preparation incomplete</strong>
        <ul>{blockers.map((message, index) => <li key={index}>{message}</li>)}</ul>
      </> : <strong>Preparation checks passed. Brewing has not started.</strong>}</div>}
      <div className="editor-actions">
        <Button variant="secondary" busy={checking} disabled={blocked || saving}
          onClick={event => { if (event.currentTarget.form?.reportValidity()) void submit(true); }}>Check readiness</Button>
        <Button type="submit" busy={saving && !checking} disabled={blocked || saving}>Save batch plan</Button>
        <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>{name || changes.length ? 'Discard and close' : 'Close batch planner'}</Button>
      </div>
    </form>
    <h3>Recent plans for version {recipe.version_number}</h3>
    {!loading && !failure && !plans.length && <p>No saved plans for this version.</p>}
    {plans.map(plan => <Card className="content-card" key={plan.creation_id}>
      <h4>{plan.name}</h4><p>{plan.planned_date} · {plan.volume_ml / 1000} L</p><p>{plan.profile_name && <strong>{plan.profile_name} · </strong>}{plan.equipment}</p>
      {source && <SavedPreparation plan={plan} source={source} />}
      <SavedSubstitutions ingredients={ingredients} changes={plan.substitutions} />
      <p>Reviewed at planning time · {plan.review.length ? plan.review.map(item => labels[item]).join(', ') : 'No checks recorded'}</p>
      <Button variant="secondary" disabled={saving || loading || !!failure || !!name || !!changes.length}
        onClick={() => copyPlan(plan)}>Copy {plan.name} into a new plan</Button>
    </Card>)}
  </section>;
}
