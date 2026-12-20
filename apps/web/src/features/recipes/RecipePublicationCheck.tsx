import { useEffect, useRef, useState } from 'react';
import { Button, Card } from '@brewery/ui';
import { checkPublication, RecipeRequestError,
  type PublicationCheck, type RecipeOverview } from '@brewery/communications/recipes';

type Props = {
  draft: RecipeOverview;
  unsaved: boolean;
  disabled: boolean;
  onReload: () => void;
  onPublish: () => void;
};

export function RecipePublicationCheck({ draft, unsaved, disabled, onReload, onPublish }: Props) {
  const controller = useRef<AbortController | null>(null);
  const focusTarget = useRef<string | null>(null);
  const [result, setResult] = useState<PublicationCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'conflict' | 'unavailable' | null>(null);
  const [confirm, setConfirm] = useState(false);

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (focusTarget.current) document.getElementById(focusTarget.current)?.focus();
    focusTarget.current = null;
  }, [confirm]);

  async function check() {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setBusy(true); setError(null); setResult(null); setConfirm(false);
    try {
      const report = await checkPublication(draft, request.signal);
      if (!request.signal.aborted) setResult(report);
    } catch (failure) {
      if (!request.signal.aborted) {
        const stale = failure instanceof RecipeRequestError && failure.code === 'conflict';
        setError(stale ? 'conflict' : 'unavailable');
      }
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return <Card className="content-card editor-form" aria-label="Recipe publication check" aria-busy={busy}>
    <h2>Publication check</h2>
    {unsaved && <p>Save your draft changes before checking.</p>}
    <Button variant="secondary" busy={busy} disabled={disabled || unsaved || busy || error === 'conflict'} onClick={() => void check()}>
      {busy ? 'Checking draft…' : 'Check draft for publication'}
    </Button>
    {!unsaved && !disabled && error === 'conflict' && <>
      <p role="alert">This draft changed elsewhere. Reload the draft before checking again.</p>
      <Button variant="secondary" onClick={onReload}>Reload saved draft</Button>
    </>}
    {!unsaved && !disabled && error === 'unavailable' && <p role="alert">The publication check could not be completed. Please retry.</p>}
    {!unsaved && !disabled && result && <>
      <p role="status">{result.checks_pass ? 'All draft checks passed.' : 'Complete these draft fields.'}</p>
      {!result.checks_pass && <ul>{result.issues.map((issue, index) =>
        <li key={`${issue.path}-${issue.code}-${index}`}>{issue.message}</li>)}</ul>}
      {result.checks_pass && (confirm ? <div className="editor-form">
        <p>Publish version {draft.version_number}? The saved version will become read-only.</p>
        <div className="editor-actions">
          <Button onClick={() => { setConfirm(false); setResult(null); onPublish(); }}>Confirm publication</Button>
          <Button id="cancel-recipe-publication" variant="secondary" onClick={() => {
            focusTarget.current = 'open-recipe-publication';
            setConfirm(false);
          }}>Cancel</Button>
        </div>
      </div> : <Button id="open-recipe-publication" onClick={() => {
        focusTarget.current = 'cancel-recipe-publication';
        setConfirm(true);
      }}>Publish version</Button>)}
    </>}
  </Card>;
}
