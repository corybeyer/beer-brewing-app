"""Confirmed UI-01 actions and independent clocks on an immutable batch plan."""
from datetime import timedelta
from decimal import Decimal
from typing import Literal

from .recipe_plan import PlanIssue
from .recipes import InvalidDraft

Action = Literal['start_step', 'pause', 'resume', 'finish_step', 'addition', 'transfer', 'reading', 'note']
ITEMS = {'addition': 'portions', 'transfer': 'transfers'}


def reject(message):
    raise InvalidDraft((PlanIssue('brew_action', 'action', message),))


def clocks(events):
    """Rebuild the effective start of each clock without rewriting actual timestamps."""
    result = {}
    for event in events:
        action, at = event['action'], event['recorded_at']
        step = event.get('step_id')
        if action == 'start_step':
            result[step] = dict(start=at, paused=None, finished=None)
        elif action == 'pause':
            result[step]['paused'] = at
        elif action == 'resume':
            clock = result[step]
            clock['start'] += at - clock['paused']
            clock['paused'] = None
        elif action == 'finish_step':
            result[step]['finished'] = at
    return result


def validate_action(plan, preparation, events, command, now):
    action = command['action']
    fields = set(command) - {'action'}
    if action == 'note':
        if fields != {'note'} or not command['note'].strip() or '\x00' in command['note']:
            reject('Enter a brew-day note.')
        return
    if action == 'reading':
        if fields != {'vessel', 'unit', 'value', 'purpose'}:
            reject('Include a vessel, purpose, reading and unit.')
        if command['vessel'] not in {v['role'] for v in preparation['layout']['vessels']}:
            reject('Select a vessel in this batch.')
        if not command['purpose'].strip() or '\x00' in command['purpose']:
            reject('Describe what you measured.')
        if command['unit'] == 'SG' and Decimal(command['value']) <= 0:
            reject('Enter a positive specific gravity.')
        return

    expected = {'step_id', 'item_index'} if action in ITEMS else {'step_id'}
    if fields != expected:
        reject('Check the step and planned action.')
    step = next((s for s in plan.steps if s.id == command['step_id']), None)
    if not step:
        reject('Select a step in this batch.')
    timers = clocks(events)
    clock = timers.get(step.id)
    if action == 'start_step':
        if clock:
            reject('This step has already started.')
        if any(not timers.get(key, {}).get('finished') for key in step.dependencies):
            reject('Confirm the prerequisite steps first.')
        if step.anchor_step_id:
            anchor = timers.get(step.anchor_step_id)
            if not anchor or (anchor['paused'] or now) < anchor['start'] + timedelta(seconds=step.offset_seconds or 0):
                reject('Wait for the scheduled offset from the confirmed anchor start.')
        return
    if not clock or clock['finished']:
        reject('This step is not running.')
    if action == 'resume':
        if not clock['paused']:
            reject('This step is not paused.')
        return
    if clock['paused']:
        reject('Resume this step before recording an action.')
    if action == 'pause':
        return

    done = {(e['action'], e['item_index']) for e in events if e['action'] in ITEMS}
    required = {(kind, index) for kind, key in ITEMS.items()
                for index, item in enumerate(preparation[key]) if item['step_id'] == step.id}
    if action in ITEMS:
        if (action, command['item_index']) not in required - done:
            reject('Choose an outstanding action for this step.')
    elif action != 'finish_step' or required - done:
        reject('Confirm the planned additions and transfers before finishing this step.')


def snapshot(command, preparation):
    """Preserve the exact confirmed portion or transfer in the event."""
    if command['action'] not in ITEMS:
        return command
    item = preparation[ITEMS[command['action']]][command['item_index']]
    return {**command, 'item': item}
