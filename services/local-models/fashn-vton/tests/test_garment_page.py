"""Tests for the page a garment picture is laid on before the model sees it (no GPU, no weights)."""
from __future__ import annotations

import pytest
from PIL import Image, ImageDraw

from garment_page import LONGEST, fill_page

GREY = (216, 216, 220)


def trousers(size=(200, 600), background='white') -> Image.Image:
    """Dark trousers that touch all four edges of their picture, like a trimmed cut-out."""
    width, height = size
    picture = Image.new('RGB', size, background)
    middle = width // 2
    ImageDraw.Draw(picture).polygon([(middle // 2, 0), (width - middle // 2, 0), (width, height), (middle + 20, height), (middle, height // 3), (middle - 20, height), (0, height)], '#223')
    return picture


def is_page(picture: Image.Image) -> bool:
    return picture.width * 3 == picture.height * 2


def test_a_closely_cropped_garment_gets_a_page_in_its_own_background():
    page = fill_page(trousers())
    assert page.size == (400, 600)
    assert {page.getpixel(at) for at in ((0, 0), (399, 0), (0, 599), (399, 599), (60, 300), (340, 300))} == {(255, 255, 255)}
    assert page.crop((100, 0, 300, 600)).tobytes() == trousers().tobytes()


def test_a_wide_picture_is_filled_above_and_below():
    picture = Image.new('RGB', (900, 600), GREY)
    picture.paste('#a33', (200, 100, 700, 500))
    page = fill_page(picture)
    assert page.size == (900, 1350)
    assert page.getpixel((450, 5)) == page.getpixel((450, 1344)) == GREY
    assert page.getpixel((450, 675)) == (170, 51, 51)


@pytest.mark.parametrize('size', [(403, 605), (401, 600), (576, 864), (577, 864), (576, 865), (33, 47)])
def test_the_page_has_exactly_the_shape_of_the_model(size):
    """One pixel off, and the pipeline would add a black line again."""
    page = fill_page(Image.new('RGB', size, 'white'))
    assert is_page(page) and page.width >= size[0] and page.height >= size[1]


def test_slight_noise_still_counts_as_plain():
    page = fill_page(Image.effect_noise((300, 300), 8).convert('RGB'))
    assert is_page(page) and all(abs(value - 128) < 6 for value in page.getpixel((0, 0)))


def test_a_garment_may_run_along_a_good_part_of_the_edge():
    picture = Image.new('RGB', (400, 960), 'white')
    picture.paste('#445', (40, 0, 360, 960))  # its waist and hem fill the top and the bottom
    picture.paste('#445', (0, 300, 40, 420))
    page = fill_page(picture)
    assert is_page(page) and page.getpixel((0, 0)) == (255, 255, 255)


def test_a_photo_without_a_plain_background_stays_as_it_is():
    busy = Image.effect_noise((300, 300), 90).convert('RGB')
    halves = Image.new('RGB', (300, 300), 'white')
    halves.paste('#654', (0, 150, 300, 300))
    assert fill_page(busy) is busy
    assert fill_page(halves) is halves


def test_a_very_long_picture_does_not_ask_for_a_huge_page():
    page = fill_page(Image.new('RGB', (32, 60_000), 'white'))
    assert is_page(page) and page.height <= LONGEST + 3
