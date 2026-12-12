"""Run: python -m desktop.app (Windows 10/11 + bundled Qt WebEngine)."""
import os
import sys
import threading
import time
import types
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from .engine import Controller,Store
from .accounts import Accounts
from .recent import RecentPayers
from .regulars import Regulars
from .promo_notes import PromoNotes
from .registration_approval import RegistrationApproval
from .guest_passwords import GuestPasswords
from .food import Food
from .polling import PollBudget
from .sound import Sound
from .notifications import NotificationGate
from .rentals import Rentals,ITEMS as RENTAL_ITEMS
from .test_accounts import TestAccounts
from . import smm_stats
from .data_export import DataExport
from .services import ApiError,Cloud,Gizmo,LegacyBridge
from .toast import Toaster,describe
from .updater import Updater
from .version import VERSION, AUTHOR, APP_TITLE, APP_ID

ROOT=Path(getattr(sys,'_MEIPASS',Path(__file__).resolve().parents[1]))
HOME=Path(os.getenv('LOCALAPPDATA',str(Path.home())))/'1SHOT Desk'
HOME.mkdir(parents=True,exist_ok=True)

def win_clipboard(text):
    """Win32 clipboard: CF_UNICODETEXT through user32/kernel32, no console window."""
    import ctypes
    from ctypes import wintypes
    user32,kernel32=ctypes.WinDLL('user32',use_last_error=True),ctypes.WinDLL('kernel32',use_last_error=True)
    kernel32.GlobalAlloc.restype=wintypes.HGLOBAL;kernel32.GlobalAlloc.argtypes=[wintypes.UINT,ctypes.c_size_t]
    kernel32.GlobalLock.restype=wintypes.LPVOID;kernel32.GlobalLock.argtypes=[wintypes.HGLOBAL]
    kernel32.GlobalUnlock.argtypes=[wintypes.HGLOBAL];user32.SetClipboardData.argtypes=[wintypes.UINT,wintypes.HANDLE]
    data=(text+'\0').encode('utf-16-le')
    for _ in range(10):
        if user32.OpenClipboard(None):break
        time.sleep(0.05)
    else:raise OSError('clipboard busy')
    try:
        user32.EmptyClipboard()
        handle=kernel32.GlobalAlloc(0x0002,len(data))
        ptr=kernel32.GlobalLock(handle);ctypes.memmove(ptr,data,len(data));kernel32.GlobalUnlock(handle)
        if not user32.SetClipboardData(13,handle):raise OSError('SetClipboardData failed')
    finally:user32.CloseClipboard()

class App:
    def __init__(self):
        self.store=Store(HOME/'desk.sqlite3');self.cloud=Cloud();self.gizmo=Gizmo()
        self.controller=Controller(self.cloud,self.gizmo,self.store)
        self.bridge=LegacyBridge(self.gizmo,self.cloud,self.store)
        self.native_bookings=None
        self.native_config_error=''
        active_status=os.getenv('GIZMO_RESERVATION_ACTIVE_STATUS')
        duration_unit=os.getenv('GIZMO_RESERVATION_UNIT_SECONDS')
        if active_status or duration_unit:
            from .native_bookings import NativeBookings
            try:
                self.native_bookings=NativeBookings(self.gizmo,self.cloud,self.bridge,
                    int(active_status or ''),int(duration_unit or ''),
                    release_on_arrival=(os.getenv('GIZMO_GUEST_LOCK_PILOT_PC','').strip()=='104' and
                        os.getenv('GIZMO_RELEASE_SEAT_ON_ARRIVAL','false').strip().lower()=='true'), arrival_pilot_pc='104')
            except ValueError:
                self.native_config_error='Проверьте статус и единицы длительности броней Gizmo в настройках Desk'
        from .booking_reviews import BookingReviews
        self.booking_reviews=BookingReviews(self.cloud,self.native_bookings)
        self.owner_tools_available=os.getenv('DESK_OWNER_TOOLS','').strip().lower()=='true'
        self.stop=threading.Event();self.kick=threading.Event();self.queues=[];self.lock=threading.RLock();self.operations=threading.RLock();self.exit_prompt=threading.Lock()
        self.controller.stopping=self.stop.is_set
        self.controller.restarting=lambda host_id:host_id!='1' and host_id in self.bridge.players_and_restarting()[1]
        self.bridge.guard=self.controller.guard
        self.accounts=Accounts(self.gizmo,self.cloud,self.store,self.controller.guard)
        from .club_stats import ClubStats
        self.club_stats=ClubStats(self.gizmo,self.cloud,self.store)
        from .tbank import TBankShift
        self.tbank=TBankShift(self.gizmo,self.cloud,self.store)
        self.recent=RecentPayers(self.gizmo,self.accounts.directory)
        self.regulars=Regulars(self.gizmo,self.cloud)
        self.promo_notes=PromoNotes(self.gizmo,self.cloud)
        from .kudrik_report import KudrikReport
        self.kudrik=KudrikReport(self.gizmo,self.cloud,self.store,self.stop.is_set)
        from .kudrik_note_export import NotesExport
        self.kudrik_notes=NotesExport(self.gizmo,self.stop.is_set)
        self.registration=RegistrationApproval(self.cloud,self.gizmo,self.store,self.controller.guard)
        self.guest_passwords=GuestPasswords(self.cloud,self.gizmo,self.store,self.controller.guard)
        self.food=Food(self.cloud,self.gizmo,self.store,lambda:{r['host_id']:r['gizmo_host_id'] for r in self.host_rows},rentals=types.SimpleNamespace(add=lambda *a:self._locked(lambda:self.rentals.add(*a))))
        self.data_export = DataExport(self.gizmo, self.cloud, self.food, self.stop)
        self.password_grants=[];self.password_ready=False
        self.registrations=[];self.registration_ready=False
        self.sound=Sound(HOME,self.store);self.host_rows=[];self.password_requests=[];self.protocol_ready=False;self.maximized=False
        self.cloud.host_source=lambda:self.host_rows if self.last_sync and time.time()-self.last_sync<15 else None
        self.online=False;self.error='Подключение…';self.sync_error='';self.last_sync=0
        self.notifications=NotificationGate(self.store)
        self.rentals=Rentals(self.store)
        self.tests=TestAccounts(self.cloud,self.gizmo)
        self.rows=[];self.alerts={};self.notified_cursor=0;self.muted_until=0;self.window=None;self.tray=None;self.exiting=False
        self.toaster=None;self.updater=Updater(HOME,VERSION)
    def alarm(self,kind=None):
        if not self.exiting and time.time() >= self.muted_until:
            return self.sound.play(kind)
    def stop_sound(self):
        self.sound.stop()
        return True
    def choose_sound_file(self):
        import webview
        try:
            paths=self.window.create_file_dialog(webview.FileDialog.OPEN,allow_multiple=False,file_types=('WAV (*.wav)',))
            return self.sound.import_wav(paths[0]) if paths else {'cancelled':True}
        except (ValueError,OSError) as exc:return {'error':str(exc)[:160]}
    def sound_settings(self,settings):return self.sound.configure(settings)
    def toast(self,kind,title,text,sound_token=None):
        # One-shot on-screen notice in the 1SHOT style; the tray balloon is only a fallback.
        from datetime import datetime,timezone,timedelta
        stamp=(datetime.now(timezone.utc)+timedelta(hours=3)).strftime('%H:%M')+' МСК'
        try:
            if getattr(self,'toaster',None):
                self.toaster.show(kind,title,text,stamp,lifetime=self.sound.settings['duration'] if kind!='update' else 30,
                                  on_dismiss=(lambda:self.sound.stop(sound_token)) if sound_token is not None else None)
                return
        except Exception:pass
        if getattr(self,'tray',None):
            try:self.tray.notify(text[:200],title[:60])
            except Exception:pass
    def update_loop(self):
        if self.stop.wait(30):return
        while True:
            try:
                if self.updater.snapshot()['phase'] in ('downloading','installing'):raise StopIteration
                state=self.updater.check()
                if state.get('phase')=='available':
                    state=self.updater.download()  # Background verification; never restart the desk automatically.
                if state.get('phase')=='ready' and self.store.get('update.notified')!=state.get('latest'):
                    self.store.set('update.notified',state.get('latest'))
                    self.toast('update','Версия '+str(state.get('latest'))+' готова','Настройки → Обновление → Установить')
            except (Exception,StopIteration):pass
            if self.stop.wait(6*3600):return
    def host_info(self,host):
        """Who plays on this PC: profile, balance and time left from Gizmo. Read-only."""
        try:
            sessions=[x for x in self.gizmo.sessions() if str(x.get('hostNumber'))==str(host)]
            if not sessions:return {'free':True}
            s=sessions[0];uid=int(s['userId']);user=self.gizmo.user(uid)
            balance=self.gizmo.request('GET',f'users/{uid}/balance')
            if not isinstance(balance,dict) or balance.get('userId')!=uid:balance={}
            number=lambda v:v if isinstance(v,(int,float)) and not isinstance(v,bool) else None
            return {'user_id':uid,'username':user.get('username'),'first_name':user.get('firstName'),'last_name':user.get('lastName'),
                    'phone':user.get('mobilePhone') or user.get('phone'),'email':user.get('email'),'group':s.get('userGroupName'),
                    'balance':number(balance.get('balance')),'available_time':number(balance.get('availableTime')),
                    'span':number(s.get('span')),'last_login':s.get('lastLogin')}
        except Exception:return {'error':'Gizmo не ответил. Попробуйте ещё раз'}
    def lock_host(self,host,locked):
        try:
            host=str(host)
            if any(b['host_id']==host and b['status'] not in ('cancelled','expired','completed') for b in self.rows):return {'error':'На ПК есть бронь: блокировкой управляет бронь'}
            row=next((h for h in self.host_rows if h['host_id']==host),None)
            if not row:return {'error':'ПК не найден в Gizmo'}
            with self.operations:
                if locked and any(str(x.get('hostNumber'))==host for x in self.gizmo.sessions()):return {'error':'На ПК идёт игра'}
                self.gizmo.lock(int(row['gizmo_host_id']),bool(locked))
                self.host_rows=self.bridge.collect_hosts();self.last_sync=time.time()
            return {'ok':True}
        except Exception as error:return {'error':str(error)[:160] or 'Gizmo не подтвердил блокировку'}
    def test_accounts(self):
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно в рабочем профиле владельца'}
        try:return {'ok':True,'accounts':self.tests.list()}
        except Exception as error:return {'error':str(error)[:160] or 'Не удалось получить список'}
    def test_order(self,username):
        """«Тестовый заказ»: the cheapest item for this guest, from the owner's account, paid from the deposit."""
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно в рабочем профиле владельца'}
        try:
            from .test_order import place
            from .services import money_gizmo
            with self.operations:return place(self.gizmo,money_gizmo(self.gizmo),self.food.menu(),username)
        except Exception as error:return {'error':str(error)[:200] or 'Не удалось сделать тестовый заказ'}
    def test_free_hour(self,username):
        """«Тестовый бесплатный час»: the registration free hour for one account by nickname, every step reported."""
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно в рабочем профиле владельца'}
        try:
            from .promo import test_hour
            with self.operations:return test_hour(self.gizmo,username)
        except Exception as error:return {'ok':False,'steps':[str(error)[:200] or 'Не получилось']}
    def delete_test_account(self,uid):
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно в рабочем профиле владельца'}
        try:
            with self.operations:return self.tests.delete(uid)
        except Exception as error:return {'error':str(error)[:160] or 'Не удалось удалить аккаунт'}
    def _locked(self,fn):
        # Food reads and adds rentals under the same lock as the Desk buttons.
        with self.lock:return fn()
    def add_rental(self,item,host=None,who='',user_id=None):
        try:
            with self.lock:return {'ok':True,'rental':self.rentals.add(item,host,who,user_id)}
        except ValueError as error:return {'error':str(error)}
    def return_rental(self,rental_id):
        try:
            with self.lock:return {'ok':self.rentals.returned(rental_id)}
        except ValueError as error:return {'error':str(error)}
    def logout_host(self,host,user_id):
        # Ends the player's Gizmo session on this PC; only if that player is still the one on it.
        try:
            with self.operations:
                sessions=[x for x in self.gizmo.sessions() if str(x.get('hostNumber'))==str(host)]
                if not sessions or int(sessions[0].get('userId',-1))!=int(user_id):return {'error':'На ПК уже другой гость. Обновите данные'}
                self.gizmo.request('POST',f'users/{int(user_id)}/logout')
                self.host_rows=self.bridge.collect_hosts();self.last_sync=time.time()
            return {'ok':True}
        except Exception as error:return {'error':str(error)[:160] or 'Gizmo не подтвердил выход'}
    def copy_text(self,text):
        """Puts text on the Windows clipboard (Unicode), so a click on a value copies it."""
        try:
            text=str(text)[:500]
            if sys.platform!='win32':return {'error':'Буфер обмена недоступен'}
            try:
                win_clipboard(text)
            except Exception:
                import subprocess  # Fallback: clip.exe understands UTF-16 with BOM.
                subprocess.run(['clip'],input=text.encode('utf-16'),check=True,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0),timeout=5)
            return {'ok':True}
        except Exception:return {'error':'Не удалось скопировать'}
    def preview_sound(self,preset):
        try:return {'ok':time.time()>=self.muted_until and self.sound.play_preset(preset) is not None}
        except ValueError as error:return {'error':str(error)}
        except (RuntimeError,OSError):return {'error':'Не удалось воспроизвести сигнал. Проверьте устройство вывода Windows.'}
    def check_update(self):
        try:return self.updater.check()
        except Exception:return {'phase':'error','error':'Не удалось проверить обновления'}
    def download_update(self):
        state=self.updater.snapshot()
        if state['phase'] in ('checking','downloading','ready','installing'):return state
        threading.Thread(target=self.updater.download,daemon=True).start()
        return dict(state,phase='downloading',progress=0)
    def install_update(self):
        try:
            if self.updater.snapshot()['phase']!='ready':return {'error':'Обновление ещё не скачано'}
            self.updater.launch()
        except Exception as error:return {'error':str(error) or 'Не удалось запустить установщик'}
        # The installer replaces the files and starts Desk again; stop the agent cleanly first.
        threading.Timer(0.6,self.quit,kwargs={'confirmed':True}).start()
        return {'ok':True}
    def minimize(self):self.window.minimize()
    def maximize(self):
        self.maximized=not self.maximized
        self.window.maximize() if self.maximized else self.window.restore()
    def cancel_gizmo_booking(self, gizmo_id, host_id, starts_at, ends_at):
        if not self.native_bookings:
            return {'error': 'Нет связи с расписанием Gizmo'}
        try:
            with self.operations:
                self.renew_account_lease()
                from .manual_native_bookings import ManualNativeBookings
                manual = ManualNativeBookings(self.native_bookings, self.store, self.controller.guard)
                result = manual.cancel(gizmo_id, str(host_id), starts_at, ends_at)
                if result is not None:
                    return self.now(result)
                return self.native_bookings.server("desk_cancel", gizmo_id=gizmo_id, host_id=host_id,
                                                   starts_at=starts_at, ends_at=ends_at)
        except Exception:
            return {'error': 'Не удалось подтвердить заявку на отмену. Обновите расписание'}

    def cancel_booking(self,id):
        try:
            with self.operations:
                self.cloud.snapshot(self.store.get('event_cursor',0))
                return self.now(self.cloud.desk('cancel',id=id))
        except Exception as error:return {'error':str(error)}
    def approve_registration(self,id,confirmed=False):
        try:
            if confirmed is not True:return {'error':'Подтвердите очную проверку личности'}
            with self.operations:
                self.renew_account_lease()
                return self.registration.approve(id,confirmed)
        except Exception:return {'error':'Нет подтверждения результата. Не повторяйте создание; проверьте состояние анкеты'}
    def review_registration(self,id):
        try:
            with self.operations:
                self.renew_account_lease()
                return self.registration.review(id)
        except ValueError as error:return {'error':str(error)}
        except Exception:return {'error':'Сверка недоступна. Проверьте связь; аккаунт не менялся'}
    def reconcile_registration(self,id,proof_id,uid,confirmed=False):
        try:
            with self.operations:
                self.renew_account_lease()
                return self.registration.reconcile(id,proof_id,uid,confirmed)
        except ValueError as error:return {'error':str(error)}
        except Exception:return {'error':'Нет подтверждения завершения сверки. Повтор допускает только проверку того же результата, без создания аккаунта'}
    def reject_registration(self,id,confirmed=False):
        try:
            with self.operations:
                self.renew_account_lease()
                result=self.registration.reject(id,confirmed)
                if isinstance(result,dict) and result.get('ok'):
                    row=next((r for r in self.registrations if r.get('id')==id),{})
                    self.registration.remember(id,row.get('public_data') or {},'rejected')
                return result
        except Exception:return {'error':'Не удалось подтвердить отклонение анкеты'}
    def promo_codes(self):
        try:
            with self.operations:return {'codes':self.registration.promo_codes()}
        except Exception:return {'error':'Не удалось получить промокоды. Проверьте связь'}
    def register_guest(self,request_id,data,code=None,confirmed=False):
        try:
            with self.operations:
                self.renew_account_lease()
                return self.registration.register_at_desk(request_id,data,code,confirmed)
        except Exception as error:return {'error':str(error) if isinstance(error,ApiError) else 'Регистрация не выполнена. Проверьте связь'}
    def find_account(self,username):
        try:
            with self.operations:return {'user':self.accounts.find(username)}
        except Exception as error:return {'error':str(error)}
    def search_accounts(self,query):
        try:return self.accounts.directory.search(query)
        except Exception:return {'error':'Не удалось выполнить поиск. Проверьте связь с локальным сервером'}
    def select_account(self,id):
        try:return {'user':self.accounts.directory.get(int(id),fresh=True)}
        except Exception:return {'error':'Аккаунт недоступен. Повторите поиск'}
    def start_data_export(self):
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно в рабочем профиле владельца'}
        return self.data_export.start()

    def data_export_state(self):
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно в рабочем профиле владельца'}
        return self.data_export.snapshot()

    def product_stock(self):
        try:
            return {'items': self.food.stock_overview()}
        except ApiError as error:
            return {'error': str(error)[:160] or 'Не удалось загрузить остатки'}

    def start_regulars(self,minimum_visits,minimum_spend):
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно в рабочем профиле владельца'}
        return self.regulars.start(minimum_visits,minimum_spend)
    def regulars_state(self):
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно в рабочем профиле владельца'}
        return self.regulars.snapshot()
    def kudrik_state(self):
        # Only the allowlisted aggregate goes over the UI bridge, never the source notes.
        return dict(self.kudrik.snapshot(),owner=getattr(self,'owner_tools_available',False) is True)
    def kudrik_prepare(self):
        if not getattr(self,'owner_tools_available',False):return {'error':'Сбор доступен в рабочем профиле владельца'}
        return self.kudrik.prepare()
    def kudrik_cancel(self):
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно в рабочем профиле владельца'}
        return self.kudrik.cancel()
    def kudrik_send(self,confirmed=False):
        if not getattr(self,'owner_tools_available',False):return {'error':'Отправка доступна в рабочем профиле владельца'}
        return self.kudrik.send(confirmed is True)
    def kudrik_notes_state(self):
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно на доверенном рабочем ПК'}
        return self.kudrik_notes.state()
    def kudrik_notes_prepare(self,from_date,through,include_auto=True):
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно на доверенном рабочем ПК'}
        return self.kudrik_notes.prepare(from_date,through,include_auto)
    def kudrik_notes_cancel(self):
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно на доверенном рабочем ПК'}
        return self.kudrik_notes.cancel()
    def kudrik_notes_clear(self):
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно на доверенном рабочем ПК'}
        return self.kudrik_notes.clear()
    def kudrik_notes_page(self,token,page):
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно на доверенном рабочем ПК'}
        return self.kudrik_notes.page(token,page)
    def kudrik_notes_save(self,token,selected,confirmed=False):
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно на доверенном рабочем ПК'}
        if confirmed is not True:return {'error':'Подтвердите сохранение выбранных заметок'}
        try:
            data=self.kudrik_notes.freeze(token,selected)
        except ValueError as exc:return {'error':str(exc)}
        try:
            import webview
            files=self.window.create_file_dialog(webview.FileDialog.SAVE,directory=str(HOME),save_filename='Gizmo-notes.json',file_types=('JSON (*.json)',))
            if not files:return {'cancelled':True}
            target=Path(files if isinstance(files,str) else files[0])
            if not target.is_absolute() or target.drive.startswith('\\\\'):
                return {'error':'Выберите обычную папку на этом ПК, не сетевой диск.'}
            if sys.platform=='win32':
                import ctypes
                if ctypes.windll.kernel32.GetDriveTypeW(ctypes.c_wchar_p(str(target.anchor))) not in (2,3):
                    return {'error':'Выберите папку на локальном диске.'}
            if not target.suffix:target=target.with_suffix('.json')
            if target.suffix.lower()!='.json':return {'error':'Выберите имя файла с расширением .json.'}
            if self.kudrik_notes.state().get('token')!=token:
                return {'error':'Просмотр обновился. Выберите заметки ещё раз.'}
            # Exclusive create, even if the native dialog allows overwriting.
            created=False
            try:
                with target.open('xb') as f:
                    created=True;f.write(data)
            except BaseException:
                if created:
                    try:target.unlink()
                    except OSError:pass
                raise
            return {'ok':True,'count':len(selected)}
        except FileExistsError:return {'error':'Файл уже есть. Сохраните под новым именем.'}
        except (OSError,ValueError,TypeError,AttributeError):return {'error':'Не удалось сохранить файл. Выберите другую локальную папку.'}
    def desk_newcomers_state(self):
        # Read-only, in-process bridge for the installed Desk; do not call owner stats/refresh or publish anything.
        from .club_stats import desk_newcomer_summary
        return {'summary': desk_newcomer_summary(self.store.get('club-stats'))}

    def club_stats_state(self):
        """«Статистика»: the last collected club statistics (kept on this PC) and whether a new count is running."""
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно в рабочем профиле владельца'}
        return self.club_stats.snapshot()
    def promo_notes_start(self,word):
        """«Акции»: count the guests whose Gizmo note mentions the promo word (e.g. «горилл»)."""
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно в рабочем профиле владельца'}
        try:return self.promo_notes.start(word)
        except Exception as error:return {'error':str(error)}
    def promo_notes_day(self,hours=24):
        """«Акции → Все заметки за сутки»: every Gizmo note of the last hours, the gorilla and 600 ones marked."""
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно в рабочем профиле владельца'}
        try:return self.promo_notes.start_day(hours)
        except Exception as error:return {'error':str(error)}
    def promo_notes_state(self):
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно в рабочем профиле владельца'}
        return self.promo_notes.snapshot()
    def recent_payers(self):
        """«Недавно пополнялись»: up to 3 guests who paid in Gizmo lately and are not playing yet."""
        try:return {'users':self.recent.list()}
        except Exception:return {'users':[]}
    def tbank_status(self,fresh=False):
        """«ТБанк за смену»: read-only count from Gizmo's transaction log since our own shift started."""
        try:return self.tbank.status(fresh is True)
        except Exception:return {'error':'Счётчик ТБанка недоступен'}
    def set_tbank_start(self,shift_id,start):
        """«Считать с»: move our counter's start to a chosen date and time (our counter only)."""
        try:return self.tbank.set_start(shift_id,start)
        except Exception:return {'error':'Не удалось изменить начало'}
    def close_tbank_shift(self,shift_id,confirmed=False):
        """Our T-Bank counter only: never closes the shift in Gizmo."""
        try:return self.tbank.close(shift_id,confirmed)
        except Exception:return {'error':'Не удалось закрыть смену счётчика'}
    def refresh_club_stats(self):
        if not getattr(self,'owner_tools_available',False):return {'error':'Доступно в рабочем профиле владельца'}
        return self.club_stats.refresh()
    def notes(self):
        return {'notes':self.store.get('desk-notes',[])}
    def save_note(self,id,text,done=None):
        """Staff notes kept on this Desk: a new id adds one, a known id edits its text or ticks it off."""
        text=str(text or '').strip()[:2000]
        with self.lock:
            notes=self.store.get('desk-notes',[]);now=time.time()
            row=next((n for n in notes if n.get('id')==id),None)
            if row is None:
                if not text:return {'error':'Пустая заметка'}
                row={'id':str(uuid.uuid4()),'text':text,'at':now,'done':False};notes.insert(0,row)
            else:
                if text:row['text']=text
                if done is not None:row['done']=bool(done)
                row['edited']=now
            self.store.set('desk-notes',notes[:500]);return {'ok':True,'notes':notes[:500]}
    def delete_note(self,id):
        with self.lock:
            notes=[n for n in self.store.get('desk-notes',[]) if n.get('id')!=id];self.store.set('desk-notes',notes);return {'ok':True,'notes':notes}
    def account_profile(self,id):
        """The full account page: profile, balance, visits, purchases, notes, rentals and how the guest registered."""
        try:
            from .accounts import profile
            uid=int(id)
            return profile(self.gizmo,self.accounts.directory,uid,self.accounts.statistics(uid),self.rentals.history(),self.registration.history())
        except Exception:return {'error':'Аккаунт недоступен. Проверьте связь с Gizmo'}
    def _create_reception_booking(self,host,starts_at,guest_name,request_id,ends_at=None,gizmo_user_id=None,contact_phone=None):
        if self.native_bookings and self.native_bookings.server("mode").get("enabled") is True:
            from .manual_native_bookings import ManualNativeBookings
            return ManualNativeBookings(self.native_bookings,self.store,self.controller.guard).create(
                host,starts_at,guest_name,request_id,ends_at,gizmo_user_id,contact_phone)
        # Keep the older workflow only when the server still uses it. Its 409 is a lockout,
        # not permission to bypass the native calendar if Gizmo is poorly configured.
        try:
            return self.cloud.desk('admin_booking',mode='reserve',host_id=host,starts_at=starts_at,
                                   guest_name=str(guest_name or '')[:60],request_id=request_id)
        except Exception as error:
            if 'Брони оформляются в Gizmo' in str(error):
                return {'ok':False,'error':'Desk не подключён к расписанию Gizmo. Проверьте настройки Desk; бронь не создана'}
            raise

    def create_group_booking(self,hosts,starts_at,guest_name,request_ids,ends_at=None,gizmo_user_id=None,contact_phone=None):
        """One confirmed or unresolved result per seat; known successes cannot be replayed."""
        try:
            if not isinstance(hosts,list) or not 1<=len(hosts)<=30 or not isinstance(request_ids,dict):
                raise ValueError('Некорректный выбор ПК')
            hosts=[str(h) for h in hosts]
            ids=[request_ids.get(h) for h in hosts]
            if len(set(hosts))!=len(hosts) or not all(isinstance(x,str) for x in ids) or len(set(ids))!=len(ids):
                raise ValueError('Дубли ПК или номера заявки')
            failed=[];succeeded=[]
            with self.operations:
                for i,h in enumerate(hosts):
                    try:
                        self.renew_account_lease()
                        # Extra seats are contact-only, not multiple reservations of the same Gizmo account.
                        result=self._create_reception_booking(h,starts_at,guest_name,ids[i],ends_at,
                            gizmo_user_id if i==0 else None,contact_phone)
                        if result.get('ok'):
                            succeeded.append(h)
                        else:
                            failed.append({'host':h,'error':result.get('error') or 'Результат не подтверждён'})
                    except (ApiError,ValueError) as error:
                        failed.append({'host':h,'error':str(error)[:200]})
                    except Exception:
                        failed.append({'host':h,'error':'Результат не подтверждён. Проверьте в Gizmo Manager'})
            return self.now({'ok':not failed,'created':len(succeeded),'succeeded':succeeded,'failed':failed})
        except (ApiError,ValueError) as error:return {'ok':False,'error':str(error)[:200]}
        except Exception:return {'ok':False,'error':'Связь с Gizmo не подтверждена'}
    def guest_arrived(self,id):
        """«Гость пришёл» on an admin booking (made by phone): the booking ends and Desk unlocks the PC."""
        try:
            with self.operations:
                self.cloud.snapshot(self.store.get('event_cursor',0))
                return self.now(self.cloud.desk('arrived',id=str(id)))
        except Exception as error:return {'error':str(error)}
    def booking_note(self,id,note):
        """A note on a booking: who called, what they asked for. Editable until the booking ends."""
        try:
            if not isinstance(note,str) or len(note)>300:raise ValueError('Заметка до 300 символов')
            with self.operations:
                return self.cloud.desk('booking_note',id=str(id),note=note)
        except Exception as error:return {'error':str(error)}
    def cancel_bookings(self,ids):
        """«Отменить всех»: every booking of the group in one go."""
        try:
            if not isinstance(ids,list) or not 1<=len(ids)<=40:raise ValueError('Нечего отменять')
            with self.operations:
                self.cloud.snapshot(self.store.get('event_cursor',0))
                def one(i):
                    try:r=self.cloud.desk('cancel',id=str(i));return None if r.get('ok') or not r.get('error') else r['error']
                    except Exception as error:return str(error).rsplit(': ',1)[-1]
                with ThreadPoolExecutor(max_workers=6) as pool:errors=[e for e in pool.map(one,ids) if e]
            self.kick.set()
            return {'ok':not errors,'cancelled':len(ids)-len(errors),'error':errors[0] if errors else None}
        except Exception as error:return {'error':str(error)}
    def lock_hosts(self,hosts,locked):
        """Block or unblock several PCs at once."""
        failed=[]
        for h in hosts if isinstance(hosts,list) else []:
            r=self.lock_host(h,locked)
            if not (r or {}).get('ok'):failed.append(str(h))
        return {'ok':not failed,'failed':failed}
    def create_manual_booking(self,host,starts_at,guest_name,request_id,ends_at=None,gizmo_user_id=None,contact_phone=None):
        try:
            with self.operations:
                self.renew_account_lease()
                return self.now(self._create_reception_booking(str(host),starts_at,guest_name,request_id,
                    ends_at,gizmo_user_id,contact_phone))
        except (ApiError,ValueError) as error:return {'ok':False,'error':str(error)[:200]}
        except Exception:return {'ok':False,'error':'Связь с Gizmo не подтверждена. Проверьте расписание перед повтором'}
    def login_account(self,host,id,username,request_id,booking_id=None,confirmed=False,privileged_confirmed=False):
        try:
            if confirmed is not True:raise ValueError('Подтвердите вход')
            with self.operations:
                user=self.accounts.directory.get(int(id),fresh=True)
                if user['username']!=username or user.get('isDisabled'):raise ValueError('Аккаунт изменён или отключён. Повторите поиск')
                if user['requires_privileged_confirmation'] and privileged_confirmed is not True:raise ValueError('Подтвердите работу со служебной группой')
                self.renew_account_lease()
                return self.now(self.cloud.desk('admin_booking',mode='login',host_id=str(host),gizmo_user_id=int(id),guest_name=username[:60],request_id=request_id,booking_id=booking_id))
        except Exception as error:return {'error':str(error)}
    def booking_guest(self,id):
        try:
            with self.operations:
                booking=next((b for b in self.controller.rows if b['id']==id),None)
                if not booking:return {'error':'Бронь уже завершена'}
                if booking.get('admin_created') and not booking.get('gizmo_user_id'):return {'user':{'firstName':booking.get('guest_name') or 'Гость без имени'},'telegram_id':None,'gizmo_user_id':None}
                user=self.gizmo.user(int(booking['gizmo_user_id']))
                return {'user':{k:user.get(k) for k in ('username','firstName','lastName','mobilePhone','phone')},'telegram_id':booking.get('telegram_id'),'gizmo_user_id':booking['gizmo_user_id']}
        except Exception:return {'error':'Не удалось получить данные гостя из Gizmo'}
    def now(self,result):
        """After an admin action: the booking round runs at once, so the change reaches Gizmo over the club network
        in about a second instead of waiting for the next poll."""
        self.kick.set();return result
    def renew_account_lease(self):
        started=time.time();mono=time.monotonic()
        self.cloud.snapshot(self.store.get('event_cursor',0))
        self.controller.lease_until=started+25;self.controller.lease_mono=mono+25
    def prepare_password_request(self,id):
        try:
            with self.operations:
                self.renew_account_lease()
                request=self.cloud.desk('password_request',id=id)['request']
                user=self.accounts.directory.get(int(request['gizmo_user_id']),fresh=True)
                return {'user':user,'request_id':request['id']}
        except Exception as error:return {'error':str(error)}
    def resolve_password_request(self,id,outcome,confirmed=False):
        try:
            if outcome=='done':return {'error':'Заявка завершится после самостоятельной установки и проверки пароля владельцем'}
            if any(g.get('source_id')==id for g in getattr(self,'password_grants',[])):return {'error':'Для заявки уже выдано разрешение. Дождитесь результата владельца'}
            if outcome not in ('done','rejected') or confirmed is not True:return {'error':'Подтвердите результат заявки'}
            with self.operations:
                self.renew_account_lease()
                self.cloud.desk('password_request',id=id)
                synced=self.accounts.queue_password_result(id,outcome)
                if self.store.get('password-outcomes',{}).get(id,{}).get('conflict'):return {'error':'Статус заявки уже изменился. Проверьте результат в базе данных'}
                if synced:
                    self.password_requests=[r for r in self.password_requests if r['id']!=id]
                return {'ok':True,'synced':synced}
        except Exception as error:return {'error':str(error)}
    def reset_password_request(self,*args,**kwargs):
        return {'error':'Новый пароль вводит только владелец в мини-приложении. Выдайте разрешение по заявке'}
    def reset_password(self,id,username,password,confirmed=False,privileged=False):
        # Staff reset without a guest request: identity checked in person, Gizmo verifies the new password.
        try:
            if confirmed is not True:return {'error':'Подтвердите, что личность проверена'}
            with self.operations:
                self.renew_account_lease()
                self.accounts.reset(int(id),username,password,None,admin=True,privileged_confirmed=privileged is True)
            return {'ok':True}
        except Exception as error:return {'error':str(error)[:200] or 'Смена пароля не подтверждена'}
    def authorize_guest_password(self,source,id,uid,username,confirmed=False,privileged=False):
        try:
            with self.operations:
                self.renew_account_lease()
                return self.guest_passwords.authorize(source,id,uid,username,confirmed,privileged)
        except ValueError as error:return {'error':str(error)}
        except Exception:return {'error':'Разрешение не подтверждено. Проверьте состояние заявки; пароль не менялся'}
    def review_guest_password(self,id):
        try:
            with self.operations:
                self.renew_account_lease()
                return self.guest_passwords.review(id)
        except Exception:return {'error':'Нужен свежий успешный вход владельца после ошибки. Проверьте связь и конкретный аккаунт'}
    def resolve_guest_password(self,id,proof_id,uid,confirmed=False,privileged=False):
        try:
            with self.operations:
                self.renew_account_lease()
                return self.guest_passwords.resolve(id,proof_id,uid,confirmed,privileged)
        except Exception:return {'error':'Нет подтверждения сверки. Пароль повторно не устанавливался'}
    def seat_guest(self, booking_id, host_id, user_id=None):
        try:
            with self.operations:
                if user_id:
                    self.accounts.login(int(user_id), int(host_id))
                return {'ok': True}
        except Exception as e:
            return {'error': str(e)}

    def booking_review_action(self,id,action,assignee='',comment=''):
        try:
            if not isinstance(id,str) or len(id)!=36:return {'error':'Некорректный номер сверки'}
            with self.operations:
                self.renew_account_lease()
                if self.native_bookings:
                    from .manual_native_bookings import ManualNativeBookings
                    manual=ManualNativeBookings(self.native_bookings,self.store,self.controller.guard)
                    receipt=manual.review_action(id,action,assignee,comment)
                    if receipt is not None:return receipt
                return self.booking_reviews.action(id,action,assignee,comment)
        except Exception as error:return {'error':str(error)[:160] or 'Сервис сверки недоступен'}

    def snapshot(self):
        with self.lock:
            manual_reviews=[]
            if self.native_bookings:
                from .manual_native_bookings import ManualNativeBookings
                manual_reviews=ManualNativeBookings(self.native_bookings,self.store,self.controller.guard).reviews()
            return {'owner_tools_available':getattr(self,'owner_tools_available',False),'booking_reviews':[*manual_reviews,*self.booking_reviews.rows],
                    'booking_reviews_at':self.booking_reviews.observed_at,'booking_reviews_error':self.booking_reviews.error,
                    'rentals':self.rentals.list(),'rental_history':self.rentals.history()[-200:],'rental_items':RENTAL_ITEMS,'password_grants':self.password_grants,'password_ready':self.password_ready and self.online,'registrations':self.registrations,'registration_history':self.registration.history()[:100],'registration_ready':self.registration_ready and self.online,'password_sync_error':'Статус заявки на пароль изменился: требуется сверка с сервером' if any(v.get('conflict') for v in self.store.get('password-outcomes',{}).values()) else '', 'backend_label':getattr(self.cloud,'label','Сервер'),'online':self.online,'error':' · '.join(x for x in (self.error,'Еда: '+self.food.error if self.food.error else '') if x),'food':dict(self.food.status),'sync_error':self.sync_error,'last_sync':self.last_sync,'rows':self.rows,'gizmo_bookings':self.native_bookings.calendar if self.native_bookings else [],'gizmo_bookings_at':self.native_bookings.calendar_at if self.native_bookings else None,'alerts':len(self.store.get('alerts',{})),'update':self.updater.snapshot(),'version':VERSION,'muted':time.time()<self.muted_until,'sound':self.sound.status(),'hosts':self.host_rows,'password_requests':self.password_requests,'protocol_ready':self.protocol_ready,'queues':self.queues,'direct':getattr(self.cloud,'direct',False)}
    def acknowledge(self):
        with self.lock:self.store.set('alerts',{})
        self.sound.stop()
        return True
    def mute(self):self.muted_until=0 if time.time()<self.muted_until else time.time()+300;self.sound.stop();return True
    def test_sound(self,kind=None):
        if kind not in (None,'created','waiting','attention'):return False
        self.alarm(kind);return True
    def work(self):
        last_legacy=0;budget=PollBudget()
        while not self.stop.is_set():
            started=time.monotonic();failed=False;account_error=''
            try:
                with self.operations:
                    snapshot=self.controller.tick()
                    self.queues=snapshot.get('queues',[]) if isinstance(snapshot.get('queues'),list) else []
                    self.registration_ready='registrations' in snapshot.get('desk',{})
                    self.registrations=snapshot.get('desk',{}).get('registrations',[])
                    if self.registration_ready:self.registration.flush()
                    self.password_ready='password_grants' in snapshot.get('desk',{})
                    self.password_grants=snapshot.get('desk',{}).get('password_grants',[])
                    if self.password_ready:self.guest_passwords.tick(self.password_grants)
                    if snapshot.get("auth_pending"):self.bridge.auth()
                    if os.getenv("LEGACY_AUTH_ENABLED","false").lower()=="true" and time.monotonic()-last_legacy>=60:
                        last_legacy=time.monotonic();self.bridge.legacy_auth()
                    try:
                        self.accounts.tick(snapshot["desk"]);self.protocol_ready=True
                        self.password_requests=[{k:r.get(k) for k in ('id','gizmo_user_id','telegram_id','created_at')} for r in self.accounts.requests]
                    except Exception as error:
                        self.protocol_ready=False;account_error='Аккаунты: '+str(error)
                with self.lock:
                    self.rows=[]
                    for b in self.controller.rows:
                        record=self.store.get('booking:'+b['id'],{})
                        self.rows.append({k:b.get(k) for k in ('id','username','telegram_id','gizmo_user_id','host_id','mode','duration_kind','status','starts_at','ends_at','hold_until','message','for_friend','instant','protocol','admin_created','guest_name')}|{'code':record.get('code') if b['status']=='holding' and time.time()-record.get('code_at',0)<180 else None})
                    native_error=self.native_bookings.error if self.native_bookings else self.native_config_error
                    self.online=True;self.error=' · '.join([error for error in (account_error,'Gizmo: '+native_error if native_error else '') if error])
            except Exception as error:
                failed=True
                with self.lock:self.online=False;self.protocol_ready=False;self.error=str(error)[:220]
            # Persist delivery before effects: reconnect/restart cannot replay audio.
            try:
                notices=self.notifications.consume(self.store.get('alerts',{}))
                if notices:
                    kind='attention' if any(e.get('kind')=='attention' for e in notices) else notices[-1].get('kind')
                    try:token=self.alarm(kind)
                    except (OSError,RuntimeError,ValueError):token=None  # Still display notices without a sound device.
                    for event in notices[-3:]:self.toast(*describe(event,self.rows),sound_token=token)
            except Exception:
                # Notification failure must never stop reservation processing.
                pass
            delay=budget.interval(self.rows,failed)
            # Straight to the database the poll is free, so new bookings from the app show up within ~2 seconds.
            if not failed and getattr(self.cloud,'direct',False):delay=min(delay,2)
            if self.kick.wait(max(0.5,delay-(time.monotonic()-started))):self.kick.clear()
            if self.stop.is_set():break
    def food_loop(self):
        # Food orders run beside bookings: a slow menu refresh never delays the booking loop.
        while not self.stop.wait(8):
            if not self.online or os.getenv('FOOD_ENABLED','true').lower()!='true':continue
            try:self.food.tick(self.gizmo.sessions())
            except Exception as error:self.food.error=str(error)[:160]
    def sync_loop(self):
        while not self.stop.is_set():
            try:self.host_rows=self.bridge.collect_hosts();self.last_sync=time.time();self.sync_error=''
            except Exception as error:self.sync_error=str(error)[:180]
            self.stop.wait(5)
    def reveal(self,*_):self.window.show();self.window.restore()
    def close(self):
        if self.exiting:return True
        self.window.hide();return False
    def quit(self,*_,confirmed=True):
        # Desk asks inside its own window (two-tap button); no system message boxes.
        if self.exiting or not self.exit_prompt.acquire(blocking=False):return
        try:
            self.exiting=True;self.stop.set();self.sound.stop()
            if getattr(self,'toaster',None):self.toaster.close_all()
            # Never let a tray callback's stop/join prevent Qt from receiving destroy.
            self.window.destroy()
            if self.tray:threading.Thread(target=self.tray.stop,daemon=True).start()
        finally:self.exit_prompt.release()
    def started(self):
        import pystray
        from PIL import Image
        icon=Image.open(ROOT/'desktop'/'assets'/'tray-icon.png').convert('RGBA')
        self.tray=pystray.Icon('1SHOT',icon,f'1SHOT Desk v{VERSION} · {AUTHOR}',pystray.Menu(pystray.MenuItem('Открыть',self.reveal,default=True),pystray.MenuItem('Выключить сигнал',lambda *_:self.stop_sound()),pystray.MenuItem('Выход',lambda *_:self.quit())))
        threading.Thread(target=self.tray.run,daemon=True).start()
        import webview
        class ToastButton:
            def __init__(self,callback):self._callback=callback
            def dismiss(self):self._callback()
        def factory(html,x,y,width,height,dismiss):
            return webview.create_window('1SHOT',html=html,js_api=ToastButton(dismiss),x=x,y=y,width=width,height=height,min_size=(width,height),resizable=False,frameless=True,easy_drag=False,shadow=False,focus=False,on_top=True,background_color='#000000')
        def screen():
            s=webview.screens[0] if webview.screens else None
            return (s.width,s.height) if s else (1920,1080)
        self.toaster=Toaster(factory,screen,ROOT)
        threading.Thread(target=self.update_loop,daemon=True).start()
        threading.Thread(target=self.work,daemon=True).start();threading.Thread(target=self.sync_loop,daemon=True).start();threading.Thread(target=self.food_loop,daemon=True).start()
        threading.Thread(target=self.booking_reviews.loop,args=(self.stop,lambda:self.online),daemon=True).start()
        if self.native_bookings:
            threading.Thread(target=self.native_bookings.loop,args=(self.stop,lambda:self.online),daemon=True).start()
        # SMM dashboard: hourly per-code totals from Gizmo (numbers only, no guest data).
        self.smm_error=''
        threading.Thread(target=self.club_stats.loop,args=(self.stop,),daemon=True).start()
        from .tbank import feed_loop
        threading.Thread(target=feed_loop,args=(self.stop,self.gizmo,self.cloud),kwargs={'online':lambda:self.online},daemon=True).start()
        threading.Thread(target=smm_stats.loop,args=(self.stop,self.cloud,self.gizmo),kwargs={'online':lambda:self.online,'report':lambda e:setattr(self,'smm_error',e)},daemon=True).start()

def main():
    if not getattr(sys,'frozen',False):
        from .write_metadata import main as prepare
        prepare()
    from dotenv import load_dotenv
    load_dotenv(HOME/'.env')
    required=('GIZMO_BASE_URL','GIZMO_LOGIN','GIZMO_PASSWORD','AGENT_SECRET')
    # The installer drops env.example as .env: placeholders count as not filled in.
    missing=[key for key in required if not os.getenv(key) or 'YOUR-' in os.getenv(key,'')]
    if not (os.getenv('CLUB_API_URL') or (os.getenv('SUPABASE_URL') and 'YOUR-' not in os.getenv('SUPABASE_URL'))):missing.append('CLUB_API_URL (или SUPABASE_URL для старого сервера)')
    if missing:
        message='Заполните '+str(HOME/'.env')+'\nНе заданы: '+', '.join(missing)
        if sys.platform=='win32':
            import ctypes
            ctypes.windll.user32.MessageBoxW(None,message+'\n\nФайл откроется в Блокноте. Сохраните его и запустите Desk снова.','Настройка 1SHOT Desk',0x40)
            try:os.startfile(str(HOME/'.env')) if (HOME/'.env').exists() else None
            except OSError:pass
        else:print(message)
        return
    # Prevent two local instances from sharing the ownership journal.
    handle=open(HOME/'desk.lock','a+b');handle.write(b'0');handle.flush();handle.seek(0)
    try:
        if sys.platform=='win32':
            import msvcrt
            msvcrt.locking(handle.fileno(),msvcrt.LK_NBLCK,1)
        else:
            import fcntl
            fcntl.flock(handle,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except OSError:raise SystemExit('1SHOT Desk уже запущен — откройте его из трея')
    import webview
    if sys.platform=='win32':
        import ctypes
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(APP_ID)
    app=App();app.window=webview.create_window(APP_TITLE,str(ROOT/'desktop'/'index.html'),js_api=app,width=1120,height=760,min_size=(900,600),frameless=True,easy_drag=False,background_color='#000000')
    app.window.events.closing+=app.close
    try:webview.start(app.started,gui='qt',debug=False,icon=str(ROOT/'desktop'/'assets'/'app.ico'))
    except Exception as error:
        # The first launch after an update sometimes finds Qt not ready yet (Windows / antivirus still checking the new
        # files): pywebview then reports a missing fallback («pythonnet»). A fresh start a moment later works, so Desk
        # restarts itself up to three times before telling the admin.
        app.stop.set();handle.close()
        attempt=int(os.getenv('DESK_START_ATTEMPT','0') or 0)
        if getattr(sys,'frozen',False) and attempt<3:
            import subprocess
            time.sleep(2+attempt*2)
            subprocess.Popen([sys.executable,*sys.argv[1:]],env=dict(os.environ,DESK_START_ATTEMPT=str(attempt+1)),close_fds=True)
            return
        if sys.platform=='win32':
            import ctypes
            ctypes.windll.user32.MessageBoxW(None,'Окно 1SHOT Desk не открылось ('+type(error).__name__+'). Подождите минуту и запустите Desk снова. Если повторится, перезагрузите компьютер.','1SHOT Desk',0x30)
        return
    handle.close()

if __name__=='__main__':main()
