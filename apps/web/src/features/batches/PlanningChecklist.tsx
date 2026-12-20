import { Button } from '@brewery/ui';
import { reviewItems, type ReviewItem } from '@brewery/communications/batches';

export const labels: Record<ReviewItem, string> = {
  recipe: 'Recipe steps', ingredients: 'Ingredients', equipment: 'Equipment settings', volume: 'Planned volume',
};

type Props = {
  review: ReviewItem[];
  disabled: boolean;
  unavailable: Partial<Record<ReviewItem, boolean>>;
  onChange: (items: ReviewItem[]) => void;
};

export function PlanningChecklist({ review, disabled, unavailable, onChange }: Props) {
  return <>
    <h4>Planning checklist</h4>
    <p role="status">{review.length} of {reviewItems.length} reviewed. You can save a partial review.</p>
    <div className="editor-actions" role="group" aria-label="Planning checklist">
      {reviewItems.map(item => {
        const checked = review.includes(item);
        return <Button key={item} variant={checked ? 'primary' : 'secondary'} aria-pressed={checked}
          disabled={disabled || unavailable[item]}
          onClick={() => onChange(checked ? review.filter(value => value !== item) : [...review, item])}>
          {labels[item]}{checked ? ' · Reviewed' : ''}
        </Button>;
      })}
    </div>
  </>;
}
