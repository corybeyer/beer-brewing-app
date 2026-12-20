import type { BatchPlan } from '@brewery/communications/batches';
import type { StepList } from '@brewery/communications/recipes';
import { LayoutSummary, routeName } from './EquipmentLayout';

export function SavedPreparation({ plan, source }: { plan: BatchPlan; source: StepList }) {
  const prep = plan.preparation;
  if (!prep) return <p>No batch-specific vessel or portion snapshot was recorded.</p>;
  const title = (id: string) => source.steps.find(step => step.id === id)?.title;
  return <>
    <LayoutSummary layout={prep.layout} />
    {prep.transfers.map((row, index) => <p key={index}>
      Planned transfer · {title(row.step_id)} · {routeName(row)} · {row.volume_ml / 1000} L
    </p>)}
    {prep.portions.map((row, index) => {
      const ingredient = source.ingredients.find(item => item.id === row.ingredient_id);
      const replacement = plan.substitutions.find(item => item.ingredient_id === row.ingredient_id);
      return <p key={index}>Planned addition · {title(row.step_id)} · {replacement?.name ?? ingredient?.name} · {row.quantity} {ingredient?.unit}</p>;
    })}
  </>;
}
