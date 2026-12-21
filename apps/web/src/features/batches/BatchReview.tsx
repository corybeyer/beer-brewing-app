import { BrewDashboard } from './BrewDashboard';
import { useEffect, useState } from 'react';
import { Button, Card, PageHeading } from '@brewery/ui';
import { loadSteps, type RecipeOverview, type StepList } from '@brewery/communications/recipes';
import { checkBatchPlan, confirmBatch, type BatchRecord, type BatchAction } from '@brewery/communications/batches';
import { SavedPreparation } from './SavedPreparation';
import { SavedSubstitutions } from './SubstitutionEditor';
import { labels } from './PlanningChecklist';

interface Props {
  row: BatchRecord; recipe: RecipeOverview; onCopy: () => void; onClose: () => void;
  onConfirmed: (action: BatchAction) => void;
}

export function BatchReview({ row, recipe, onCopy, onClose, onConfirmed }: Props) {
  const { plan, started_at, completed_at } = row;
  const [review, setReview] = useState<{ source: StepList; blockers: string[] }>();
  const [failed, setFailed] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const action = started_at ? 'complete' : 'start';

  useEffect(() => {
    const read = new AbortController();
    const { version_id, ...setup } = plan;
    Promise.all([loadSteps(version_id, read.signal),
      started_at ? Promise.resolve([]) : checkBatchPlan(version_id, setup, read.signal)])
      .then(([source, blockers]) => {
        if (source.edit_revision !== recipe.edit_revision) throw new Error();
        if (!read.signal.aborted) setReview({ source, blockers });
      }).catch(() => { if (!read.signal.aborted) setFailed('Could not verify this plan. Reopen the batch to retry.'); });
    document.getElementById('page-title')?.focus();
    return () => read.abort();
  }, [plan, recipe, started_at]);

  async function confirm() {
    setBusy(true);
    try {
      await confirmBatch(plan.creation_id, action, new AbortController().signal);
      onConfirmed(action);
    } catch {
      setFailed('Could not verify this change. Return to the batch list to check its current status.');
      setBusy(false);
    }
  }

  return <>
    <PageHeading title={plan.name} eyebrow={completed_at ? 'Completed' : started_at ? 'Active' : 'Planned'}
      description={recipe.name + ' · Version ' + recipe.version_number + ' · ' + plan.volume_ml / 1000 + ' L'}
      action={<Button variant="secondary" disabled={busy || recording} onClick={onClose}>Back to batches</Button>} />
    {failed && <p role="alert">{failed}</p>}
    {!review && !failed && <p role="status">Checking the saved plan…</p>}
    {review && <section className="editor-form" aria-label="Saved batch">
      {started_at && <BrewDashboard row={row} source={review.source} disabled={busy || confirming} onBusy={setRecording} />}
      <Card className="content-card"><h2>{started_at ? 'Brew day' : 'Pre-brew readiness'}</h2>
        <p>Planned for {plan.planned_date}</p>
        {started_at && <p>Started {new Date(started_at).toLocaleString()}</p>}
        {completed_at && <p>Completed {new Date(completed_at).toLocaleString()}</p>}
        {!started_at && (review.blockers.length ? <><p>Copy this plan to address the following items.</p>
          <ul>{review.blockers.map((note, index) => <li key={index}>{note}</li>)}</ul></> : <p>Preparation checks passed.</p>)}
        {!completed_at && !failed && (confirming ? <>
          <p>{started_at ? 'Finish this brew day? This closes the session permanently. Unfinished steps and unconfirmed actions will stay incomplete.' : 'Start this brew day now? This records the start time only. You control every physical step.'}</p>
          <div className="editor-actions"><Button busy={busy} disabled={busy || recording} onClick={() => void confirm()}>
            {started_at ? 'Confirm completion' : 'Confirm start'}</Button>
            <Button disabled={busy || recording} variant="secondary" onClick={() => setConfirming(false)}>Cancel</Button></div>
        </> : <Button disabled={recording || !!review.blockers.length} onClick={() => setConfirming(true)}>
          {started_at ? 'Complete Brew Day' : 'Start Brew Day'}</Button>)}
      </Card>
      {!started_at &&
      <Card className="content-card"><h2>Recipe steps</h2>
        <ol>{review.source.steps.map(step => <li key={step.id}><strong>{step.title}</strong> {step.instructions}</li>)}</ol>
      </Card>}
      <Card className="content-card"><h2>Saved preparation</h2>
        <p>{plan.profile_name && plan.profile_name + ' · '}{plan.equipment}</p>
        <p>Reviewed at planning time · {plan.review.map(key => labels[key]).join(', ') || 'No checks recorded'}</p>
        <SavedPreparation plan={plan} source={review.source} />
        <SavedSubstitutions ingredients={review.source.ingredients} changes={plan.substitutions} />
        <Button variant="secondary" disabled={busy || recording} onClick={onCopy}>Copy to a new batch</Button>
      </Card>
    </section>}
  </>;
}
