import unittest
from session import Session, lobby

MATCH = dict(match_id=42, game_mode=1, match_mode=1, players=[dict(account_id=i) for i in range(1,13)])


class Evidence(unittest.TestCase):
    def test_reconnect(self):
        s = Session(1)
        signals = [('active', MATCH), ('missing', {}), ('active', MATCH),
                   ('finished', dict(MATCH, duration_s=1000)), ('active', MATCH),
                   ('finished', dict(MATCH, duration_s=1000))]
        self.assertEqual([e for source,m in signals if (e := s.observe(source,m))],
                         [('started',42), ('ended',42)])

    def test_scope(self):
        for s in [Session(100), Session(1, enabled=False)]:
            self.assertIsNone(s.observe('active', MATCH))
        s = Session(1)
        for m in [dict(MATCH, game_mode=4), dict(MATCH, match_mode=4), dict(MATCH, players=[])]:
            self.assertIsNone(s.observe('active',m))
        s.observe('active', MATCH)
        self.assertIsNone(s.observe('finished',dict(MATCH,match_id=99,duration_s=50)))
        self.assertIsNone(s.observe('finished',MATCH))

    def test_lobby(self):
        self.assertEqual(lobby(72,'confirmed'),'Indisponível')
        self.assertEqual(lobby(None,'estimated',True),'Indisponível')
        self.assertEqual(lobby(72,'estimated',True),'72 (estimado)')
        self.assertEqual(lobby(72,'confirmed',True),'72 (confirmado)')
