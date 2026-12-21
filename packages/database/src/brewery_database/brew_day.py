"""Serialise brew-day actions with session completion, using PostgreSQL time."""
from sqlalchemy import bindparam, text
from sqlalchemy.dialects.postgresql import JSONB

from brewery_domain.brew_day import snapshot, validate_action
from brewery_domain.recipes import DraftConflict, DraftNotFound
from .recipes import _read_plan, _storage_errors


class PostgresBrewDay:
    def __init__(self, engine):
        self.engine = engine

    @_storage_errors
    def timeline(self, creation_id, request=None):
        params = {'id': creation_id}
        with self.engine.begin() as db:
            lock = 'FOR UPDATE OF s' if request else 'FOR SHARE OF s'
            batch = db.execute(text("""
                SELECT b.version_id, b.preparation, s.started_at, s.completed_at
                FROM brew_session s JOIN batch_plan b USING (creation_id)
                WHERE creation_id = :id """ + lock), params).mappings().one_or_none()
            if not batch:
                raise DraftNotFound('No session.')
            rows = db.execute(text("""
                SELECT event_id, recorded_at, payload FROM brew_event
                WHERE creation_id = :id ORDER BY sequence
            """), params).mappings()
            events = [dict(**row.payload, event_id=row.event_id, recorded_at=row.recorded_at) for row in rows]
            now = db.scalar(text('SELECT clock_timestamp()'))
            if request:
                key = request['event_id']
                command = request['command']
                previous = next((e for e in events if e['event_id'] == key), None)
                if previous:
                    original = {k: v for k, v in previous.items() if k not in ('event_id', 'recorded_at', 'item')}
                    if original != command or events.index(previous) != request['expected_count']:
                        raise DraftConflict('Different action already saved.')
                else:
                    if batch.completed_at or len(events) != request['expected_count']:
                        raise DraftConflict('Refresh the session.')
                    if now < (events[-1]['recorded_at'] if events else batch.started_at):
                        raise DraftConflict('Server clock moved backwards.')
                    validate_action(_read_plan(db, batch.version_id), batch.preparation, events, command, now)
                    payload = snapshot(command, batch.preparation)
                    db.execute(text("""
                        INSERT INTO brew_event (creation_id, sequence, event_id, recorded_at, payload)
                        VALUES (:id, :sequence, :event, :at, :payload)
                    """).bindparams(bindparam('payload', type_=JSONB)),
                               dict(params, sequence=len(events)+1, event=key, at=now, payload=payload))
                    events.append(dict(**payload, event_id=key, recorded_at=now))
            return dict(creation_id=creation_id, server_time=now, completed_at=batch.completed_at, events=events)
