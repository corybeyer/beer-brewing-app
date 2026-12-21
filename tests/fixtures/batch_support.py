"""Synthetic all-grain setup with a split batch replacement."""
from decimal import Decimal
from uuid import uuid4

from brewery_domain.recipe_plan import Addition, Ingredient, RecipePlan, Step


def published_plan(version='v1'):
    return RecipePlan(version, (Ingredient('malt', version, Decimal('4'), 'kg', 'Pale malt', 'grain'),),
                      tuple(Step(name, version, title=name, instructions='Review ' + name)
                            for name in ('mash', 'boil', 'cool')),
                      (Addition(version, 'mash', 'malt', Decimal('4'), 'kg'),))


def setup():
    layout = {
        'vessels': [dict(role=role, name=role.title(), capacity_ml=25000, input_source='manual')
                    for role in ('mash', 'kettle', 'fermenter')],
        'connections': [dict(source='mash', target='kettle'), dict(source='kettle', target='fermenter')],
    }
    prep = {
        'layout': layout,
        'transfers': [dict(edge, step_id=step, volume_ml=19000)
                      for edge, step in zip(layout['connections'], ('boil', 'cool'), strict=True)],
        'portions': [dict(step_id='mash', ingredient_id='malt', quantity='2.999999999999'),
                     dict(step_id='boil', ingredient_id='malt', quantity='0.100000000001')],
    }
    return dict(creation_id=str(uuid4()), name='Sunday brew', profile_name='Garage', equipment='Insulated cooler',
                volume_ml=19000, planned_date='2027-01-03', review=['recipe', 'equipment', 'volume', 'ingredients'],
                substitutions=[dict(ingredient_id='malt', name='Dark malt', quantity='3.1', notes='Test')],
                preparation=prep)


def save_ready_batch(engine):
    from datetime import date
    from uuid import UUID
    from brewery_database.batch_plans import PostgresBatchPlans
    from brewery_database.recipes import PostgresRecipeDraftStore
    from brewery_domain.recipes import RecipeDraft

    store = PostgresRecipeDraftStore(engine)
    store.create(RecipeDraft('brew-day', 1, published_plan(), 'Session fixture'))
    store.publish('v1', 1)
    fields = setup()
    fields['creation_id'] = UUID(fields['creation_id'])
    fields['planned_date'] = date.fromisoformat(fields['planned_date'])
    plans = PostgresBatchPlans(engine)
    plans.save('v1', fields)
    return plans, fields['creation_id']
