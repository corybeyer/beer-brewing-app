import { Button, Card, SelectField, TextField } from '@brewery/ui';
import { validReplacementQuantity, type BatchSubstitution, type Portion } from '@brewery/communications/batches';
import type { RecipeIngredient, RecipeStep } from '@brewery/communications/recipes';

// Plain decimal text stays exact at the API's twelve-place precision.
const scale = 10n ** 12n;
function units(text: string) {
  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole) * scale + BigInt(fraction.padEnd(12, '0'));
}
function display(value: bigint) {
  const fraction = (value % scale).toString().padStart(12, '0').replace(/0+$/, '');
  return String(value / scale) + (fraction ? '.' + fraction : '');
}

export function allocations(ingredients: RecipeIngredient[], changes: BatchSubstitution[], portions: Portion[]) {
  return ingredients.map(source => {
    const replacement = changes.find(change => change.ingredient_id === source.id);
    const total = replacement?.quantity ?? source.quantity ?? '';
    const rows = portions.filter(row => row.ingredient_id === source.id);
    const valid = validReplacementQuantity(total) && rows.every(row => validReplacementQuantity(row.quantity));
    const scheduled = valid ? rows.reduce((sum, row) => sum + units(row.quantity), 0n) : 0n;
    const balance = valid ? units(total) - scheduled : 0n;
    return { source, rows, total, name: replacement?.name || source.name, valid, over: balance < 0n,
      scheduled: display(scheduled), remaining: display(balance < 0n ? -balance : balance) };
  });
}

export function BatchPortions({ items, steps, portions, disabled, onChange }: {
  items: ReturnType<typeof allocations>; steps: RecipeStep[]; portions: Portion[]; disabled: boolean;
  onChange: (rows: Portion[]) => void;
}) {
  return <>
    <h4>Step portions for this batch</h4>
    <p>Start with the published portions. Split an amount across steps or move a portion without changing the recipe.</p>
    {items.map(({ source, name, total, rows, valid, scheduled, over, remaining }) => {
      const update = (row: Portion, patch: Partial<Portion>) =>
        onChange(portions.map(old => row === old ? { ...row, ...patch } : old));
      return <Card className="content-card editor-form" key={source.id}>
        <h4>{name} · {total} {source.unit}</h4>
        {valid ? <p role={over ? 'alert' : 'status'}>{scheduled} {source.unit} scheduled · {remaining} {source.unit} {over ? 'over total' : 'unallocated'}</p>
          : <p role="alert">Enter positive amounts with up to 12 digits before and after the decimal point.</p>}
        {rows.map((row, index) => {
          const label = `${name} portion ${index + 1}`;
          return <div className="editor-form" key={index}>
            <SelectField label={label + ' step'} value={row.step_id} disabled={disabled}
              onChange={event => update(row, { step_id: event.target.value })}>
              {steps.map(step => <option key={step.id} value={step.id}>{step.title}</option>)}
            </SelectField>
            <TextField label={label + ' (' + source.unit + ')'} required inputMode="decimal" value={row.quantity}
              disabled={disabled} onChange={event => update(row, { quantity: event.target.value })} />
            <Button variant="secondary" disabled={disabled}
              onClick={() => onChange(portions.filter(old => old !== row))}>Remove {label}</Button>
          </div>;
        })}
        <SelectField label={`Add ${name} to step`} value="" disabled={disabled || !steps.length || portions.length >= 500}
          onChange={event => onChange([...portions, { ingredient_id: source.id, step_id: event.target.value,
            quantity: valid && !over && remaining !== '0' ? remaining : '' }])}>
          <option value="">Add portion at step</option>
          {steps.map(step => <option key={step.id} value={step.id}>{step.title}</option>)}
        </SelectField>
      </Card>;
    })}
  </>;
}
