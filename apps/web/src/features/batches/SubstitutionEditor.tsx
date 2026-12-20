import { Button, Card, SelectField, TextAreaField, TextField } from '@brewery/ui';
import { validReplacementQuantity, type BatchSubstitution } from '@brewery/communications/batches';
import { type RecipeIngredient } from '@brewery/communications/recipes';

type Ingredients = { ingredients: RecipeIngredient[]; changes: BatchSubstitution[] };

function describe(row: RecipeIngredient) {
  return `${row.name} · ${row.quantity} ${row.unit}`;
}

export function SubstitutionEditor({ ingredients, changes, disabled, onChange }: Ingredients & {
  disabled: boolean; onChange: (rows: BatchSubstitution[]) => void;
}) {
  const remaining = ingredients.filter(row => !changes.some(change => change.ingredient_id === row.id));
  return <>
    <h4>Ingredient substitutions</h4>
    <p>Optional. Replacements apply only to this batch. Review step portions separately if the amount changes.</p>
    <SelectField label="Ingredient to replace" disabled={disabled || !remaining.length || changes.length >= 100}
      value="" onChange={event => {
        const source = remaining.find(row => row.id === event.target.value);
        if (source) onChange([...changes, { ingredient_id: source.id, name: '', quantity: source.quantity ?? '', notes: '' }]);
      }}>
      <option value="">Choose an ingredient to replace</option>
      {remaining.map(row => <option key={row.id} value={row.id}>{describe(row)}</option>)}
    </SelectField>
    {changes.map((row, index) => {
      const source = ingredients.find(item => item.id === row.ingredient_id)!;
      function update(fields: Partial<BatchSubstitution>) {
        onChange(changes.map((old, position) => position === index ? { ...old, ...fields } : old));
      }
      return <Card key={row.ingredient_id} className="content-card" aria-label={`Replace ${source.name}`}>
        <h4>Recipe · {describe(source)}</h4>
        <TextField label="Replacement name" maxLength={200} required disabled={disabled} value={row.name}
          onChange={event => update({ name: event.target.value })} />
        <TextField label={`Replacement quantity (${source.unit})`} inputMode="decimal" required disabled={disabled}
          value={row.quantity} onChange={event => update({ quantity: event.target.value })}
          error={validReplacementQuantity(row.quantity) ? undefined : 'Enter a positive amount with up to 12 digits before and after the decimal point.'} />
        <TextAreaField label="Substitution notes" maxLength={500} disabled={disabled} value={row.notes}
          onChange={event => update({ notes: event.target.value })} />
        <Button variant="secondary" disabled={disabled} onClick={() => onChange(changes.filter(item => item !== row))}>
          Remove substitution
        </Button>
      </Card>;
    })}
  </>;
}

export function SavedSubstitutions({ ingredients, changes }: Ingredients) {
  return changes.map(row => {
    const source = ingredients.find(item => item.id === row.ingredient_id)!;
    return <div key={row.ingredient_id}>
      <p>Recipe · {describe(source)}</p>
      <p>Planned replacement · {row.name} · {row.quantity} {source.unit}</p>
      {row.notes && <p>{row.notes}</p>}
    </div>;
  });
}
