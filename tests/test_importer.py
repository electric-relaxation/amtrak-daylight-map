import importlib.util
import json
import pathlib
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('importer', pathlib.Path(__file__).resolve().parents[1]/'scripts/update-data.py')
importer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(importer)

class TimetableArchiveTests(unittest.TestCase):
    def test_refresh_archives_previous_editions_and_retains_year_to_date_or_90_days(self):
        with tempfile.TemporaryDirectory() as folder:
            out = pathlib.Path(folder) / 'amtrak.json'

            def refresh(day):
                importer.save_snapshot(out, {
                    'meta': {'generated': day, 'feeds': [
                        {'id': 'rail', 'validFrom': day.replace('-', ''), 'sha256': day},
                    ]},
                    'trips': [{'feed': 'rail', 'service': 'daily'}],
                    'calendars': {'daily': {'start': '20260101', 'end': '20271231', 'days': [1] * 7}},
                    'exceptions': {},
                })
                return json.loads(out.read_text())['meta']['history']

            self.assertEqual(refresh('2026-01-01'), [])
            refresh('2026-12-07')
            history = refresh('2026-12-14')
            self.assertEqual([(h['start'], h['endExclusive']) for h in history],
                             [('2026-01-01', '2026-12-07'), ('2026-12-07', '2026-12-14')])
            previous = out.parent / history[1]['file']
            self.assertEqual(json.loads(previous.read_text())['meta']['generated'], '2026-12-07')
            self.assertEqual(refresh('2027-01-01')[0]['start'], '2026-10-03')
            self.assertEqual(refresh('2027-04-05')[0]['start'], '2027-01-01')
            self.assertFalse(previous.exists())

class GeometryRegressionTests(unittest.TestCase):
    def test_reverse_shape_rebases_distance(self):
        shape = [[-90, 40, 0], [-89, 40, 85], [-88, 40, 170]]
        backwards = importer.reverse_shape(shape)
        self.assertEqual(backwards, [[-88, 40, 0], [-89, 40, 85], [-90, 40, 170]])
        stops = [{'lon': -88, 'lat': 40}, {'lon': -90, 'lat': 40}]
        self.assertIsNone(importer.match_stops(shape, stops))
        self.assertEqual(importer.match_stops(backwards, stops)[0], [0, 170])

    def test_global_matching_resolves_repeated_location(self):
        # First station is slightly closer to the RETURN visit. Greedy matching
        # chooses that visit and can no longer reach B. The global path can.
        shape = [[-90,40,0],[-89,40,85],[-90,40.001,170],[-91,40,255]]
        stops = [{'lon':-90,'lat':40.001},{'lon':-89,'lat':40},{'lon':-90,'lat':40.001},{'lon':-91,'lat':40}]
        answer = importer.match_stops(shape, stops)
        self.assertIsNotNone(answer)
        self.assertLess(answer[0][0], 1)
        self.assertEqual(answer[0][1:], [85,170,255])

    def test_unrelated_tracks_remain_rejected(self):
        self.assertIsNone(importer.match_stops([[-90,40,0],[-89,40,85]], [{'lon':-80,'lat':30}]))

if __name__ == '__main__':
    unittest.main()
