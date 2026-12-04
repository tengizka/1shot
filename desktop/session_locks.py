"""Opt-in Gizmo input-lock pilot. Never unlock without a local receipt for the active session."""
import os
from datetime import datetime, timezone

from .engine import UnsafeOperation


class SessionLocks:
    def __init__(self, gizmo, store, guard, session_record):
        self.gizmo, self.store, self.guard, self.session_record = gizmo, store, guard, session_record

    @staticmethod
    def allowed(host):
        configured = os.getenv('GIZMO_GUEST_LOCK_PILOT_PC', '').strip()
        return configured.isascii() and configured.isdecimal() and configured == host and host != '1'

    def _host(self, session):
        host = self.gizmo.host(session['gizmo_host_id'])
        if (not isinstance(host, dict) or host.get('id') != session['gizmo_host_id']
                or str(host.get('number')) != session['host_id'] or host.get('isDeleted')
                or host.get('isOutOfOrder') or not isinstance(host.get('modifiedTime'), str)
                or not host['modifiedTime']):
            raise UnsafeOperation('Не удалось подтвердить состояние ПК в Gizmo')
        return host

    def _active(self, expected):
        uid, host = expected['user_id'], expected['gizmo_host_id']
        active = [s for s in self.gizmo.sessions() if s.get('userId') == uid or s.get('hostId') == host]
        if (len(active) != 1 or active[0].get('userId') != uid or active[0].get('hostId') != host
                or self.session_record(active[0]) != expected):
            raise UnsafeOperation('Игровая сессия или ПК изменились')

    def _journal(self, session):
        return f"guest-input-lock:{session['gizmo_host_id']}"

    def _status(self, session, host):
        receipt = self.store.get(self._journal(session)) or {}
        if host.get('state') == 0 and host.get('isLocked') is not True:
            return 'unlocked'
        if (host.get('state') == 2 and host.get('isLocked') is not False
                and receipt.get('phase') == 'locked' and receipt.get('session') == session['key']
                and receipt.get('stamp') == host['modifiedTime']):
            return 'locked'
        return None

    def status(self, session):
        if not session or not session.get('key') or not self.allowed(session['host_id']):
            return None
        try:
            return self._status(session, self._host(session))
        except Exception:
            return None

    def execute(self, cmd, locked):
        uid, payload = int(cmd['gizmo_user_id']), cmd['payload']
        try:
            created = datetime.fromisoformat(cmd['created_at'].replace('Z', '+00:00'))
            age = (datetime.now(timezone.utc) - created).total_seconds()
        except (KeyError, ValueError, TypeError):
            raise UnsafeOperation('Не удалось подтвердить время команды') from None
        if not -3 <= age <= 45 or not payload.get('key') or not self.allowed(payload.get('host_id')):
            raise UnsafeOperation('Команда устарела или ПК не участвует в тесте')
        session = {k:payload.get(k) for k in ('key','host_id','gizmo_host_id','last_login','user_id')}
        if session['user_id'] != uid or type(session['gizmo_host_id']) is not int:
            raise UnsafeOperation('ПК не принадлежит текущей сессии')
        self.guard()
        self._active(session)
        before = self._host(session)
        if self._status(session, before) != ('unlocked' if locked else 'locked'):
            raise UnsafeOperation('Состояние ПК изменилось или блокировку поставил не мини-апп')
        journal = self._journal(session)
        # Re-read host and session before sending. Gizmo does not offer a conditional write.
        self._active(session)
        last = self._host(session)
        if (last.get('state'), last['modifiedTime']) != (before.get('state'), before['modifiedTime']):
            raise UnsafeOperation('Состояние ПК изменилось')
        self.store.set(journal, {'phase':'sent', 'session':session['key']})
        self.guard()
        self.gizmo.lock(session['gizmo_host_id'], locked)
        self._active(session)
        after = self._host(session)
        if (after.get('state') != (2 if locked else 0) or after['modifiedTime'] == before['modifiedTime']
                or after.get('isLocked') is (not locked)):
            raise UnsafeOperation('Gizmo не подтвердил операцию. Обратись к администратору')
        self.store.set(journal, {'phase':'locked' if locked else 'unlocked',
                                 'session':session['key'], 'stamp':after['modifiedTime']})
        return 'ПК заблокирован' if locked else 'ПК разблокирован'
