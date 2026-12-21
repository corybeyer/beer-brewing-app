import './BatchLibrary.css';
import { useEffect, useState } from 'react';
import { Badge, Button, Card, PageHeading, SelectField } from '@brewery/ui';
import { listDrafts, type RecipeOverview } from '@brewery/communications/recipes';
import { batchHistory, batchStatus, type BatchPage, type BatchRecord, type BatchStatus } from '@brewery/communications/batches';
import { BatchPlanner } from './BatchPlanner';
import { BatchReview } from './BatchReview';

async function publishedRecipes(signal: AbortSignal) {
  let offset: number | null = 0;
  const recipes = new Map<string, RecipeOverview>();
  while (offset !== null) {
    const page = await listDrafts(signal, offset, '', true);
    for (const item of page.items) if (item.status === 'published') recipes.set(item.version_id, item);
    offset = page.next_offset;
  }
  return recipes;
}

const labels = { all: 'All batches', planned: 'Planned', active: 'Active', completed: 'Completed' };
const recipeLabel = (recipe: RecipeOverview) => recipe.name + ' · Version ' + recipe.version_number;

export function BatchLibrary({ brewDay }: { brewDay: boolean }) {
  const [status, setStatus] = useState<BatchStatus>(brewDay || history.state?.activeBatch ? 'active' : 'all');
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<{ recipes: Map<string, RecipeOverview>; page: BatchPage }>();
  const [error, setError] = useState(false);
  const [creating, setCreating] = useState(false);
  const [version, setVersion] = useState('');
  const [planning, setPlanning] = useState<RecipeOverview>();
  const [selected, setSelected] = useState<BatchRecord>();
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const read = new AbortController();
    setData(undefined);
    setError(false);
    Promise.all([publishedRecipes(read.signal), batchHistory(status, offset, read.signal)])
      .then(([recipes, page]) => {
        if (page.items.some(row => !recipes.has(row.plan.version_id))) throw new Error();
        if (read.signal.aborted) return;
        setData({ recipes, page });
        const active = history.state?.activeBatch;
        if (active && status === 'active') {
          const row = page.items.find(item => item.plan.creation_id === active);
          if (row) setSelected(row);
          else if (page.next_offset !== null) setOffset(page.next_offset);
          else {
            history.replaceState({ ...history.state, activeBatch: null }, '');
            setOffset(0);
            setNotice('That batch is no longer active. Check completed batches.');
          }
        }
      }).catch(() => { if (!read.signal.aborted) setError(true); });
    return () => read.abort();
  }, [status, offset, attempt]);

  function openRow(row: BatchRecord) {
    if (batchStatus(row) === 'active') history.replaceState({ ...history.state, activeBatch: row.plan.creation_id }, '');
    setSelected(row);
  }

  function reload(filter: BatchStatus, message = '', activeBatch: string | null = null) {
    history.replaceState({ ...history.state, activeBatch }, '');
    setNotice(message);
    setSelected(undefined);
    setCreating(false);
    setPlanning(undefined);
    setVersion('');
    setOffset(0);
    setStatus(filter);
    setAttempt(n => n + 1);
    document.getElementById('page-title')?.focus();
  }

  const title = brewDay ? 'Brew day' : 'Batches';
  if (planning) return <>
    <PageHeading title="Create Batch" eyebrow={title} description={recipeLabel(planning)} />
    <Card className="content-card"><BatchPlanner recipe={planning} initialPlan={selected?.plan}
      onClose={() => reload('all')} onSaved={() => reload('planned', 'Batch saved. Open it to review readiness and start brew day.')} /></Card>
  </>;
  if (selected && data) {
    const recipe = data.recipes.get(selected.plan.version_id)!;
    return <BatchReview row={selected} recipe={recipe} onCopy={() => setPlanning(recipe)}
      onClose={() => reload(status)} onConfirmed={action => reload(action === 'start' ? 'active' : 'completed',
        action === 'start' ? '' : 'Brew day completed.', action === 'start' ? selected.plan.creation_id : null)} />;
  }
  return <>
    <PageHeading eyebrow="Your brewery" title={title}
      description={brewDay ? 'Open an active batch or choose a planned batch to start.' : 'Prepare a batch, review your plan or return to a brew in progress.'}
      action={!creating && <Button disabled={!data?.recipes.size} onClick={() => setCreating(true)}>Create Batch</Button>} />
    {notice && <p role="status">{notice}</p>}
    {error ? <Card className="content-card"><p role="alert">Could not load batches and published recipes.</p>
      <Button onClick={() => reload(status)}>Retry batches</Button></Card> :
      !data ? <p role="status">Loading batches…</p> :
      !data.recipes.size ? <Card className="content-card">
        <h2>Publish a recipe to create your first batch</h2>
        <p>Open a draft in Recipes, save your ingredients and steps, then choose Check draft for publication. When the checks pass, select Publish version and confirm. You can plan several batches from one published recipe.</p>
        <a href="#/recipes" className="text-link">Open Recipes</a>
      </Card> : creating ? <Card className="content-card">
        <h2>Choose a published recipe</h2>
        <SelectField label="Recipe version" value={version} onChange={e => setVersion(e.target.value)}>
          <option value="">Select a recipe</option>
          {[...data.recipes.values()].map(recipe => <option key={recipe.version_id} value={recipe.version_id}>{recipeLabel(recipe)}</option>)}
        </SelectField>
        <div className="editor-actions">
          <Button disabled={!version} onClick={() => setPlanning(data.recipes.get(version))}>Plan a batch</Button>
          <Button variant="secondary" onClick={() => setCreating(false)}>Cancel</Button>
        </div>
      </Card> : <section className="editor-form" aria-label="Batch history">
        <div className="batch-filters" role="group" aria-label="Filter batches">{(Object.keys(labels) as BatchStatus[]).map(key =>
          <Button key={key} variant={status === key ? 'primary' : 'secondary'} aria-pressed={status === key}
            onClick={() => reload(key)}>{labels[key]}</Button>)}</div>
        {!data.page.items.length && <Card className="content-card"><h2>{status === 'all' ? 'No saved batches yet' : 'No ' + status + ' batches'}</h2>
          <p>{status === 'active' ? 'Open a planned batch and check its readiness to start brewing.' : 'Use Create Batch to prepare a new brew.'}</p></Card>}
        {data.page.items.map(row => <Card key={row.plan.creation_id} className="content-card">
          <Badge tone={row.started_at && !row.completed_at ? 'positive' : 'neutral'}>{labels[batchStatus(row)]}</Badge>
          <h2>{row.plan.name}</h2><p>{recipeLabel(data.recipes.get(row.plan.version_id)!)}</p>
          <p>Planned for {row.plan.planned_date} · {row.plan.volume_ml / 1000} L</p>
          <Button variant="secondary" onClick={() => openRow(row)}>Open {row.plan.name}</Button>
        </Card>)}
        <div className="editor-actions">
          {offset > 0 && <Button variant="secondary" onClick={() => setOffset(offset - 10)}>Newer batches</Button>}
          {data.page.next_offset !== null && <Button variant="secondary" onClick={() => setOffset(data.page.next_offset!)}>Older batches</Button>}
          <Button variant="secondary" onClick={() => reload(status)}>Refresh batches</Button>
        </div>
      </section>}
  </>;
}
