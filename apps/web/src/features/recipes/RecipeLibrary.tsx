import { BatchPlanner } from '../batches/BatchPlanner';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Badge, Button, Card, CardFooter, EmptyState, InlineNote, PageHeading,
  SearchField, SelectField, TextField, TextAreaField,
} from '@brewery/ui';
import { Icon } from '@brewery/design-system/icons';
import {
  createDraft, createRecipeRevision, listDrafts, loadDraft, newCreationId, publishRecipe, RecipeRequestError, saveOverview,
  type RecipeOverview,
} from '@brewery/communications/recipes';
import { IngredientEditor } from './IngredientEditor';
import { ConversionPicker } from '../conversions/ConversionPicker';
import { StepEditor } from './StepEditor';
import { RecipeDetailsEditor } from './RecipeDetailsEditor';
import { RecipePublicationCheck } from './RecipePublicationCheck';
import './RecipeLibrary.css';

type Selection = { kind: 'create' } | { kind: 'open'; id: string };
const pendingKey = 'brewery.pending-draft-creation.v1';
function storedKey(key = pendingKey): string | null {
  try { const value = sessionStorage.getItem(key); return value && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value) ? value : null; } catch { return null; }
}
function rememberKey(value: string | null, key = pendingKey) {
  try { if (value) sessionStorage.setItem(key, value); else sessionStorage.removeItem(key); } catch { /* Memory still retains the current request. */ }
}
function requestError(error: unknown): RecipeRequestError {
  return error instanceof RecipeRequestError ? error : new RecipeRequestError('unavailable', 'The recipe request could not be completed. Please retry.');
}

export function RecipeLibrary({ active = true }: { active?: boolean }) {
  const [items, setItems] = useState<RecipeOverview[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [listState, setListState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [listError, setListError] = useState('');
  const [searchText, setSearchText] = useState('');
  const activeSearch = useRef('');
  const [selected, setSelected] = useState<RecipeOverview | null>(null);
  const [name, setName] = useState(''); const [description, setDescription] = useState('');
  const [busy, setBusy] = useState<'create' | 'open' | 'save' | 'review' | 'publish' | 'revise' | null>(null);
  const [error, setError] = useState<RecipeRequestError | null>(null);
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<RecipeOverview | null>(null);
  const [pendingSelection, setPendingSelection] = useState<Selection | null>(null);
  const [ingredientsDirty, setIngredientsDirty] = useState(false);
  const [ingredientsBusy, setIngredientsBusy] = useState(false);
  const [conversionBusy, setConversionBusy] = useState(false);
  const [stepsDirty, setStepsDirty] = useState(false);
  const [stepsBusy, setStepsBusy] = useState(false);
  const [detailsDirty, setDetailsDirty] = useState(false);
  const [detailsBusy, setDetailsBusy] = useState(false);
  const [ingredientEpoch, setIngredientEpoch] = useState(0);
  const creationId = useRef<string | null>(storedKey());
  const listController = useRef<AbortController | null>(null);
  const actionController = useRef<AbortController | null>(null);
  const revisionKeys = useRef(new Map<string, string>());
  const focusRequested = useRef(false);
  const overviewDirty = selected !== null && (name !== (selected.name ?? '') || description !== (selected.description ?? ''));
  const planDirty = ingredientsDirty || stepsDirty || detailsDirty;
  const [planning, setPlanning] = useState(false);
  const planBusy = planning || ingredientsBusy || stepsBusy || detailsBusy;
  const dirty = overviewDirty || planDirty;
  const published = selected?.status === 'published';

  const refresh = useCallback(async (offset = 0) => {
    listController.current?.abort(); const controller = new AbortController(); listController.current = controller;
    setListState('loading'); setListError('');
    try {
      const page = await listDrafts(controller.signal, offset, activeSearch.current, true);
      if (!controller.signal.aborted) {
        setItems((old) => offset === 0 ? page.items : [...old, ...page.items.filter((item) => !old.some((existing) => existing.version_id === item.version_id))]);
        setNextOffset(page.next_offset); setListState('ready');
      }
    } catch (failure) {
      if (!controller.signal.aborted) { setListError(requestError(failure).message); setListState('error'); }
    }
  }, []);

  useEffect(() => { if (active) void refresh(); }, [active, refresh]);
  useEffect(() => () => { listController.current?.abort(); actionController.current?.abort(); }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => { if (pendingSelection) document.getElementById('keep-recipe-editing')?.focus(); }, [pendingSelection]);
  useEffect(() => {
    if (active && busy === null && selected && focusRequested.current) {
      focusRequested.current = false;
      document.getElementById(selected.status === 'published' ? 'recipe-overview-heading' : 'recipe-name')?.focus();
    }
  }, [active, busy, selected]);

  function show(draft: RecipeOverview) {
    focusRequested.current = true;
    setIngredientEpoch((epoch) => epoch + 1); setIngredientsDirty(false); setStepsDirty(false); setDetailsDirty(false);
    setSelected(draft); setName(draft.name ?? ''); setDescription(draft.description ?? '');
    setConflict(false); setLatest(null); setNotice('');
  }
  async function run(kind: NonNullable<typeof busy>, work: (signal: AbortSignal) => Promise<RecipeOverview>, apply: (value: RecipeOverview) => void) {
    actionController.current?.abort(); const controller = new AbortController(); actionController.current = controller;
    setBusy(kind); if (kind !== 'review') setError(null); setNotice('');
    try { const value = await work(controller.signal); if (!controller.signal.aborted) apply(value); }
    catch (failure) { if (!controller.signal.aborted) { const problem = requestError(failure); setError(problem); if (problem.code === 'conflict') setConflict(true); } }
    finally { if (!controller.signal.aborted) setBusy(null); }
  }
  function perform(selection: Selection) {
    setPendingSelection(null);
    if (selection.kind === 'open') {
      void run('open', (signal) => loadDraft(selection.id, signal), show);
    } else {
      const key = creationId.current ?? newCreationId(); creationId.current = key; rememberKey(key);
      void run('create', (signal) => createDraft(key, signal), (draft) => {
        listController.current?.abort(); setListState('ready'); setListError('');
        creationId.current = null; rememberKey(null);
        if (!activeSearch.current) setItems((old) => [draft, ...old.filter((item) => item.version_id !== draft.version_id)]);
        show(draft);
        setNotice(draft.status === 'published' ? 'Opened the published recipe.' : 'New draft created. Add a name and description when you are ready.');
        // A retried creation may already be in the loaded page. Reload pagination
        // from the server instead of assuming every response inserted another row.
        void refresh();
      });
    }
  }
  function choose(selection: Selection) {
    if (selection.kind === 'open' && selection.id === selected?.version_id) return;
    if (dirty) setPendingSelection(selection); else perform(selection);
  }
  function save() {
    if (!selected || published) return;
    void run('save', (signal) => saveOverview(selected, name, description, signal), (draft) => {
      listController.current?.abort(); setListState('ready'); setListError('');
      show(draft); setItems((old) => old.map((item) => item.version_id === draft.version_id ? draft : item)); setNotice('Draft overview saved.');
      if (activeSearch.current) void refresh();
    });
  }
  function publish() {
    if (!selected || published || dirty || conflict || busy || planBusy || conversionBusy) return;
    void run('publish', (signal) => publishRecipe(selected, signal), (value) => {
      show(value);
      setNotice('Recipe version published.');
      void refresh();
    });
  }
  function revise() {
    if (!selected || !published || busy || planBusy) return;
    const storageKey = `${pendingKey}.revision.${selected.version_id}`;
    const key = revisionKeys.current.get(storageKey) ?? storedKey(storageKey) ?? newCreationId();
    revisionKeys.current.set(storageKey, key);
    rememberKey(key, storageKey);
    void run('revise', (signal) => createRecipeRevision(selected, key, signal), (value) => {
      revisionKeys.current.delete(storageKey);
      rememberKey(null, storageKey);
      show(value);
      setNotice(value.status === 'draft'
        ? `Opened draft version ${value.version_number} based on published version ${selected.version_number}.`
        : `Opened published version ${value.version_number}.`);
      void refresh();
    });
  }
  function acceptLatest(keepValues: boolean) {
    if (!latest) return;
    if (keepValues) { focusRequested.current = true; setSelected(latest); setConflict(false); setLatest(null); setNotice('Latest version reviewed. Your values are still here; save when ready.'); }
    else { show(latest); setNotice('Latest saved values loaded.'); }
    setError(null);
  }
  const fieldError = (path: string) => error?.issues.find((issue) => issue.path === path)?.message;

  return <>
    <PageHeading headingId={active ? 'page-title' : 'recipe-page-title'} eyebrow="A little planning. A better brew." title="Recipe library"
      description="A home for your recipes, experiments, and next great batch."
      action={<Button busy={busy === 'create'} disabled={planBusy || conversionBusy || busy !== null || listState !== 'ready' && !creationId.current}
        onClick={() => choose({ kind: 'create' })}><Icon name="plus" />{busy === 'create' ? 'Creating draft…' : creationId.current ? 'Retry new draft' : 'New recipe'}</Button>} />

    {pendingSelection && <Card className="content-card" role="alert"><h2>Keep your unsaved changes?</h2>
      <p>Your current draft has changes that have not been saved.</p><div className="editor-actions">
        <Button id="keep-recipe-editing" onClick={() => { setPendingSelection(null); document.getElementById('recipe-name')?.focus(); }}>Keep editing</Button>
        <Button variant="secondary" onClick={() => perform(pendingSelection)}>Discard changes and continue</Button>
      </div></Card>}
    <p aria-live="polite">{notice}</p>
    {error && <Card className="content-card" role="alert"><h2>{conflict ? 'This draft changed elsewhere' : 'Recipe request needs attention'}</h2>
      <p>{error.message}</p>{conflict && <Button variant="secondary" busy={busy === 'review'} disabled={planBusy || conversionBusy || busy !== null}
        onClick={() => selected && void run('review', (signal) => loadDraft(selected.version_id, signal), (draft) => {
          setLatest(draft); setError(null); setNotice('Latest saved version loaded for review. Your values have not been changed.');
        })}>Review latest saved version</Button>}
    </Card>}

    <div className="library-layout">
      <Card clip aria-label="Saved recipes">
        <form className="form-toolbar" onSubmit={(event) => {
          event.preventDefault();
          activeSearch.current = searchText.trim();
          setItems([]); setNextOffset(null);
          void refresh();
        }}>
          <SearchField label="Search recipes" placeholder="Search by name…" maxLength={200}
            value={searchText} onChange={(event) => setSearchText(event.target.value)} />
          <Button type="submit" variant="secondary">Search</Button>
          <SelectField label="Filter by style" disabled aria-describedby="recipe-availability"><option>All styles</option></SelectField>
        </form>
        <div className="recipe-list" aria-busy={listState === 'loading'}>
          {listState === 'loading' && <p aria-live="polite">Loading recipes…</p>}
          {listError && <div role="alert"><p>{listError}</p>{items.length > 0 && <p>Showing the last loaded recipe list.</p>}
            <Button variant="secondary" onClick={() => void refresh()}>Retry loading drafts</Button></div>}
          {listState === 'ready' && items.length === 0 && (activeSearch.current ? <p role="status">No recipe names match “{activeSearch.current}”.</p> : <EmptyState badge="Room for something good"
            title="Every good batch starts with a recipe." description="Create a draft and start with a name and your notes." />)}
          {items.map((draft) => <Card className="content-card" key={draft.version_id}>
            <Badge>{draft.status === 'published' ? 'Published' : 'Draft'} · Version {draft.version_number}</Badge><h2>{draft.name ?? 'Untitled draft'}</h2>
            <Button variant="secondary" disabled={planBusy || conversionBusy || busy !== null} aria-label={`Open ${draft.name ?? 'untitled draft'}${draft.version_number > 1 ? `, version ${draft.version_number}` : ''}`}
              onClick={() => choose({ kind: 'open', id: draft.version_id })}>{draft.status === 'published' ? 'View version' : selected?.version_id === draft.version_id ? 'Editing this draft' : 'Open draft'}</Button>
          </Card>)}
          <div className="editor-actions"><Button variant="secondary" busy={listState === 'loading'} onClick={() => void refresh()}>Refresh drafts</Button>
            {nextOffset !== null && <Button variant="secondary" disabled={listState !== 'ready'} onClick={() => void refresh(nextOffset)}>Load more drafts</Button>}</div>
        </div>
        <CardFooter icon="lock">Your brewing records belong on your home network.</CardFooter>
      </Card>

      <aside className="recipe-editor" aria-label="Recipe overview editor">
        {selected ? <Card className="content-card"><Badge>{published ? 'Published' : 'Draft'} · Version {selected.version_number}</Badge><h2 id="recipe-overview-heading" tabIndex={published ? -1 : undefined}>Recipe overview</h2>
          <p className="muted">{published ? 'This published version is read-only.' : 'A name and a little context are enough to start. Incomplete drafts stay drafts.'}</p>
          {published && <Button variant="secondary" busy={busy === 'revise'} disabled={busy !== null || planBusy}
            onClick={revise}>{busy === 'revise' ? 'Creating revision…' : 'Create draft revision'}</Button>}
          {published && (planning ? <BatchPlanner recipe={selected} onClose={() => setPlanning(false)} /> :
            <Button disabled={busy !== null || planBusy} onClick={() => setPlanning(true)}>Plan a batch</Button>)}
          {latest && <Card className="content-card" aria-label="Latest saved overview" aria-live="polite"><h3>Latest saved version</h3>
            <p><strong>{latest.name ?? 'Untitled draft'}</strong></p><p>{latest.description ?? 'No description saved.'}</p>
            <div className="editor-actions">{latest.status === 'draft' && <Button disabled={planDirty || planBusy || conversionBusy || busy !== null} onClick={() => acceptLatest(true)}>Keep my values</Button>}
              <Button variant="secondary" disabled={planDirty || planBusy || conversionBusy || busy !== null} onClick={() => acceptLatest(false)}>Use saved values</Button></div></Card>}
          <form className="editor-form" onSubmit={(event) => { event.preventDefault(); if (!busy && !planBusy && !conversionBusy && overviewDirty && !planDirty && !conflict) save(); }}>
            <TextField id="recipe-name" label="Recipe name" hint="Optional · up to 200 characters" maxLength={200}
              value={name} disabled={published || busy !== null} error={fieldError('name')} onChange={(event) => setName(event.target.value)} />
            <TextAreaField label="Description" hint="Your idea, goals, or notes · up to 10,000 characters" maxLength={10000}
              value={description} disabled={published || busy !== null} error={fieldError('description')} onChange={(event) => setDescription(event.target.value)} />
            {!published && <><p className="muted small" aria-live="polite">{overviewDirty ? 'Unsaved changes' : 'Saved draft overview'}</p>
              <Button type="submit" busy={busy === 'save'} disabled={planBusy || conversionBusy || busy !== null || !overviewDirty || planDirty || conflict}>{busy === 'save' ? 'Saving…' : 'Save overview'}</Button></>}
            {planDirty && <p>Save or discard your ingredient, step, or recipe detail changes before saving the overview.</p>}
          </form>
        </Card> : <Card className="content-card"><h2>Start with the idea.</h2><p className="muted">Create a recipe or open a saved draft to give it a name and description.</p></Card>}
        {selected && <IngredientEditor key={`${selected.version_id}-${ingredientEpoch}-ingredients`} versionId={selected.version_id} editRevision={selected.edit_revision} readOnly={published} disabled={busy !== null || stepsDirty || detailsDirty || detailsBusy}
          onDirtyChange={setIngredientsDirty} onBusyChange={setIngredientsBusy} onSaved={(value) => {
            setSelected((current) => current && current.version_id === value.version_id && current.edit_revision === value.edit_revision - 1
              ? { ...current, edit_revision: value.edit_revision } : current);
          }} />}
        {selected && !published && <ConversionPicker key={selected.version_id} versionId={selected.version_id} revision={selected.edit_revision}
          disabled={busy !== null || planDirty || planBusy || conversionBusy || conflict || latest !== null} onBusyChange={setConversionBusy} onApplied={(revision) => {
            setSelected((current) => current && current.version_id === selected.version_id ? { ...current, edit_revision: revision } : current);
            setIngredientEpoch((epoch) => epoch + 1); setIngredientsDirty(false); setStepsDirty(false);
          }} onReviewLatest={() => selected && void run('review', (signal) => loadDraft(selected.version_id, signal), (draft) => {
            setLatest(draft); setConflict(true); setError(new RecipeRequestError('conflict', 'This draft changed during conversion. Review the latest saved recipe before creating a fresh preview.'));
          })} />}
        <p id="recipe-availability" className="muted small">Name, description, ingredients, ordered steps, source, tags, volume targets, and reviewed one-grain conversions are available. BJCP style search, gravity targets, and imports remain planned.</p>
        {selected && <RecipeDetailsEditor key={`${selected.version_id}-${ingredientEpoch}-details`} versionId={selected.version_id}
          editRevision={selected.edit_revision} readOnly={published} disabled={busy !== null || ingredientsBusy || ingredientsDirty || stepsBusy || stepsDirty || conversionBusy || conflict || latest !== null}
          onDirtyChange={setDetailsDirty} onBusyChange={setDetailsBusy} onSaved={(value) => {
            setSelected((current) => current && current.version_id === value.version_id && current.edit_revision === value.edit_revision - 1
              ? { ...current, edit_revision: value.edit_revision } : current);
          }} />}
        {selected && <StepEditor key={`${selected.version_id}-${ingredientEpoch}-steps`} versionId={selected.version_id} editRevision={selected.edit_revision} readOnly={published} disabled={busy !== null || ingredientsBusy || ingredientsDirty || detailsBusy || detailsDirty || conversionBusy || conflict || latest !== null}
          onDirtyChange={setStepsDirty} onBusyChange={setStepsBusy} onSaved={(value) => {
            setSelected((current) => current && current.version_id === value.version_id && current.edit_revision === value.edit_revision - 1
              ? { ...current, edit_revision: value.edit_revision } : current);
          }} />}
        {selected && !published && <RecipePublicationCheck key={`${selected.version_id}-${selected.edit_revision}`}
          draft={selected} unsaved={dirty} onPublish={publish} disabled={busy !== null || planBusy || conversionBusy || conflict || latest !== null}
          onReload={() => perform({ kind: 'open', id: selected.version_id })} />}
        <InlineNote icon="shield">Advice for your brew.<br /><strong>You’re always in control.</strong></InlineNote>
      </aside>
    </div>
  </>;
}
