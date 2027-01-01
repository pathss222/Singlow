import unittest
from reading import convert


class ReadingTests(unittest.TestCase):
    def test_linking(self):
        self.assertEqual(convert(["I got it", "get it", "put it", "got, it"]),
                         ["아이 가릿", "게릿", "푸릿", "가트, 잇"])

    def test_normalization(self):
        self.assertEqual(convert(["⽇々", "⾬は", "⾔の葉"], "ja"),
                         ["히비", "아메와", "코토노하"])
