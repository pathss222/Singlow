import unittest

from overlay import Renderer, bright_background, contrast_style


class TransparentCaptionTests(unittest.TestCase):
    def setUp(self):
        self.renderer = Renderer(1000, 222, 1)
        self.state = dict(
            anchor=0,
            playing=True,
            position=0,
            offset=0,
            duration=15,
            scale=1,
            face=0,
            lines=[
                {"text": text, "reading": reading}
                for text, reading in [
                    ("君と見上げた夜空", "키미토 미아게타 요조라"),
                    ("星がひとつ流れた", "호시가 히토츠 나가레타"),
                    ("Hello world", "헬로 월드"),
                ]
            ],
            times=[0, 5, 10],
        )

    def test_motion_and_transparency(self):
        first, delay = self.renderer.render(self.state, 0)
        self.assertEqual(delay, 4.5)
        self.assertEqual(first.getpixel((0, 0))[3], 0)
        self.assertLess(first.getchannel("A").getbbox()[2], 960)
        self.assertGreater(first.getchannel("A").histogram()[0], 1000 * 222 * 0.75)
        start, _ = self.renderer.render(self.state, 4.5)
        moving, _ = self.renderer.render(self.state, 4.625)
        arrived, _ = self.renderer.render(self.state, 5.0)
        self.assertEqual(first.tobytes(), start.tobytes())
        self.assertNotEqual(moving.tobytes(), start.tobytes())
        self.assertNotEqual(moving.tobytes(), arrived.tobytes())
        self.assertEqual(
            self.renderer.render(self.state, 4.75)[0].tobytes(), arrived.tobytes()
        )
        self.state["motion"] = 500
        self.assertEqual(
            self.renderer.render(self.state, 4.75)[0].tobytes(), moving.tobytes()
        )
        self.assertIsNone(self.renderer.render(self.state, 15)[0])

    def test_interlude_caps_the_native_clock(self):
        self.state["limit"] = 4.49
        _, delay = self.renderer.render(self.state, 0)
        self.assertAlmostEqual(delay, 4.49)
        held, delay = self.renderer.render(self.state, 4.49)
        self.assertIsNone(delay)
        self.assertEqual(
            held.tobytes(), self.renderer.render(self.state, 80)[0].tobytes()
        )
        self.state["limit"] = None
        self.assertNotEqual(
            held.tobytes(), self.renderer.render(self.state, 5.3)[0].tobytes()
        )

    def test_frozen_caption_and_rate(self):
        self.state.update(position=4.62, playing=False)
        frozen, delay = self.renderer.render(self.state, 0)
        self.assertIsNone(delay)
        self.assertEqual(
            frozen.tobytes(), self.renderer.render(self.state, 250)[0].tobytes()
        )
        self.state.update(position=0, playing=True, rate=2)
        self.assertEqual(self.renderer.render(self.state, 0)[1], 2.25)
        self.assertEqual(
            self.renderer.render(self.state, 2.31)[0].tobytes(), frozen.tobytes()
        )

    def test_adaptive_colors(self):
        self.state.update(
            contrast=True, colors=["#eceae4", "#c2cfd8"], outline="#242936"
        )
        self.assertFalse(bright_background(0.2, None))
        self.assertFalse(bright_background(0.55, False))
        self.assertTrue(bright_background(0.8, False))
        self.assertTrue(bright_background(0.5, True))
        self.assertTrue(bright_background(None, True))
        self.assertFalse(bright_background(0.2, True))
        light = contrast_style(self.state, True)
        self.assertLess(int(light["colors"][0][1:3], 16), 100)
        self.assertGreater(int(light["outline"][1:3], 16), 170)
        self.assertEqual(contrast_style(self.state, False), self.state)
        self.state["contrast"] = False
        self.assertIs(contrast_style(self.state, True), self.state)

    def test_font_sizes(self):
        renderer = Renderer(1150, 333, 1)
        # Measure the current phrase without including the resampled preview.
        self.state.update(lines=self.state["lines"][:1], times=[0])
        self.state.update(colors=["#ff0000", "#00ff00"], opacity=1, weight=0)

        def sizes(scale, reading):
            self.state.update(scale=scale, readingScale=reading)
            frame, _ = renderer.render(self.state, 0)
            return [frame.getchannel(ch).histogram()[255] for ch in ("R", "G")]

        original, reading = sizes(1, 1)
        a, b = sizes(1, 1.5)
        self.assertEqual(original, a)
        self.assertGreater(b, reading)
        a, b = sizes(1.5, 1)
        self.assertGreater(a, original)
        self.assertEqual(b, reading)

    def test_timing_offset_and_reading_toggle(self):
        target, _ = self.renderer.render(self.state, 5)
        self.state["offset"] = 0.5
        adjusted, _ = self.renderer.render(self.state, 4.5)
        self.assertEqual(target.tobytes(), adjusted.tobytes())
        for line in self.state["lines"]:
            line["reading"] = ""
        original, _ = self.renderer.render(self.state, 4.5)
        self.assertGreater(
            original.getchannel("A").histogram()[0],
            target.getchannel("A").histogram()[0],
        )

    def test_colors_border_shadow_and_cache(self):
        self.state.update(
            colors=["#F08070", "#468AF0"], weight=3, outline="#0f7a11", opacity=1
        )
        plain, _ = self.renderer.render(self.state, 0)
        for pixel in ((240, 128, 112, 255), (70, 138, 240, 255), (15, 122, 17, 255)):
            self.assertIn(pixel, plain.get_flattened_data())
        self.state["shadow"] = True
        shadow, _ = self.renderer.render(self.state, 0)
        self.assertEqual(shadow.getpixel((0, 0))[3], 0)
        self.assertGreater(
            shadow.getchannel("A").getbbox()[3], plain.getchannel("A").getbbox()[3]
        )
        self.state.update(weight=0, shadow=False)
        unlined, _ = self.renderer.render(self.state, 0)
        self.assertNotIn((15, 122, 17, 255), unlined.get_flattened_data())
        self.assertGreater(
            unlined.getchannel("A").histogram()[0], plain.getchannel("A").histogram()[0]
        )
