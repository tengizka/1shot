"""Local privacy lock behind an already authorized Desk Windows profile; never grants native owner rights."""
import hmac
import threading
import time


class OwnerPrivacy:
    def __init__(self, trusted, pin, now=time.monotonic):
        self.trusted = trusted is True
        self._opt_in = pin not in ('', None)
        self._pin = pin if isinstance(pin, str) and pin.isascii() and pin.isdigit() and 2 <= len(pin) <= 12 else ''
        self._now = now
        self._until = self._retry_after = 0.0
        self._failures = 0
        self._lock = threading.Lock()

    @property
    def configured(self):
        return bool(self._pin) and self.trusted

    def allowed(self):
        with self._lock:
            return self.trusted and (not self._opt_in or self.configured and self._now() < self._until)

    def lock(self):
        with self._lock:
            self._until = 0.0

    def unlock(self, value):
        with self._lock:
            if not self.configured:
                return {'error': 'Раздел не подключён к этому рабочему профилю.'}
            now = self._now()
            if now < self._retry_after:
                return {'error': 'Слишком много попыток. Попробуйте через минуту.'}
            if not (isinstance(value, str) and value.isascii() and 2 <= len(value) <= 12
                    and hmac.compare_digest(self._pin, value)):
                self._failures += 1
                if self._failures >= 5:
                    self._retry_after = now + 60
                    self._failures = 0
                return {'error': 'Неверный код.'}
            self._failures = 0
            self._until = now + 300
            return {'ok': True}
