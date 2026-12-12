import unittest
from datetime import datetime
from desktop.club_stats import compute, public, zone, MSK


def sess(uid, day, hour, minutes, host='101'):
    start = datetime(2026, *day, hour, 0, tzinfo=MSK)
    return {'userId': uid, 'startTime': start.isoformat(), 'totalMinutes': minutes, 'hostNumber': host}


class ClubStatsTests(unittest.TestCase):
    def raw(self):
        users = [{'id': 1, 'username': 'old', 'userGroupId': 8, 'createdTime': '2026-01-10T12:00:00+03:00'},
                 {'id': 2, 'username': 'new_back', 'userGroupId': 8, 'createdTime': '2026-10-05T12:00:00+03:00'},
                 {'id': 3, 'username': 'new_once', 'userGroupId': 8, 'createdTime': '2026-10-07T12:00:00+03:00'},
                 {'id': 4, 'username': 'never', 'userGroupId': 8, 'createdTime': '2026-10-08T12:00:00+03:00'},
                 {'id': 9, 'username': 'admin', 'userGroupId': 1, 'createdTime': '2026-10-01T12:00:00+03:00'}]
        sessions = [sess(1, (10, 1), 20, 120, '12'), sess(1, (10, 2), 2, 60), sess(1, (10, 3), 21, 60), sess(1, (10, 4), 21, 30),
                    sess(2, (10, 5), 18, 90), sess(2, (10, 5), 22, 30, '1'), sess(2, (11, 1), 19, 60, '22'),
                    sess(3, (10, 7), 18, 45), sess(9, (10, 1), 10, 600)]
        return {'users': users, 'groups': {8: '18+', 1: 'админы'}, 'sessions': sessions,
                'sales': [{'transactionDate': '2026-10-05T18:00:00+03:00', 'title': 'Red Bull', 'total': 150}],
                'spending': [{'userId': 1, 'total': 900}, {'userId': 2, 'total': 300}],
                'first': datetime(2025, 12, 1, tzinfo=MSK), 'now': datetime(2026, 11, 14, 12, tzinfo=MSK), 'errors': []}

    def test_months_new_back_active(self):
        r = compute(self.raw())
        oct_ = next(m for m in r['months'] if m['month'] == '2026-10')
        self.assertEqual(oct_['new'], 2)          # new_back and new_once played in their first month; «never» did not
        self.assertEqual(oct_['came_back'], 1)    # only new_back came on a second day
        self.assertEqual(oct_['active'], 3)       # the admin group is not a guest
        self.assertEqual(oct_['regular'], 1)      # «old» came on 4 days
        self.assertEqual(oct_['visits'], 6)       # two sessions on one day are one visit
        self.assertEqual(oct_['revenue'], 150)
        s = r['summary']
        self.assertEqual((s['accounts'], s['played'], s['never_played']), (4, 3, 1))
        self.assertEqual(s['return_rate'], 50)

    def test_zones_and_heat(self):
        r = compute(self.raw())
        zones = {z['zone']: z['hours'] for z in r['zones']}
        self.assertEqual(set(zones), {'STANDART', 'VIP 1', 'VIP 2', 'TV'})
        self.assertEqual(sum(map(sum, r['heat'])), 7)
        self.assertEqual((zone('11'), zone('25'), zone('1'), zone('104')), ('VIP 1', 'VIP 2', 'TV', 'STANDART'))

    def test_nicknames_never_leave_the_club(self):
        r = compute(self.raw())
        self.assertEqual(r['local']['top_hours'][0]['nick'], 'old')
        self.assertNotIn('old', str(public(r)))
        self.assertNotIn('new_back', str(public(r)))


class RevenueTests(ClubStatsTests):
    def test_deposit_purchases_are_not_counted_twice(self):
        raw = self.raw()
        raw['sales'] = [
            {'transactionDate': '2026-10-05T18:00:00+03:00', 'title': 'Пополнение депозита', 'total': 500, 'paymentMethodName': 'Наличные'},
            {'transactionDate': '2026-10-05T18:10:00+03:00', 'title': 'Red Bull', 'total': 150, 'paymentMethodName': 'Депозит'},
            {'transactionDate': '2026-10-05T18:20:00+03:00', 'title': 'Чипсы', 'total': 100, 'paymentMethodName': 'Карта'},
            {'transactionDate': '2026-10-05T18:30:00+03:00', 'title': 'Вода', 'total': 50, 'paymentMethodName': 'Баллы'},
            {'transactionDate': '2026-10-06T12:00:00+03:00', 'title': 'Чипсы', 'total': -100, 'paymentMethodName': 'Карта'}]
        oct_ = next(m for m in compute(raw)['months'] if m['month'] == '2026-10')
        self.assertEqual(oct_['revenue'], 500)      # 500 cash top-up + 100 card − 100 card refund; deposit and points are not new money
        self.assertEqual(oct_['topups'], 500)
        self.assertEqual(oct_['from_deposit'], 150)

    def test_revenue_is_gizmos_own_overview_figure(self):
        raw = self.raw()
        raw['overview'] = {'2026-10': {'totalRevenue': 1442107.54}}
        oct_ = next(m for m in compute(raw)['months'] if m['month'] == '2026-10')
        self.assertEqual((oct_['revenue'], oct_['revenue_source']), (1442108, 'gizmo'))

    def test_products_come_from_the_products_report(self):
        raw = self.raw()
        raw['sales'] = [{'transactionDate': '2026-10-05T18:00:00+03:00', 'title': 'Auto Payment', 'total': 500, 'paymentMethodName': 'Депозит'}]
        raw['sold'] = [{'productName': 'Пакет 3h STANDART', 'sold': 40, 'returned': 2, 'value': 17100},
                       {'productName': 'Red Bull 0.25', 'sold': 120, 'returned': 0, 'value': 18000},
                       {'productName': 'Старый товар', 'sold': 0, 'returned': 0, 'value': 0}]
        r = compute(raw)
        self.assertEqual([(g['title'], g['count'], g['kind']) for g in r['products']], [('Red Bull 0.25', 120, 'goods'), ('Пакет 3h STANDART', 38, 'hours')])
        self.assertNotIn('Auto Payment', str(r['products']) + str(r['facts']))

    def test_server_copy_has_guests_by_id_only(self):
        pub = public(compute(self.raw()))
        self.assertEqual({g['id'] for g in pub['guests']}, {1, 2, 3})
        self.assertNotIn('username', str(pub['guests']))
        self.assertEqual(compute(self.raw())['local']['guests'][0]['nick'], 'old')
        self.assertNotIn('nick', str(pub))


if __name__ == '__main__':
    unittest.main()


class NewcomersTests(unittest.TestCase):
    def test_pairs_groups_and_campaign_windows(self):
        from desktop.club_stats import newcomers, MSK
        from datetime import datetime
        users = {i: {} for i in range(1, 10)}
        S = lambda uid, host, start, end: {'userId': uid, 'hostNumber': host, 'startTime': start, 'endTime': end}
        sessions = [
            S(1, 104, '2026-10-20T18:00:00', '2026-10-20T20:00:00'),          # alone, before the ads
            S(2, 11, '2026-11-14T18:00:00', '2026-11-14T20:00:00'),           # a pair in VIP 1 …
            S(3, 12, '2026-11-14T18:05:00', '2026-11-14T20:10:00'),           # … both new
            S(4, 201, '2026-11-15T12:00:00', '2026-11-15T14:00:00'),          # a group of three in zone 200
            S(5, 202, '2026-11-15T12:10:00', '2026-11-15T14:05:00'),
            S(6, 203, '2026-11-15T12:03:00', '2026-11-15T13:55:00'),
            S(7, 301, '2026-11-15T12:00:00', '2026-11-15T14:00:00'),          # same time, other zone: alone
            S(1, 105, '2026-11-16T10:00:00', '2026-11-16T11:00:00'),          # guest 1 is not new any more
        ]
        r = newcomers(sessions, users, datetime(2026, 11, 18, 12, 0, tzinfo=MSK))
        a = r['after']
        self.assertEqual((a['new'], a['solo'], a['pair'], a['group']), (6, 1, 2, 3))
        self.assertEqual(a['with_new_pct'], 83)
        self.assertEqual(r['before_30']['new'], 1)

        self.assertEqual(a['active'], 7)
        self.assertEqual(r['monthly'], [{'month': '2026-10', 'new': 1, 'active': 1},
                                         {'month': '2026-11', 'new': 6, 'active': 7}])


class ShiftNewcomerSummaryTests(unittest.TestCase):
    def test_local_bridge_returns_only_aggregate_fields_and_leaves_owner_guards_intact(self):
        from desktop.app import App
        from unittest.mock import Mock
        app = object.__new__(App)
        window = {'new': 2, 'active': 4, 'from': '2026-11-13', 'to': '2026-12-09',
                  'discard': 'PRIVATE', 'rows': [{'id': 1234}]}
        app.store = Mock()
        app.store.get.return_value = {'at': '2026-12-09T01:00:00+03:00', 'newcomers': {
            'after': window, 'before_30': window, 'monthly': [dict(window, month='2026-11')],
            'guest_names': 'PRIVATE'}, 'local': 'PRIVATE', 'guests': [{'id': 1234}], 'errors': ['сессии PRIVATE']}
        for owner in (False, True):
            app.owner_tools_available = owner
            r = app.desk_newcomers_state()['summary']
            self.assertEqual(set(r), {'at', 'after', 'before', 'months', 'partial'})
            self.assertEqual(r['after'], {'new': 2, 'active': 4, 'share': 50.0,
                                           'from': '2026-11-13', 'to': '2026-12-09'})
            self.assertEqual(r['months'], [{'new': 2, 'active': 4, 'share': 50.0, 'month': '2026-11'}])
            self.assertTrue(r['partial'])
            self.assertNotIn('PRIVATE', str(r))
            self.assertNotIn('1234', str(r))
            if not owner:
                for method in (app.club_stats_state, app.refresh_club_stats, app.start_data_export, app.regulars_state):
                    self.assertIn('error', method())
        self.assertEqual(app.store.get.call_count, 2)
        app.store.set.assert_not_called()

    def test_legacy_empty_cache_and_zero_denominator(self):
        from desktop.club_stats import desk_newcomer_summary
        self.assertIsNone(desk_newcomer_summary(None))
        self.assertIsNone(desk_newcomer_summary({'newcomers': None}))
        self.assertIsNone(desk_newcomer_summary({'newcomers': {'after': {'new': True}}}))
        r = desk_newcomer_summary({'newcomers': {'after': {'new': 1}, 'before_30': {'new': 0, 'active': 0}}})
        self.assertIsNone(r['after']['share'])
        self.assertIsNone(r['before']['share'])
        self.assertEqual(r['months'], [])

    def test_boundary_counts_unique_players_not_sessions_or_new_registrations(self):
        from desktop.club_stats import newcomers, desk_newcomer_summary
        at = lambda uid, minute: {'userId': uid, 'startTime': minute, 'hostNumber': '1'}
        sessions = [at(1, '2026-11-13T08:59:59'), at(2, '2026-11-13T09:00:00'),
                    at(1, '2026-11-13T09:15:00'), at(2, '2026-11-13T10:15:00'),
                    dict(at(3, '2026-11-13T10:30:00'), userIsGuest=True)]
        r = desk_newcomer_summary({'newcomers': newcomers(sessions, {1:{},2:{},3:{}},
                                   datetime(2026, 11, 14, tzinfo=MSK))})
        self.assertEqual((r['after']['new'], r['after']['active'], r['after']['share']), (1, 2, 50.0))
        self.assertEqual((r['before']['new'], r['before']['active']), (1, 1))
