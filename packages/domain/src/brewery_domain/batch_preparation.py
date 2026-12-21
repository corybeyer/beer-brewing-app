"""UI-06 planning checks. No hardware access, measurements or execution state."""
from decimal import Decimal
from fractions import Fraction
from typing import Literal

from .batch_plans import validate_substitution_sources
from .recipe_plan import PlanIssue, RecipePlan
from .recipes import InvalidDraft

VesselRole = Literal['hlt', 'mash', 'kettle', 'fermenter']
InputSource = Literal['manual', 'sensor']
ROLES = {'hlt': 'Hot liquor tank', 'mash': 'Mash tun', 'kettle': 'Boil kettle', 'fermenter': 'Fermenter'}
REVIEWS = {'recipe': 'recipe steps', 'ingredients': 'ingredients', 'equipment': 'equipment', 'volume': 'volume'}


def assess_preparation(plan: RecipePlan, setup: dict) -> list[str]:
    """Reject broken references and over-allocation. Return correctable readiness blockers."""
    ingredients = {item.id: item for item in plan.ingredients}
    steps = {step.id for step in plan.steps}
    substitutions = setup.get('substitutions', [])
    validate_substitution_sources(set(ingredients), [row['ingredient_id'] for row in substitutions])
    blockers = [f'Review {label}.' for key, label in REVIEWS.items() if key not in setup.get('review', [])]
    preparation = setup.get('preparation')
    if preparation is None:
        return blockers + ['Add a vessel layout and review batch portions.']

    errors = []
    layout = preparation['layout']
    vessels = {}
    for vessel in layout['vessels']:
        role = vessel['role']
        if role in vessels:
            errors.append(PlanIssue('duplicate_role', 'preparation.layout', 'Use one vessel per role.'))
        vessels[role] = vessel
        if vessel['input_source'] == 'sensor':
            blockers.append(f'{ROLES[role]} has no verified sensor. Select manual input.')
        if role in ('kettle', 'fermenter') and vessel['capacity_ml'] < setup['volume_ml']:
            blockers.append(f'{ROLES[role]} capacity is below the planned batch volume.')
    for role in ('mash', 'kettle', 'fermenter'):
        if role not in vessels:
            blockers.append(f'Add a vessel for {ROLES[role].lower()}.')

    connections = set()
    for edge in layout['connections']:
        pair = edge['source'], edge['target']
        if (pair[0] not in vessels or pair[1] not in vessels or pair[0] == pair[1] or pair in connections):
            errors.append(PlanIssue('invalid_connection', 'preparation.layout.connections',
                                    'Connect two different vessels in this profile once per direction.'))
        connections.add(pair)

    planned = set()
    assignments = set()
    for index, transfer in enumerate(preparation['transfers']):
        pair = transfer['source'], transfer['target']
        key = (transfer['step_id'], pair)
        if pair not in connections or transfer['step_id'] not in steps or key in assignments:
            errors.append(PlanIssue('invalid_transfer', f'preparation.transfers[{index}]',
                                    'Select a saved step and a unique connection from this equipment layout.'))
            continue
        assignments.add(key)
        planned.add(pair)
        for role in pair:
            if role in vessels and transfer['volume_ml'] > vessels[role]['capacity_ml']:
                blockers.append(f'Transfer {index + 1} exceeds {ROLES[role].lower()} capacity.')
    for source, target in [('mash', 'kettle'), ('kettle', 'fermenter')]:
        if (source, target) not in planned:
            blockers.append(f'Plan a transfer from {ROLES[source].lower()} to {ROLES[target].lower()}.')
    if 'hlt' in vessels and not any(source == 'hlt' for source, _ in planned):
        blockers.append('Plan a transfer from the hot liquor tank or remove it.')

    delivered = sum(row['volume_ml'] for row in preparation['transfers'] if row['target'] == 'fermenter')
    if delivered and delivered != setup['volume_ml']:
        blockers.append('Match the total transferred into the fermenter to the planned batch volume.')

    replacements = {row['ingredient_id']: row for row in substitutions}
    totals = {key: Fraction(0) for key in ingredients}
    for index, portion in enumerate(preparation['portions']):
        source = portion['ingredient_id']
        if source not in ingredients or portion['step_id'] not in steps:
            errors.append(PlanIssue('invalid_portion', f'preparation.portions[{index}]',
                                    'Choose an ingredient and step from the published recipe.'))
            continue
        amount = Decimal(portion['quantity'])
        if not amount.is_finite() or amount <= 0:
            errors.append(PlanIssue('invalid_quantity', f'preparation.portions[{index}]',
                                    'Enter a positive portion quantity.'))
            continue
        totals[source] += Fraction(amount)
    for key, item in ingredients.items():
        replacement = replacements.get(key)
        name = replacement['name'] if replacement else item.name
        target = Decimal(replacement['quantity']) if replacement else item.quantity
        if target is None or not item.unit:
            blockers.append(f'Check the recipe amount and unit for {name}.')
        elif totals[key] > Fraction(target):
            errors.append(PlanIssue('over_allocated', 'preparation.portions',
                                    f'Reduce scheduled portions for {name} to the batch total.'))
        elif totals[key] < Fraction(target):
            blockers.append(f'Allocate the remaining {name} to steps.')
    if errors:
        raise InvalidDraft(tuple(errors))
    return blockers


def require_ready(plan: RecipePlan, setup: dict) -> None:
    blockers = assess_preparation(plan, setup)
    if blockers:
        raise InvalidDraft(tuple(PlanIssue('not_ready', 'preparation', note) for note in blockers))
