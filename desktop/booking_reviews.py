"""Authenticated staff read-back and evidence. This module never writes to Gizmo."""
from threading import RLock
from .services import ApiError

PROOF_COPY = {
    'active': 'В Gizmo найдена точная действующая запись',
    'inactive': 'В Gizmo найдена точная отменённая запись',
    'detached': 'В Gizmo у подтверждённой заявки больше нет привязанного ПК',
    'different': 'Запись в Gizmo не совпадает с заявкой',
    'not_found': 'Gizmo не вернул запись. Это не подтверждает отмену',
    'unavailable': 'Gizmo не ответил. Нужна повторная проверка',
    'ambiguous': 'Нет подтверждённого номера Gizmo. Нужна проверка в Gizmo Manager',
}
HISTORY = {
    'opened': 'Открыта сверка', 'reopened': 'Сверка открыта повторно',
    'resolved': 'Сверка завершена', 'checked': 'Проверили Gizmo', 'assigned': 'Передали сотруднику'
}


class BookingReviews:
    def __init__(self, cloud, native):
        self.cloud, self.native = cloud, native
        self.rows, self.observed_at, self.error = [], None, ''
        self._lock = RLock()

    def _call(self, operation, id=None, **data):
        return self.cloud.desk('booking_review', operation=operation, id=id, data=data)

    def loop(self, stop, online):
        while not stop.wait(15):
            if online():
                self.poll()

    def poll(self):
        with self._lock:
            self._poll()

    def _poll(self):
        try:
            result = self._call('list')
            self.rows = [{
                **{k: row.get(k) for k in ('id','host_id','starts_at','ends_at','reason','updated_at',
                                           'assignee','resolved_at','resolution')}, 'status': 'resolved' if row.get('resolved_at') else 'review',
                'evidence': PROOF_COPY.get((row.get('evidence') or {}).get('kind'), ''),
                'evidence_at': (row.get('evidence') or {}).get('at'),
                'history': [{
                    **event, 'action': HISTORY.get(event.get('action'), 'Сверка'),
                    'comment': PROOF_COPY.get(event.get('detail'), event.get('detail')),
                } for event in row.get('history', [])],
            } for row in result['reviews']]
            self.observed_at = result.get('observed_at')
            self.error = ''
        except (ApiError, KeyError, TypeError):
            self.error = 'Сверки не обновились. Последние данные доступны только для просмотра.'

    def read_evidence(self, job):
        worker = self.native
        if worker is None:
            return 'unavailable'
        try:
            # PUT's reply can be lost before Desk learns the ID. Search the complete active
            # calendar by our exact marker, never by a guest name, time alone, or host alone.
            observed_id = job.get('gizmo_id')
            if type(observed_id) is not int:
                rows = [r for r in worker.active_reservations()
                        if r.get('note') == '1SHOT app request=' + job['id']]
                if not rows:
                    return 'ambiguous'
                if len(rows) != 1:
                    return 'different'
                observed_id = rows[0]['id']
            row = worker.gizmo.request('GET', f"reservations/{observed_id}")
            if row is None:
                return 'not_found'
            ids = [h['id'] for h in worker.gizmo.hosts() if str(h['number']) == job['host_id'] and not h.get('isDeleted')]
            status = row.get('status')
            if (len(ids) != 1 or row.get('id') != observed_id or
                    type(status) is not int or status not in (worker.active_status, 1-worker.active_status)):
                return 'different'
            from .native_bookings import linked_users
            if linked_users(row) != {job['gizmo_user_id']}:
                return 'different'
            detached = row.get('hosts') == []
            identity = {**row, 'status':worker.active_status}
            if detached:
                identity['hosts'] = [{'hostId':ids[0]}]
            if not worker.verify(identity, job, ids[0]):
                return 'different'
            if status != worker.active_status:
                return 'inactive' if not detached else 'different'
            if detached:
                return 'detached' if job.get('gizmo_id') == observed_id else 'different'
            if job.get('gizmo_id') != observed_id:
                job['observed_gizmo_id'] = observed_id
            return 'active'
        except ApiError as error:
            return 'not_found' if error.status == 404 else 'unavailable'
        except (ValueError, KeyError, TypeError, AttributeError):
            return 'different'

    def action(self, id, action, assignee='', comment=''):
        try:
            if action == 'check':
                job = self._call('inspect', id)
                proof = self.read_evidence(job)
                facts = {'proof':proof,'version':job['version']}
                if 'observed_gizmo_id' in job:
                    facts['observed_gizmo_id'] = job['observed_gizmo_id']
                result = self._call('evidence', id, **facts)
                if result.get('ok'):
                    result['message'] = PROOF_COPY[proof]
            elif action == 'assign':
                result = self._call('assign', id, assignee=assignee)
            elif action == 'resolve':
                result = self._call('resolve', id, comment=comment)
            else:
                return {'error':'Неизвестная операция'}
            self.poll()
            return result
        except ApiError as error:
            return {'error':str(error)[:160]}
        except (KeyError, TypeError):
            return {'error':'Не удалось проверить актуальность сверки'}
