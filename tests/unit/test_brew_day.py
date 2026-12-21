from dataclasses import replace
from datetime import datetime, timedelta, timezone
import unittest

from brewery_domain.brew_day import clocks, validate_action
from brewery_domain.recipes import InvalidDraft
from tests.fixtures.batch_support import published_plan, setup


class BrewClockTests(unittest.TestCase):
    def test_confirmed_late_start_pause_and_independent_clocks(self):
        plan = published_plan()
        mash, boil, cool = plan.steps
        plan = replace(plan, steps=(mash, boil, replace(cool, anchor_step_id='boil', offset_seconds=600,
                                                        dependencies=('mash',))))
        start = datetime(2027, 1, 3, 10, 15, tzinfo=timezone.utc)
        events = []

        def append(action, step, seconds):
            events.append(dict(action=action, step_id=step, recorded_at=start + timedelta(seconds=seconds)))

        def begin(seconds):
            validate_action(plan, setup()['preparation'], events, dict(action='start_step', step_id='cool'),
                            start + timedelta(seconds=seconds))

        append('start_step', 'mash', 0)
        append('start_step', 'boil', 120)
        with self.assertRaises(InvalidDraft):
            begin(1000)
        append('pause', 'boil', 300)
        append('finish_step', 'mash', 400)
        with self.assertRaises(InvalidDraft):
            begin(1500)
        append('resume', 'boil', 1500)
        self.assertEqual(clocks(events)['mash']['start'], start)
        with self.assertRaises(InvalidDraft):
            begin(1919)
        begin(1920)
