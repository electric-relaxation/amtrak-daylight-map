import importlib.util
import pathlib
import unittest

spec = importlib.util.spec_from_file_location('importer', pathlib.Path(__file__).resolve().parents[1]/'scripts/update-data.py')
importer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(importer)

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
