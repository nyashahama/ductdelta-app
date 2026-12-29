import unittest
from xml.etree.ElementTree import fromstring

from picker import thumbnails, verify_album, verify_preview, within_view


class SystemPickerTests(unittest.TestCase):
    def test_only_recent_photos_from_the_system_picker_can_be_tapped(self):
        tree = fromstring("""<hierarchy>
            <node package="com.android.providers.media.module" resource-id="panel:id/icon_thumbnail" bounds="[180,480][350,650]"/>
            <node package="outside" resource-id="panel:id/icon_thumbnail" bounds="[10,300][170,460]"/>
            <node package="com.android.providers.media.module" resource-id="panel:id/icon_thumbnail" bounds="[0,0][0,0]"/>
            <node package="com.android.providers.media.module" resource-id="panel:id/icon_thumbnail" bounds="[5,480][175,650]"/>
        </hierarchy>""")
        self.assertEqual(thumbnails(tree), [tree[3],tree[0]])
        modern = fromstring("""<hierarchy>
            <node package="com.google.android.providers.media.module" content-desc="Photo taken on Apr 2" bounds="[5,480][175,650]"/>
        </hierarchy>""")
        self.assertEqual(thumbnails(modern), [modern[0]])

    def test_require_an_isolated_album_with_only_fixture_images(self):
        self.assertFalse(verify_album("No result found."))
        self.assertTrue(verify_album("Row: 0 _display_name=DD-A.jpg\nRow: 1 _display_name=DD-B.jpg"))
        with self.assertRaises(AssertionError):
            verify_album("Row: 0 _display_name=unrelated.jpg")

    def test_ignore_a_matching_page_title_and_measure_clickable_parents(self):
        tree = fromstring("""<hierarchy>
            <node text="Start diagnosis" bounds="[110,64][540,120]"/>
            <node clickable="true" content-desc="Open Issue photo" bounds="[28,240][612,536]"/>
            <node clickable="true" bounds="[70,716][408,820]"><node text="Remove photo 1"/></node>
            <node clickable="true" bounds="[64,900][576,1020]"><node text="Start diagnosis"/></node>
        </hierarchy>""")
        verify_preview(lambda:tree,["Open Issue photo","Remove photo 1","Start diagnosis"])
        tree[2].set("bounds","[70,716][408,740]")
        with self.assertRaises(AssertionError):
            verify_preview(lambda:tree,["Open Issue photo","Remove photo 1","Start diagnosis"])

    def test_verify_complete_controls_fit_between_the_header_and_footer(self):
        self.assertTrue(within_view("[28,240][612,536]","[70,716][408,820]","[64,900][576,946]"))
        self.assertFalse(within_view("[28,240][612,524]","[70,716][408,816]","[64,818][576,864]"))
        self.assertFalse(within_view("[28,240][612,390]","[70,716][408,820]","[64,900][576,946]"))
